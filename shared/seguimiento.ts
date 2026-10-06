/**
 * Seguimiento automático de una jornada con el GPS: lo que pasó sin que el chofer toque botones.
 *
 * `analizarRecorrido` recorre TODAS las posiciones de la jornada (ordenadas por hora) y devuelve:
 *  - los hitos: llegada al depósito (puntualidad contra la citación), carga, salida y regreso de cada
 *    vuelta, llegada y salida de cada parada (geocerca + casi quieto), paradas no planificadas,
 *    desvíos de la ruta planificada, exceso de velocidad, huecos (sin señal / GPS apagado / app
 *    cerrada), entregas fuera de secuencia y los tramos plan contra real (para calibrar el tráfico);
 *  - los estados en el tiempo (en depósito, manejando, en cliente, detenido, sin señal…);
 *  - el recorrido: km filtrando el ruido, velocidad máxima y promedio.
 *
 * Es puro y determinístico: si llegan puntos atrasados (estaba sin señal) se vuelve a correr con
 * todo y da lo mismo que si hubieran llegado a tiempo. `calcularEtaVivo` proyecta las paradas que
 * faltan desde la posición actual con el mismo modelo de tráfico que el plan (evaluar.ts).
 */
import { manejo, factorTrafico, inicioAtencion, redondearExtra } from './optimizador/evaluar'
import type { FinModo, FranjaTrafico, RedondeoExtra, Ventana } from './optimizador/tipos'
import { esRastreador, fuenteDe, type FuenteGps } from './rastreo'
import { instanteBA } from './tiempo'

// ───────────────────────────── Ajustes ─────────────────────────────

export type AjustesSeguimiento = {
  /** Radio del depósito (provisorio: el depósito todavía no tiene su ubicación confirmada). */
  radioDepositoM: number
  /** Radio de la geocerca de cada parada. */
  radioParadaM: number
  /**
   * Tiempo mínimo casi quieto dentro de la geocerca para contar la llegada a la parada que le toca (o a
   * la que marcó con los botones). En cualquier otra hace falta visitaMinSeg.
   */
  quietoLlegadaSeg: number
  /**
   * Una estadía más corta que esto no es una visita (un semáforo o un embotellamiento a una cuadra del
   * cliente), salvo que coincida con lo que marcó el chofer o, mientras sigue ahí, que sea la parada
   * que le toca.
   */
  visitaMinSeg: number
  /** Por debajo de esto (m/s) se considera casi quieto. */
  velocidadQuietoMs: number
  /** Quieto fuera de una parada y del depósito más de esto = parada no planificada. */
  paradaNoPlanificadaMin: number
  /** Lejos de la ruta planificada más de esto… */
  desvioM: number
  /** …durante más de esto = desvío. */
  desvioMin: number
  /** Exceso de velocidad. */
  velocidadMaximaKmh: number
  excesoMinSeg: number
  /** Sin datos más de esto = hueco (sin señal, GPS apagado o app cerrada). */
  huecoSeg: number
  /** Un punto que llega con este atraso o más: el teléfono estaba sin señal. */
  atrasoSinSenalSeg: number
  bateriaBajaPct: number
  /** Minutos de tolerancia para la llegada a la citación. */
  toleranciaCitacionMin: number
  /** Minutos de más (sobre la carga del plan) para avisar carga larga. */
  cargaLargaMasMin: number
  /**
   * Un rastreador GPS quieto (en un cliente, en el depósito) manda cada varios minutos para ahorrar batería: hasta esto
   * sin datos, con el camión quieto en el mismo lugar, no es un hueco (andando manda cada ~30 s y vale huecoSeg).
   */
  rastreadorQuietoSeg: number
}

export const AJUSTES_SEGUIMIENTO: AjustesSeguimiento = {
  radioDepositoM: 250,
  radioParadaM: 100,
  quietoLlegadaSeg: 60,
  visitaMinSeg: 180,
  velocidadQuietoMs: 2.5,
  paradaNoPlanificadaMin: 3,
  desvioM: 500,
  desvioMin: 2,
  velocidadMaximaKmh: 90,
  excesoMinSeg: 20,
  huecoSeg: 150,
  atrasoSinSenalSeg: 60,
  bateriaBajaPct: 20,
  toleranciaCitacionMin: 10,
  cargaLargaMasMin: 20,
  rastreadorQuietoSeg: 900,
}

// ───────────────────────────── Entrada ─────────────────────────────

export type PuntoGps = {
  /** ms (hora del teléfono). */
  ts: number
  lat: number
  lng: number
  precision?: number | null
  /** m/s */
  velocidad?: number | null
  rumbo?: number | null
  bateria?: number | null
  /** ms en que llegó al servidor. */
  recibido?: number | null
  /** De qué celular vino ('' o null = no se sabe) o de qué rastreador GPS ('gps:<id>', shared/rastreo.ts). */
  dispositivo?: string | null
}

export type LatidoGps = {
  ts: number
  gps: boolean | null
  primerPlano: boolean | null
  bateria: number | null
  red: string | null
  app: string | null
  cargando?: boolean | null
  dispositivo?: string | null
}

export type ParadaSeguimiento = {
  id: number
  vuelta: number
  orden: number
  nombre: string
  lat: number | null
  lng: number | null
  estado: string
  /** Lo que marcó el chofer con los botones (ms). */
  llegadaBoton: number | null
  salidaBoton: number | null
  /** Plan (minutos del día). */
  etaLlegada: number | null
  etaSalida: number | null
  manejoPlanMin: number | null
  metrosPlan: number | null
}

export type EntradaAnalisis = {
  fecha: string
  inicioMin: number
  cargaMin: number
  /** Carga planificada de cada vuelta (con la parte por bulto; ver cargasPorVuelta). Si falta, cargaMin. */
  cargasPlan?: Record<number, number>
  deposito: { lat: number; lng: number } | null
  /** En el orden del plan (vuelta, orden). */
  paradas: ParadaSeguimiento[]
  /** Recorrido planificado por vuelta ([lng, lat]). */
  planGeometria: [number, number][][] | null
  trafico: FranjaTrafico[]
  puntos: PuntoGps[]
  latidos: LatidoGps[]
  ahora: number
  finReal: number | null
  ajustes: AjustesSeguimiento
}

// ───────────────────────────── Salida ─────────────────────────────

export type EstadoSeguimiento = 'sin_datos' | 'en_deposito' | 'manejando' | 'en_cliente' | 'detenido' | 'sin_senal' | 'gps_apagado' | 'app_cerrada' | 'terminada'

export const TEXTO_ESTADO: Record<EstadoSeguimiento, string> = {
  sin_datos: 'Sin datos',
  en_deposito: 'En depósito',
  manejando: 'Manejando',
  en_cliente: 'En cliente',
  detenido: 'Detenido',
  sin_senal: 'Sin señal',
  gps_apagado: 'GPS apagado',
  app_cerrada: 'App cerrada',
  terminada: 'Terminó',
}

export type TipoHito =
  | 'llegada_deposito'
  | 'salida_deposito'
  | 'regreso_deposito'
  | 'llegada_parada'
  | 'salida_parada'
  | 'parada_no_planificada'
  | 'desvio'
  | 'exceso_velocidad'
  | 'sin_senal'
  | 'gps_apagado'
  | 'app_cerrada'
  | 'fuera_de_secuencia'
  | 'tramo'

export type HitoSeguimiento = {
  clave: string
  tipo: TipoHito
  ts: number
  /** Fin del intervalo (null = sigue pasando o es un instante). */
  hasta: number | null
  paradaId: number | null
  vuelta: number | null
  lat: number | null
  lng: number | null
  datos: Record<string, unknown>
}

export type SegmentoEstado = { estado: EstadoSeguimiento; desde: number; hasta: number; paradaId?: number | null }

/** El rastreador se quedó en un lugar (el depósito, casi siempre) mientras el camión siguió con el teléfono. */
export type RastreadorSeQuedo = { desde: number; lat: number; lng: number; enDeposito: boolean }

/** Llegada a la citación. `sinDato`: el GPS arrancó tarde y no se puede medir la puntualidad. */
export type Citacion = { llegada: number | null; puntualidadMin: number | null; sinDato?: boolean }

export type VisitaAuto = { paradaId: number; llegada: number; salida: number | null; minutos: number }

export type VueltaReal = { numero: number; llegadaDeposito: number | null; salida: number | null; regreso: number | null; cargaMin: number | null }

export type TramoReal = {
  desde: string
  hasta: number
  salida: number
  llegada: number
  /** Minuto del día de la salida real (para la franja de tráfico). */
  salidaMin: number
  realMin: number
  planMin: number | null
  libreMin: number | null
  factorObservado: number | null
  metros: number
}

export type ResultadoAnalisis = {
  hitos: HitoSeguimiento[]
  segmentos: SegmentoEstado[]
  visitas: VisitaAuto[]
  vueltas: VueltaReal[]
  tramos: TramoReal[]
  estado: EstadoSeguimiento
  estadoDesde: number | null
  /** Parada donde está ahora según el GPS, y desde cuándo está ahí (esta estadía). */
  paradaActualId: number | null
  paradaActualDesde: number | null
  ultimaPosicion: PuntoGps | null
  /** De dónde viene la última posición: el rastreador GPS o el teléfono. */
  fuente: FuenteGps | null
  /** El celular (o el rastreador) cuya traza se siguió al final (si mandan varios) y el último latido del celular. */
  dispositivo: string | null
  ultimoLatido: LatidoGps | null
  /**
   * Con rastreador: se quedó quieto en un lugar (casi siempre el depósito) y el camión siguió con el teléfono. Mientras
   * tanto la traza es la del teléfono.
   */
  rastreadorSeQuedo: RastreadorSeQuedo | null
  metros: number
  velMaxKmh: number
  velPromKmh: number
  citacion: Citacion
  detenido: { desde: number; lat: number; lng: number; minutos: number } | null
  desvio: { desde: number; metros: number; minutos: number } | null
  exceso: { desde: number; maxKmh: number } | null
  fueraDeSecuencia: number[]
  noPlanificadas: number
}

// ───────────────────────────── Geometría ─────────────────────────────

export function metrosEntre(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(s))
}

const M_LAT = 110_540
const mLng = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180)

/** Distancia (m) de un punto a un segmento [a, b] (proyección local, sirve para cientos de metros). */
export function metrosASegmento(p: { lat: number; lng: number }, a: [number, number], b: [number, number]): number {
  const kx = mLng(p.lat)
  const ax = (a[0] - p.lng) * kx
  const ay = (a[1] - p.lat) * M_LAT
  const bx = (b[0] - p.lng) * kx
  const by = (b[1] - p.lat) * M_LAT
  const dx = bx - ax
  const dy = by - ay
  const l2 = dx * dx + dy * dy
  const t = l2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0
  const x = ax + t * dx
  const y = ay + t * dy
  return Math.sqrt(x * x + y * y)
}

/**
 * Índice por grilla de los segmentos de una polilínea: la distancia de un punto a la ruta se calcula
 * mirando sólo las celdas vecinas (miles de puntos contra miles de segmentos, en milisegundos).
 */
export class IndiceRuta {
  private celdas = new Map<string, number[]>()
  private segs: [[number, number], [number, number]][] = []
  private readonly dLat: number
  private readonly dLng: number

  constructor(lineas: [number, number][][], celdaM = 250) {
    const lat0 = lineas.find((l) => l.length)?.[0]?.[1] ?? -34.6
    this.dLat = celdaM / M_LAT
    this.dLng = celdaM / mLng(lat0)
    for (const l of lineas) {
      for (let i = 1; i < l.length; i++) {
        const a = l[i - 1]
        const b = l[i]
        const k = this.segs.push([a, b]) - 1
        const [x0, x1] = [Math.floor(Math.min(a[0], b[0]) / this.dLng), Math.floor(Math.max(a[0], b[0]) / this.dLng)]
        const [y0, y1] = [Math.floor(Math.min(a[1], b[1]) / this.dLat), Math.floor(Math.max(a[1], b[1]) / this.dLat)]
        for (let x = x0; x <= x1; x++)
          for (let y = y0; y <= y1; y++) {
            const c = `${x}:${y}`
            const arr = this.celdas.get(c)
            if (arr) arr.push(k)
            else this.celdas.set(c, [k])
          }
      }
    }
  }

  get vacio() {
    return this.segs.length === 0
  }

  /** Metros a la ruta; si está a más de ~2 celdas, devuelve Infinity. */
  distancia(p: { lat: number; lng: number }): number {
    const cx = Math.floor(p.lng / this.dLng)
    const cy = Math.floor(p.lat / this.dLat)
    let min = Infinity
    const vistos = new Set<number>()
    for (let x = cx - 2; x <= cx + 2; x++)
      for (let y = cy - 2; y <= cy + 2; y++) {
        for (const k of this.celdas.get(`${x}:${y}`) ?? []) {
          if (vistos.has(k)) continue
          vistos.add(k)
          const d = metrosASegmento(p, this.segs[k][0], this.segs[k][1])
          if (d < min) min = d
        }
      }
    return min
  }
}

/** Metros recorridos sin el ruido del GPS: descarta puntos imprecisos y saltos imposibles, y no suma el "temblor" estando quieto. */
export function kmLimpios(puntos: PuntoGps[]): { metros: number; validos: PuntoGps[] } {
  let metros = 0
  let ancla: PuntoGps | null = null
  let previo: PuntoGps | null = null
  const validos: PuntoGps[] = []
  for (const p of puntos) {
    if (p.precision != null && p.precision > 60) continue
    if (previo) {
      const seg = Math.max(1, (p.ts - previo.ts) / 1000)
      // Más de 150 km/h entre dos puntos: salto del GPS.
      if (metrosEntre(previo, p) / seg > 42) continue
    }
    validos.push(p)
    previo = p
    if (!ancla) {
      ancla = p
      continue
    }
    // Quieto (el GPS dice velocidad ~0): el temblor de la posición no son kilómetros.
    if (p.velocidad != null && p.velocidad < 0.8) continue
    // Sólo cuenta cuando se alejó del último punto contado más que el error del GPS.
    const umbral = Math.max(25, (p.precision ?? 10) * 2, (ancla.precision ?? 10) * 2)
    const d = metrosEntre(ancla, p)
    if (d >= umbral) {
      metros += d
      ancla = p
    }
  }
  return { metros, validos }
}

// ───────────────────────────── Análisis ─────────────────────────────

type Zona = { tipo: 'deposito' } | { tipo: 'parada'; id: number } | { tipo: 'ruta' }

type Corrida = { zona: Zona; i0: number; i1: number }

const clave = (z: Zona) => (z.tipo === 'parada' ? `p${z.id}` : z.tipo)
/** Para salir de una geocerca hay que alejarse esto × su radio (histéresis contra el ruido del GPS). */
const FACTOR_SALIDA = 1.5
/** Salir y volver a la misma geocerca en menos de esto es la misma estadía… */
const REINGRESO_MS = 2 * 60_000
/** …salvo que en el medio haya manejado de verdad (dar la vuelta a la manzana no es irse). */
const MANEJO_REAL_M = 700
/**
 * Un camión que pasa por al lado del depósito a esta velocidad (sostenida: la mediana con los puntos
 * vecinos) no está en el depósito: va por la avenida de al lado.
 */
const VELOCIDAD_PASO_MS = 15 / 3.6
/** Lo que se da por sentado después del último dato del teléfono (manda cada pocos segundos). */
const TOLERANCIA_SENAL_MS = 30_000
/** Con el latido diciendo que el GPS está apagado, un hueco más largo que esto ya es "GPS apagado". */
export const HUECO_GPS_APAGADO_MS = 20_000
/** Lo que puede tardar el primer punto después de volver a prender el GPS: mientras tanto sigue siendo "GPS apagado". */
export const PRIMER_PUNTO_GPS_MS = 60_000
/** Margen para decir que un botón del chofer cae en una estadía del GPS. */
const MARGEN_BOTON_MS = 5 * 60_000
const minutos = (ms: number) => ms / 60_000
const r1 = (x: number) => Math.round(x * 10) / 10

/** Velocidad (m/s) de cada punto: la que dio el GPS o la calculada con el anterior (al menos 3 s antes). */
function velocidades(ps: PuntoGps[]): number[] {
  const v: number[] = []
  let ref = 0
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]
    if (p.velocidad != null && p.velocidad >= 0) {
      v.push(p.velocidad)
      continue
    }
    while (ref < i - 1 && p.ts - ps[ref + 1].ts >= 3000) ref++
    const q = ps[ref]
    const dt = (p.ts - q.ts) / 1000
    v.push(i > 0 && dt > 0 ? metrosEntre(q, p) / dt : 0)
  }
  return v
}

function mediana(xs: number[]): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

// ───────────────────────────── Varios celulares ─────────────────────────────

const dispositivoDe = (x: { dispositivo?: string | null }) => x.dispositivo ?? ''

/** Juntos: dos celulares a menos de esto están en el mismo lugar (el mismo camión, el mismo depósito). */
const JUNTOS_M = 300
/** Separados: uno se fue a más de esto del otro. */
const SEPARADOS_M = 1000
/** El que se seguía "se quedó en el lugar" si no se alejó más que esto. */
const QUEDO_M = 500
/** Para cambiar de celular por movimiento, lo que tiene que sostenerse (un punto con ruido no alcanza). */
const SOSTENIDO_PUNTOS = 3
const SOSTENIDO_MS = 60_000

/** El primer punto desde `ts` (están ordenados por hora). */
function primeroDesde(ps: PuntoGps[], ts: number): PuntoGps | null {
  let [lo, hi] = [0, ps.length]
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (ps[m].ts < ts) lo = m + 1
    else hi = m
  }
  return ps[lo] ?? null
}

export type OpcionesTraza = {
  huecoSeg?: number
  deposito?: { lat: number; lng: number } | null
  radioDepositoM?: number
  /**
   * Desde cuándo (ms; la citación) un rastreador que nunca se movió y un teléfono que anda lejos quieren decir que el
   * rastreador quedó olvidado. Sin esto sólo cuenta si estuvieron juntos y se separaron.
   */
  desde?: number | null
  /** Lo que se espera de un rastreador quieto entre punto y punto (AjustesSeguimiento.rastreadorQuietoSeg). */
  rastreadorQuietoSeg?: number
}

export type Traza = {
  puntos: PuntoGps[]
  /** Los latidos que valen para la traza (los del celular que se seguía en cada momento). */
  latidos: LatidoGps[]
  /** De quién es el último punto de la traza. */
  dispositivo: string | null
  /** Los latidos del teléfono que se siguió (su batería, su GPS), aunque la traza sea del rastreador. */
  latidosTelefono: LatidoGps[]
  /** Con rastreador: su último punto y si se quedó en un lugar mientras el camión siguió con el teléfono. */
  rastreador: { dispositivo: string; ultimo: PuntoGps; seQuedo: RastreadorSeQuedo | null } | null
}

/**
 * Una sola traza aunque la jornada reciba puntos de varios celulares y de un rastreador GPS.
 *
 * Con rastreador (puntos con `dispositivo` 'gps:<id>'), el rastreador es la fuente principal: va en el camión, manda
 * siempre (cada ~30 s andando, cada varios minutos quieto) y no depende de que el operario tenga la app abierta. El
 * teléfono (la traza de los celulares, ver trazaDeTelefonos) cubre los huecos del rastreador de más de 90 s si anda
 * con el camión (estaba cerca del rastreador al empezar el hueco). Si el rastreador se quedó en un lugar (olvidado en
 * el depósito) y el teléfono se fue con el camión, desde que se separaron la traza es la del teléfono (ver
 * conRastreador). Sin rastreador, como siempre: los celulares.
 */
export function trazaUnica(puntos: PuntoGps[], latidos: LatidoGps[], o: OpcionesTraza = {}): Traza {
  const delRastreador = puntos.filter((p) => esRastreador(p.dispositivo))
  if (!delRastreador.length) {
    const t = trazaDeTelefonos(puntos, latidos, o)
    return { ...t, latidosTelefono: t.latidos, rastreador: null }
  }
  const telefono = trazaDeTelefonos(
    puntos.filter((p) => !esRastreador(p.dispositivo)),
    latidos.filter((l) => !esRastreador(l.dispositivo)),
    o,
  )
  return conRastreador(
    delRastreador.sort((a, b) => a.ts - b.ts),
    telefono,
    o,
  )
}

/** Sin un punto del rastreador por más que esto, el teléfono cubre el hueco (si anda con el camión). */
export const HUECO_RASTREADOR_MS = 90_000
/** Cuánto vale la última posición del rastreador para compararla con el teléfono: andando, poco; quieto, más (manda espaciado). */
const VIGENCIA_ANDANDO_MS = 90_000
const VIGENCIA_QUIETO_MS = 15 * 60_000
/** Lo que pudo haber andado el camión (m/s) desde el último punto del rastreador: dos que van juntos no se dan por separados. */
const HOLGURA_MS = 15
/** Por debajo de esto (m/s) el rastreador está quieto. */
export const QUIETO_RASTREADOR_MS = 1
/** Con el rastreador quieto, el teléfono a más de esto quiere decir que el camión se fue (y el rastreador no lo avisó). */
const SE_FUE_M = 250

/** ¿Estaba quieto en ese punto? (Sin velocidad, no se sabe: se lo toma por quieto, que es lo que lo hace mandar espaciado.) */
const quietoEn = (p: PuntoGps) => p.velocidad == null || p.velocidad < QUIETO_RASTREADOR_MS

/** Metros que el camión pudo haberse movido entre el punto del rastreador `r` y el del teléfono `p`. */
const holgura = (r: PuntoGps, p: PuntoGps) => Math.min(3000, (Math.abs(p.ts - r.ts) / 1000) * HOLGURA_MS)

/**
 * Rastreador + teléfono (ver trazaUnica). Se recorre el día en orden:
 *  - mientras el rastreador anda con el camión, sus puntos son la traza; un hueco suyo de más de HUECO_RASTREADOR_MS
 *    lo cubre el teléfono si al empezar el hueco estaba cerca del rastreador (no uno olvidado en el depósito);
 *  - si estaban juntos y el teléfono se fue a más de 1 km mientras el rastreador se quedó quieto en el lugar
 *    (sostenido: 3 puntos y un minuto), el rastreador quedó olvidado: desde la última vez que estaban juntos, la traza
 *    es la del teléfono. Lo mismo si el rastreador nunca se movió y, pasada la citación (`o.desde`), el teléfono anda
 *    lejos. Si después vuelven a estar juntos (el camión pasó a buscarlo), vuelve a mandar el rastreador.
 * Los latidos que valen son los del teléfono mientras la traza es suya (el rastreador no late: su "sin posición" es
 * un hueco).
 */
function conRastreador(R: PuntoGps[], tel: { puntos: PuntoGps[]; latidos: LatidoGps[]; dispositivo: string | null }, o: OpcionesTraza): Traza {
  const P = tel.puntos
  const quietoMs = Math.max(HUECO_RASTREADOR_MS, (o.rastreadorQuietoSeg ?? AJUSTES_SEGUIMIENTO.rastreadorQuietoSeg) * 1000)
  const radioDeposito = (o.radioDepositoM ?? AJUSTES_SEGUIMIENTO.radioDepositoM) * FACTOR_SALIDA
  const enElDeposito = (x: { lat: number; lng: number }) => o.deposito != null && metrosEntre(x, o.deposito) <= radioDeposito
  const validosR = new Set(kmLimpios(R).validos)
  const validosP = new Set(kmLimpios(P).validos)

  // 1. Quién manda en cada momento: el rastreador (R) o, si quedó olvidado, el teléfono (P).
  const tramos: { quien: 'R' | 'P'; desde: number }[] = [{ quien: 'R', desde: -Infinity }]
  let seQuedo: RastreadorSeQuedo | null = null
  if (P.length) {
    let i = 0
    let k = 0
    let ultR: PuntoGps | null = null
    let primeroR: PuntoGps | null = null
    let maxR = 0
    let primeroP: PuntoGps | null = null
    let maxP = 0
    let juntos: { ts: number; donde: PuntoGps } | null = null
    let racha: { desde: number; n: number; frontera: number; donde: PuntoGps } | null = null
    let vuelta: { desde: number; n: number } | null = null
    let principal: 'R' | 'P' = 'R'
    const cambiar = (quien: 'R' | 'P', desde: number) => {
      principal = quien
      const u = tramos[tramos.length - 1]
      if (desde <= u.desde) u.quien = quien
      else tramos.push({ quien, desde })
    }
    while (i < R.length || k < P.length) {
      if (k >= P.length || (i < R.length && R[i].ts <= P[k].ts)) {
        const r = R[i++]
        if (!validosR.has(r)) continue
        ultR = r
        primeroR ??= r
        maxR = Math.max(maxR, metrosEntre(primeroR, r))
        continue
      }
      const p = P[k++]
      if (!validosP.has(p)) continue
      primeroP ??= p
      maxP = Math.max(maxP, metrosEntre(primeroP, p))
      if (!ultR) continue
      const quietoR = quietoEn(ultR)
      // La última posición del rastreador ya no dice dónde está (dejó de mandar): no se puede comparar.
      if (p.ts - ultR.ts > (quietoR ? VIGENCIA_QUIETO_MS : VIGENCIA_ANDANDO_MS)) {
        racha = null
        vuelta = null
        continue
      }
      const d = metrosEntre(p, ultR)
      const cerca = d <= JUNTOS_M + (quietoR ? 0 : holgura(ultR, p))
      if (principal === 'R') {
        if (cerca) {
          juntos = { ts: p.ts, donde: ultR }
          racha = null
          continue
        }
        const seSeparo = juntos != null && quietoR && d > SEPARADOS_M && metrosEntre(ultR, juntos.donde) <= QUEDO_M
        const nuncaSeMovio = !juntos && quietoR && maxR <= QUEDO_M && maxP > SEPARADOS_M && d > SEPARADOS_M && o.desde != null && p.ts >= o.desde
        if (!seSeparo && !nuncaSeMovio) {
          racha = null
          continue
        }
        racha ??= { desde: p.ts, n: 0, frontera: seSeparo ? juntos!.ts : Math.max(primeroP.ts, o.desde ?? -Infinity), donde: ultR }
        racha.n++
        if (racha.n >= SOSTENIDO_PUNTOS && p.ts - racha.desde >= SOSTENIDO_MS) {
          cambiar('P', racha.frontera)
          seQuedo = { desde: racha.frontera, lat: racha.donde.lat, lng: racha.donde.lng, enDeposito: enElDeposito(racha.donde) }
          juntos = null
          racha = null
          vuelta = null
        }
      } else {
        // Olvidado: vuelve a mandar cuando están juntos otra vez (dos puntos seguidos), porque el camión pasó a buscarlo.
        if (!cerca) {
          vuelta = null
          continue
        }
        vuelta ??= { desde: p.ts, n: 0 }
        vuelta.n++
        if (vuelta.n >= 2) {
          cambiar('R', vuelta.desde)
          seQuedo = null
          juntos = { ts: p.ts, donde: ultR }
          vuelta = null
        }
      }
    }
  }

  // 2. La traza: del teléfono donde quedó olvidado; del rastreador y, en sus huecos, del teléfono si anda con el camión.
  const traza: PuntoGps[] = []
  const conTelefono: [number, number][] = []
  const entre = (xs: PuntoGps[], desde: number, hasta: number) => xs.filter((x) => x.ts >= desde && x.ts < hasta)
  tramos.forEach((t, n) => {
    const hasta = tramos[n + 1]?.desde ?? Infinity
    const ps = entre(P, t.desde, hasta)
    if (t.quien === 'P') {
      traza.push(...ps)
      conTelefono.push([t.desde, hasta])
      return
    }
    const rs = entre(R, t.desde, hasta)
    traza.push(...rs)
    // Los huecos: antes del primer punto del rastreador, entre dos puntos suyos y después del último. Andando manda cada
    // ~30 s: sin nada en HUECO_RASTREADOR_MS es un hueco. Quieto manda espaciado (ahorra batería): es un hueco recién
    // pasado lo que se espera de un rastreador quieto, o si el teléfono muestra que el camión se fue de ahí (el
    // rastreador no avisó que arrancó: se apagó, quedó olvidado).
    for (let g = 0; g <= rs.length; g++) {
      const a = g > 0 ? rs[g - 1] : null
      const b = g < rs.length ? rs[g] : null
      const quietoA = a != null && quietoEn(a) && (!b || metrosEntre(a, b) <= 150)
      if (a && b && b.ts - a.ts <= (quietoA ? quietoMs : HUECO_RASTREADOR_MS)) continue
      const tope = b ? b.ts : hasta
      const enHueco = ps.filter((p) => p.ts > (a ? a.ts : t.desde) && p.ts < tope)
      if (!enHueco.length) continue
      // ¿Anda con el camión? Al empezar el hueco, cerca de donde estaba el rastreador (o, antes del primer punto del
      // rastreador, al terminar). Sin con qué comparar, se le cree.
      const conQue = a ? { r: a, p: enHueco[0] } : b ? { r: b, p: enHueco[enHueco.length - 1] } : null
      if (conQue && metrosEntre(conQue.p, conQue.r) > JUNTOS_M + holgura(conQue.r, conQue.p)) continue
      const desde = !a ? -Infinity : quietoA ? a.ts + quietoMs : a.ts + HUECO_RASTREADOR_MS
      const seFue = quietoA ? enHueco.findIndex((p) => validosP.has(p) && metrosEntre(p, a!) > SE_FUE_M) : -1
      const usados = enHueco.filter((p, n) => p.ts > desde || (seFue >= 0 && n >= seFue))
      if (!usados.length) continue
      traza.push(...usados)
      conTelefono.push([usados[0].ts, b ? b.ts : Infinity])
    }
  })
  traza.sort((a, b) => a.ts - b.ts)
  const conElTelefono = (ts: number) => conTelefono.some(([d, h]) => ts >= d && ts < h)
  const ultimoR = R[R.length - 1]
  // Se quedó (olvidado) si siguió mandando desde ahí después de separarse; si dejó de mandar, no se quedó: se apagó o se
  // quedó sin batería (eso lo avisa "no manda nada").
  const siguioMandando = seQuedo != null && R.some((r) => r.ts > seQuedo!.desde + SOSTENIDO_MS && metrosEntre(r, seQuedo!) <= QUEDO_M)
  return {
    puntos: traza,
    latidos: tel.latidos.filter((l) => conElTelefono(l.ts)),
    dispositivo: traza.at(-1)?.dispositivo || null,
    latidosTelefono: tel.latidos,
    rastreador: { dispositivo: ultimoR.dispositivo!, ultimo: ultimoR, seQuedo: siguioMandando ? seQuedo : null },
  }
}

/**
 * Una sola traza aunque la jornada reciba puntos de varios celulares (uno olvidado en el depósito con
 * la app andando, el viejo y el nuevo si cambió de celular, el del chofer y el del acompañante).
 *
 * Se recorre el día en orden y se sigue a un celular (el primero que mandó). Es pegajoso: mientras
 * mande, se lo sigue, salvo que
 *  - otro se separe de él: estaban juntos y el otro se fue a más de 1 km mientras el que se seguía se
 *    quedó en el lugar (salió el camión y el celular olvidado quedó en el depósito), o
 *  - el que se seguía nunca se movió, no está en el depósito y otro anda a más de 1 km de donde
 *    arrancó (quedó en la casa; si está en el depósito puede ser el del camión todavía cargando),
 * y las dos cosas tienen que sostenerse (3 puntos y un minuto): un punto con ruido no alcanza. Si deja
 * de mandar más que `huecoSeg` y otro sigue desde donde quedó, pasa a ése (cambió de celular).
 *
 * Así el olvidado no se queda con la traza aunque tenga ruido o alguien lo mueva mientras el camión
 * está parado en un cliente, y con dos celulares en el camión no alterna entre uno y otro. Los
 * latidos que valen son los del celular que se seguía en cada momento (y los de antes de guardar el
 * celular).
 */
function trazaDeTelefonos(puntos: PuntoGps[], latidos: LatidoGps[], o: OpcionesTraza = {}): { puntos: PuntoGps[]; latidos: LatidoGps[]; dispositivo: string | null } {
  const huecoSeg = o.huecoSeg ?? AJUSTES_SEGUIMIENTO.huecoSeg
  const radioDeposito = (o.radioDepositoM ?? AJUSTES_SEGUIMIENTO.radioDepositoM) * FACTOR_SALIDA
  const enElDeposito = (x: PuntoGps) => o.deposito != null && metrosEntre(x, o.deposito) <= radioDeposito
  const ordenados = [...puntos].sort((a, b) => a.ts - b.ts)
  const dispositivos = new Set(ordenados.map(dispositivoDe))
  if (dispositivos.size <= 1) {
    const unico = dispositivos.values().next().value ?? null
    return { puntos: ordenados, latidos: unico ? latidos.filter((l) => dispositivoDe(l) === unico || dispositivoDe(l) === '') : latidos, dispositivo: unico || null }
  }
  const crudosDe = new Map<string, PuntoGps[]>()
  for (const p of ordenados) {
    const g = crudosDe.get(dispositivoDe(p))
    if (g) g.push(p)
    else crudosDe.set(dispositivoDe(p), [p])
  }
  const validos = new Set<PuntoGps>()
  for (const g of crudosDe.values()) for (const p of kmLimpios(g).validos) validos.add(p)

  type Estado = {
    ultimoCrudo: PuntoGps | null
    ultimoValido: PuntoGps | null
    primero: PuntoGps | null
    /** Lo más lejos que estuvo de su primer punto. */
    maxDesp: number
    /** La última vez que estuvo junto al que se sigue, y dónde estaba ése. */
    juntos: { ts: number; pos: PuntoGps } | null
    /** Desde cuándo se cumple lo que hace falta para pasar a éste. */
    racha: { desde: number; n: number; frontera: number } | null
  }
  const est = new Map<string, Estado>([...dispositivos].map((id) => [id, { ultimoCrudo: null, ultimoValido: null, primero: null, maxDesp: 0, juntos: null, racha: null }]))
  /** Quién se sigue desde cuándo. */
  const tramos: { id: string; desde: number }[] = [{ id: dispositivoDe(ordenados[0]), desde: -Infinity }]
  const cambiar = (id: string, desde: number) => {
    const u = tramos[tramos.length - 1]
    if (desde <= u.desde) u.id = id
    else tramos.push({ id, desde })
    for (const e of est.values()) {
      e.juntos = null
      e.racha = null
    }
  }
  for (const p of ordenados) {
    const id = dispositivoDe(p)
    const e = est.get(id)!
    e.ultimoCrudo = p
    const valido = validos.has(p)
    if (valido) {
      e.primero ??= p
      e.maxDesp = Math.max(e.maxDesp, metrosEntre(e.primero, p))
      e.ultimoValido = p
    }
    const principal = tramos[tramos.length - 1].id
    if (id === principal) continue
    const P = est.get(principal)!
    // Dejó de mandar: si éste sigue desde donde quedó, es el mismo camión con otro celular.
    if (P.ultimoCrudo && p.ts - P.ultimoCrudo.ts > huecoSeg * 1000) {
      const desde = primeroDesde(crudosDe.get(id)!, P.ultimoCrudo.ts - 60_000)
      if (desde && metrosEntre(desde, P.ultimoCrudo) < 500) {
        cambiar(id, P.ultimoCrudo.ts + 1)
        continue
      }
    }
    if (!valido || !P.ultimoValido || !e.primero) continue
    const donde = P.ultimoValido
    if (metrosEntre(p, donde) <= JUNTOS_M) {
      e.juntos = { ts: p.ts, pos: donde }
      e.racha = null
      continue
    }
    const seSeparo = e.juntos != null && metrosEntre(p, donde) > SEPARADOS_M && metrosEntre(donde, e.juntos.pos) <= QUEDO_M
    const elOtroNuncaSeMovio = P.maxDesp <= QUEDO_M && !enElDeposito(donde) && metrosEntre(p, e.primero) > SEPARADOS_M
    if (!seSeparo && !elOtroNuncaSeMovio) {
      e.racha = null
      continue
    }
    // Si el otro nunca se movió, lo suyo no sirve: se reemplaza su tramo entero. Si se separaron, desde
    // la última vez que estaban juntos.
    e.racha ??= { desde: p.ts, n: 0, frontera: elOtroNuncaSeMovio ? -Infinity : e.juntos!.ts }
    e.racha.n++
    if (e.racha.n >= SOSTENIDO_PUNTOS && p.ts - e.racha.desde >= SOSTENIDO_MS) cambiar(id, e.racha.frontera)
  }
  // La traza: de cada tramo, los puntos del celular que se seguía.
  const traza: PuntoGps[] = []
  tramos.forEach((t, k) => {
    const hasta = tramos[k + 1]?.desde ?? Infinity
    for (const p of crudosDe.get(t.id) ?? []) if (p.ts >= t.desde && p.ts < hasta) traza.push(p)
  })
  // Cada latido vale si es del celular que se seguía en ese momento.
  let k = 0
  const suyos = [...latidos]
    .sort((a, b) => a.ts - b.ts)
    .filter((l) => {
      while (k + 1 < tramos.length && tramos[k + 1].desde <= l.ts) k++
      const d = dispositivoDe(l)
      return d === '' || d === tramos[k].id
    })
  return { puntos: traza, latidos: suyos, dispositivo: tramos[tramos.length - 1].id || null }
}

export function analizarRecorrido(e: EntradaAnalisis): ResultadoAnalisis {
  const aj = e.ajustes
  const citacion = instanteBA(e.fecha, e.inicioMin).getTime()
  const traza = trazaUnica(e.puntos, e.latidos, { huecoSeg: aj.huecoSeg, deposito: e.deposito, radioDepositoM: aj.radioDepositoM, desde: citacion, rastreadorQuietoSeg: aj.rastreadorQuietoSeg })
  const crudos = traza.puntos
  /**
   * Cuánto puede pasar sin datos después del punto `a` (y antes de `b`, si se sabe) sin que sea un hueco. Un rastreador
   * quieto manda cada varios minutos para ahorrar batería: si sigue en el mismo lugar, eso no es "sin señal".
   */
  const toleranciaTras = (a: PuntoGps, b: PuntoGps | null) =>
    (esRastreador(a.dispositivo) && (b ? metrosEntre(a, b) <= 150 : quietoEn(a)) ? Math.max(aj.huecoSeg, aj.rastreadorQuietoSeg) : aj.huecoSeg) * 1000
  const ultimoCrudo = crudos.at(-1) ?? null
  const { metros, validos: ps } = kmLimpios(crudos)
  const vel = velocidades(ps)
  const hitos: HitoSeguimiento[] = []
  const paradasGeo = e.paradas.filter((p) => p.lat != null && p.lng != null) as (ParadaSeguimiento & { lat: number; lng: number })[]
  const latidos = [...traza.latidos].sort((a, b) => a.ts - b.ts)

  // ── Zona de cada punto (depósito primero; si no, la parada más cercana dentro de su radio), con
  // histéresis: para salir de una zona hay que alejarse más de lo que hizo falta para entrar (un punto
  // con ruido a 105 m no corta la visita) y una parada vecina sólo le gana a la actual si queda
  // claramente más cerca.
  const porId = new Map(paradasGeo.map((q) => [q.id, q]))
  const zonas: Zona[] = []
  /** Ya estuvo en el depósito y se fue (lo que venga es volver… o pasar por al lado). */
  let estuvo = false
  let seFue = false
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]
    const previa = zonas.at(-1)
    if (previa?.tipo === 'deposito') estuvo = true
    else if (previa && estuvo) seFue = true
    // Después de irse, pasar rápido (sostenido) cerca del depósito es ir por la calle de al lado, no volver.
    const dePaso = seFue && mediana(vel.slice(Math.max(0, i - 1), i + 2)) > VELOCIDAD_PASO_MS
    const dDep = e.deposito && !dePaso ? metrosEntre(p, e.deposito) : Infinity
    let mejor: { id: number; d: number } | null = null
    for (const q of paradasGeo) {
      const d = metrosEntre(p, q)
      if (d <= aj.radioParadaM && (!mejor || d < mejor.d)) mejor = { id: q.id, d }
    }
    const margen = Math.max(25, (p.precision ?? 10) * 1.5)
    let z: Zona
    if (dDep <= aj.radioDepositoM) z = { tipo: 'deposito' }
    // Saliendo del depósito el margen de la histéresis no se traga a un cliente que está ahí nomás:
    // si el punto está en la geocerca de una parada y más cerca de ella, es la parada.
    else if (previa?.tipo === 'deposito' && dDep <= aj.radioDepositoM * FACTOR_SALIDA && !(mejor != null && mejor.d + margen < dDep)) z = { tipo: 'deposito' }
    else {
      z = mejor ? { tipo: 'parada', id: mejor.id } : { tipo: 'ruta' }
      const actual = previa?.tipo === 'parada' ? porId.get(previa.id) : undefined
      if (previa?.tipo === 'parada' && actual) {
        const dAct = metrosEntre(p, actual)
        const otraMasCerca = mejor != null && mejor.id !== previa.id && mejor.d + margen < dAct
        if (dAct <= aj.radioParadaM * FACTOR_SALIDA && !otraMasCerca) z = previa
      }
    }
    zonas.push(z)
  }

  // ── Corridas de puntos seguidos en la misma zona.
  const crudas: Corrida[] = []
  for (let i = 0; i < ps.length; i++) {
    const u = crudas.at(-1)
    if (u && clave(u.zona) === clave(zonas[i])) u.i1 = i
    else crudas.push({ zona: zonas[i], i0: i, i1: i })
  }
  // Salió un momento y volvió a la misma parada (o al depósito): es la misma estadía. Si en el medio
  // manejó de verdad (salió del depósito y volvió a pasar por al lado), no: ya se había ido.
  const recorrido = (i0: number, i1: number) => {
    let m = 0
    for (let i = i0 + 1; i <= i1; i++) m += metrosEntre(ps[i - 1], ps[i])
    return m
  }
  const corridas: Corrida[] = []
  for (const c of crudas) {
    const n = corridas.length
    const medio = corridas[n - 1]
    const antes = corridas[n - 2]
    if (
      c.zona.tipo !== 'ruta' &&
      medio?.zona.tipo === 'ruta' &&
      antes &&
      clave(antes.zona) === clave(c.zona) &&
      ps[c.i0].ts - ps[antes.i1].ts <= REINGRESO_MS &&
      recorrido(antes.i1, c.i0) < MANEJO_REAL_M
    ) {
      for (let i = medio.i0; i <= medio.i1; i++) zonas[i] = c.zona
      corridas.pop()
      antes.i1 = c.i1
    } else corridas.push({ ...c })
  }
  const dur = (c: Corrida) => ps[c.i1].ts - ps[c.i0].ts
  /** Salida de una corrida: el primer punto afuera (o null si sigue adentro). */
  const salidaDe = (c: Corrida) => (c.i1 + 1 < ps.length ? ps[c.i1 + 1].ts : null)
  /** ¿Lo que marcó el chofer en esa parada cae en esta estadía (con unos minutos de margen)? */
  const marcoAhi = (id: number, llegada: number, salida: number | null) => {
    const p = e.paradas.find((x) => x.id === id)
    const hasta = (salida ?? e.ahora) + MARGEN_BOTON_MS
    return [p?.llegadaBoton, p?.salidaBoton].some((m) => m != null && m >= llegada - MARGEN_BOTON_MS && m <= hasta)
  }

  // ── Visitas a paradas: dentro de la geocerca, casi quieto y unos minutos (visitaMinSeg), o lo que
  // coincida con los botones. Mientras sigue ahí, alcanza con ~1 minuto sólo en la parada que le toca
  // (la primera del plan que no está cerrada ni visitada): un semáforo a una cuadra de un cliente que
  // viene después no se anuncia como "llegó a" mientras dura.
  type Visita = VisitaAuto & { principal: boolean; coincide: boolean }
  const visitas: Visita[] = []
  const enVisita = new Set<number>()
  const enOrdenPlan = [...e.paradas].sort((a, b) => a.vuelta - b.vuelta || a.orden - b.orden)
  const leToca = () => enOrdenPlan.find((p) => !estaCerradaTxt(p.estado) && !visitas.some((v) => v.paradaId === p.id && v.salida != null))?.id ?? null
  for (const c of corridas) {
    if (c.zona.tipo !== 'parada') continue
    const vs = vel.slice(c.i0, c.i1 + 1)
    const sigue = c.i1 === ps.length - 1 && !e.finReal
    const largo = dur(c) + (sigue ? Math.max(0, e.ahora - ps[c.i1].ts) : 0)
    if (largo < aj.quietoLlegadaSeg * 1000 || mediana(vs) > aj.velocidadQuietoMs) continue
    // Todas las paradas cuya geocerca contiene el lugar donde se quedó (dos expresos pegados, por ejemplo).
    const centro = { lat: 0, lng: 0 }
    for (let i = c.i0; i <= c.i1; i++) {
      centro.lat += ps[i].lat / (c.i1 - c.i0 + 1)
      centro.lng += ps[i].lng / (c.i1 - c.i0 + 1)
    }
    const ids = new Set([c.zona.id, ...paradasGeo.filter((q) => metrosEntre(centro, q) <= aj.radioParadaM).map((q) => q.id)])
    const llegada = ps[c.i0].ts
    const salida = sigue ? null : salidaDe(c)
    const corta = largo < aj.visitaMinSeg * 1000
    let alguna = false
    for (const id of ids) {
      const coincide = marcoAhi(id, llegada, salida)
      if (corta && !coincide && !(sigue && id === leToca())) continue
      alguna = true
      visitas.push({ paradaId: id, llegada, salida, minutos: r1(minutos((salida ?? e.ahora) - llegada)), principal: id === c.zona.id, coincide })
    }
    if (alguna) for (let i = c.i0; i <= c.i1; i++) enVisita.add(i)
  }
  // Una visita por parada: la que coincide con los botones; si no, una donde esa parada era la más
  // cercana (así una parada pegada a otra no toma el horario de la de al lado) y, entre ésas, la más
  // larga (quedarse un rato en el tránsito cerca de un cliente que viene después no le gana a la
  // visita de verdad).
  const puntaje = (v: Visita) => [v.coincide ? 1 : 0, v.principal ? 1 : 0, (v.salida ?? e.ahora) - v.llegada, -v.llegada]
  const mejorQue = (a: Visita, b: Visita) => {
    const [pa, pb] = [puntaje(a), puntaje(b)]
    for (let k = 0; k < pa.length; k++) if (pa[k] !== pb[k]) return pa[k] > pb[k]
    return false
  }
  const visitaDe = new Map<number, Visita>()
  for (const v of visitas) {
    const ya = visitaDe.get(v.paradaId)
    if (!ya || mejorQue(v, ya)) visitaDe.set(v.paradaId, v)
  }

  // ── Depósito: llegada a la citación, carga, salida de cada vuelta y regreso entre vueltas.
  const vueltas: VueltaReal[] = []
  let llegadaCitacion: number | null = null
  /** No se puede medir la puntualidad: el GPS arrancó tarde (ya adentro del depósito, o afuera y entregando). */
  let citacionSinDato = false
  let visitoAlgo = false
  /** La vuelta (del plan) más alta de lo que visitó desde la última vez en el depósito. */
  let vueltaVisitada = 0
  const enDeposito = new Set<number>()
  const vueltaDe = (id: number) => e.paradas.find((p) => p.id === id)?.vuelta ?? 1
  /** La carga se cuenta desde que llegó, pero no desde antes de la citación (esperar no es cargar). */
  const carga = (llegada: number, salida: number | null) => r1(minutos(Math.max(0, (salida ?? e.ahora) - Math.max(llegada, citacion))))
  for (const c of corridas) {
    if (c.zona.tipo === 'parada') {
      for (const v of visitas) {
        if (v.llegada !== ps[c.i0].ts) continue
        visitoAlgo = true
        vueltaVisitada = Math.max(vueltaVisitada, vueltaDe(v.paradaId))
      }
    }
    if (c.zona.tipo !== 'deposito') continue
    const llegada = ps[c.i0].ts
    const salida = salidaDe(c)
    const actual = vueltas.at(-1)
    // Ya había salido y vuelve a pasar cerca sin entregar nada ni frenar (despacio, en el tránsito de
    // la avenida de al lado): no volvió al depósito, sigue en camino (no "Cargando" de nuevo).
    if (actual && !visitoAlgo && (salida ?? e.ahora) - llegada < 2 * 60_000 && mediana(vel.slice(c.i0, c.i1 + 1)) > aj.velocidadQuietoMs) continue
    for (let i = c.i0; i <= c.i1; i++) enDeposito.add(i)
    if (!actual) {
      if (visitoAlgo) {
        // El GPS arrancó afuera y ya entregó (prendió tarde la app): esto es el regreso de esa vuelta,
        // no la llegada a la citación, que no se vio.
        citacionSinDato = true
        const n = Math.max(1, vueltaVisitada)
        vueltas.push({ numero: n, llegadaDeposito: null, salida: null, regreso: llegada, cargaMin: null })
        vueltas.push({ numero: n + 1, llegadaDeposito: llegada, salida, regreso: null, cargaMin: carga(llegada, salida) })
        visitoAlgo = false
        vueltaVisitada = 0
        continue
      }
      // Primera vez en el depósito: la llegada a la citación. Si el GPS arrancó ya adentro y después de
      // la citación, el primer punto es la llegada sólo si desde ahí se quedó por lo menos la carga del
      // plan (tocó "Iniciar" al llegar). Si se fue antes (lo tocó al salir, o a mitad de la carga), no
      // se sabe a qué hora llegó; mientras sigue cargando, todavía no se sabe.
      llegadaCitacion = llegada
      if (c.i0 === 0 && llegada > citacion + aj.toleranciaCitacionMin * 60_000) {
        const cargaPlan = e.cargasPlan?.[1] ?? e.cargaMin
        if ((salida ?? e.ahora) - llegada < cargaPlan * 60_000) citacionSinDato = true
      }
      vueltas.push({ numero: 1, llegadaDeposito: llegada, salida, regreso: null, cargaMin: carga(llegada, salida) })
      continue
    }
    // Pasó por el depósito sin quedarse (o volvió antes de entregar nada): sigue la misma vuelta.
    const largo = (salida ?? e.ahora) - llegada
    if (!visitoAlgo || largo < 2 * 60_000) {
      if (!visitoAlgo) {
        actual.salida = salida
        actual.cargaMin = carga(actual.llegadaDeposito ?? llegada, salida)
      }
      continue
    }
    actual.regreso = llegada
    vueltas.push({ numero: actual.numero + 1, llegadaDeposito: llegada, salida, regreso: null, cargaMin: carga(llegada, salida) })
    visitoAlgo = false
    vueltaVisitada = 0
  }
  // Entregando sin haber pasado nunca por el depósito: el GPS arrancó afuera.
  if (!vueltas.length && visitoAlgo) citacionSinDato = true
  const puntualidadMin = llegadaCitacion != null && !citacionSinDato ? r1(minutos(llegadaCitacion - citacion)) : null
  if (llegadaCitacion != null) {
    hitos.push({
      clave: 'deposito:llegada',
      tipo: 'llegada_deposito',
      ts: llegadaCitacion,
      hasta: null,
      paradaId: null,
      vuelta: 1,
      lat: e.deposito?.lat ?? null,
      lng: e.deposito?.lng ?? null,
      datos: { puntualidadMin, citacion, desdeElPrimerPunto: llegadaCitacion === ps[0]?.ts, ...(citacionSinDato ? { sinDato: true } : {}) },
    })
  }
  for (const v of vueltas) {
    if (v.numero > 1 && v.llegadaDeposito != null) {
      hitos.push({ clave: `deposito:regreso:${v.numero - 1}`, tipo: 'regreso_deposito', ts: v.llegadaDeposito, hasta: null, paradaId: null, vuelta: v.numero - 1, lat: e.deposito?.lat ?? null, lng: e.deposito?.lng ?? null, datos: {} })
    }
    if (v.salida != null) {
      hitos.push({
        clave: `deposito:salida:${v.numero}`,
        tipo: 'salida_deposito',
        ts: v.salida,
        hasta: null,
        paradaId: null,
        vuelta: v.numero,
        lat: e.deposito?.lat ?? null,
        lng: e.deposito?.lng ?? null,
        datos: { cargaMin: v.cargaMin, ...(v.numero === 1 && v.llegadaDeposito != null ? { desdeCitacionMin: r1(minutos(v.salida - Math.max(citacion, v.llegadaDeposito))) } : {}) },
      })
    }
  }

  // ── Llegada y salida de cada parada (y si coincide con lo que marcó el chofer).
  for (const p of e.paradas) {
    const v = visitaDe.get(p.id)
    if (!v) continue
    const difLlegada = p.llegadaBoton != null ? r1(minutos(p.llegadaBoton - v.llegada)) : null
    const difSalida = p.salidaBoton != null && v.salida != null ? r1(minutos(p.salidaBoton - v.salida)) : null
    const coincide = (difLlegada == null || Math.abs(difLlegada) <= 5) && (difSalida == null || Math.abs(difSalida) <= 5)
    const datos = { minutos: v.minutos, difLlegadaMin: difLlegada, difSalidaMin: difSalida, coincide }
    hitos.push({ clave: `parada:${p.id}:llegada`, tipo: 'llegada_parada', ts: v.llegada, hasta: v.salida, paradaId: p.id, vuelta: p.vuelta, lat: p.lat, lng: p.lng, datos })
    if (v.salida != null) hitos.push({ clave: `parada:${p.id}:salida`, tipo: 'salida_parada', ts: v.salida, hasta: null, paradaId: p.id, vuelta: p.vuelta, lat: p.lat, lng: p.lng, datos })
  }

  // ── Paradas no planificadas: quieto (radio ~60 m) más de N minutos fuera de paradas y depósito.
  // Lo que sigue quieto cuenta hasta ahora sólo mientras el teléfono sigue mandando: en un corte de
  // señal no se sabe si se quedó (los puntos que llegan después dicen qué pasó).
  type Quieto = { i0: number; i1: number; lat: number; lng: number }
  const quietos: Quieto[] = []
  // (Un rastreador quieto manda espaciado: lo que dijo vale hasta que se espera el próximo.)
  const hastaDondeSeSabe = Math.min(e.ahora, (ultimoCrudo?.ts ?? e.ahora) + (ultimoCrudo && esRastreador(ultimoCrudo.dispositivo) && quietoEn(ultimoCrudo) ? aj.rastreadorQuietoSeg * 1000 : TOLERANCIA_SENAL_MS))
  {
    let i0 = 0
    for (let i = 1; i <= ps.length; i++) {
      const fuera = i === ps.length || metrosEntre(ps[i0], ps[i]) > Math.max(60, (ps[i].precision ?? 0) * 1.5)
      if (!fuera) continue
      const i1 = i - 1
      const sigue = i === ps.length && !e.finReal
      const largo = ps[i1].ts - ps[i0].ts + (sigue ? Math.max(0, hastaDondeSeSabe - ps[i1].ts) : 0)
      if (largo >= aj.paradaNoPlanificadaMin * 60_000) {
        let lat = 0
        let lng = 0
        for (let k = i0; k <= i1; k++) {
          lat += ps[k].lat / (i1 - i0 + 1)
          lng += ps[k].lng / (i1 - i0 + 1)
        }
        quietos.push({ i0, i1, lat, lng })
      }
      i0 = i
    }
  }
  const noPlanificadas: Quieto[] = []
  const enNoPlan = new Set<number>()
  for (const q of quietos) {
    const lugar = { lat: q.lat, lng: q.lng }
    if (e.deposito && metrosEntre(lugar, e.deposito) <= aj.radioDepositoM) continue
    if (paradasGeo.some((p) => metrosEntre(lugar, p) <= aj.radioParadaM * 1.5)) continue
    let k = q.i0
    for (; k <= q.i1; k++) if (!enVisita.has(k) && !enDeposito.has(k)) break
    if (k > q.i1) continue
    noPlanificadas.push(q)
    for (let i = q.i0; i <= q.i1; i++) enNoPlan.add(i)
    const sigue = q.i1 === ps.length - 1 && !e.finReal
    const desde = ps[q.i0].ts
    const hasta = sigue ? null : ps[q.i1].ts
    const mins = r1(minutos((hasta ?? e.ahora) - desde))
    const minDia = minutoDelDia(e.fecha, desde)
    const posible = mins >= 20 && mins <= 80 && minDia >= 690 && minDia <= 900 ? 'almuerzo' : mins < 10 ? 'breve' : null
    hitos.push({ clave: `noplan:${desde}`, tipo: 'parada_no_planificada', ts: desde, hasta, paradaId: null, vuelta: null, lat: q.lat, lng: q.lng, datos: { minutos: mins, posible } })
  }

  // ── Desvíos de la ruta planificada.
  const indice = e.planGeometria?.length ? new IndiceRuta(e.planGeometria, Math.max(100, aj.desvioM / 2)) : null
  let desvioActual: ResultadoAnalisis['desvio'] = null
  if (indice && !indice.vacio) {
    let ini: number | null = null
    let max = 0
    const cerrar = (fin: number, sigue: boolean) => {
      if (ini == null) return
      const desde = ps[ini].ts
      const hastaTs = sigue ? e.ahora : ps[fin].ts
      if (hastaTs - desde >= aj.desvioMin * 60_000) {
        const medio = ps[Math.floor((ini + fin) / 2)]
        hitos.push({ clave: `desvio:${desde}`, tipo: 'desvio', ts: desde, hasta: sigue ? null : ps[fin].ts, paradaId: null, vuelta: null, lat: medio.lat, lng: medio.lng, datos: { metrosMax: Math.round(max), minutos: r1(minutos(hastaTs - desde)) } })
        if (sigue) desvioActual = { desde, metros: Math.round(max), minutos: r1(minutos(hastaTs - desde)) }
      }
      ini = null
      max = 0
    }
    for (let i = 0; i < ps.length; i++) {
      const lejos = zonas[i].tipo === 'ruta' && !enNoPlan.has(i) ? indice.distancia(ps[i]) : 0
      if (lejos > aj.desvioM) {
        if (ini == null) ini = i
        max = Math.max(max, Number.isFinite(lejos) ? lejos : aj.desvioM * 2)
      } else if (ini != null) cerrar(i - 1, false)
    }
    if (ini != null) cerrar(ps.length - 1, !e.finReal && e.ahora - ps[ps.length - 1].ts < aj.huecoSeg * 1000)
  }

  // ── Exceso de velocidad (sostenido).
  let excesoActual: ResultadoAnalisis['exceso'] = null
  {
    const lim = aj.velocidadMaximaKmh / 3.6
    let ini: number | null = null
    let max = 0
    for (let i = 0; i <= ps.length; i++) {
      if (i < ps.length && vel[i] > lim) {
        if (ini == null) ini = i
        max = Math.max(max, vel[i])
        continue
      }
      if (ini != null) {
        const fin = i - 1
        if (ps[fin].ts - ps[ini].ts >= aj.excesoMinSeg * 1000) {
          // Un rastreador manda cada ~30 s: mientras no pase un poco más que eso, sigue.
          const sigue = i === ps.length && !e.finReal && e.ahora - ps[fin].ts < (esRastreador(ps[fin].dispositivo) ? 75_000 : 30_000)
          hitos.push({ clave: `exceso:${ps[ini].ts}`, tipo: 'exceso_velocidad', ts: ps[ini].ts, hasta: sigue ? null : ps[fin].ts, paradaId: null, vuelta: null, lat: ps[ini].lat, lng: ps[ini].lng, datos: { maxKmh: Math.round(max * 3.6), segundos: Math.round((ps[fin].ts - ps[ini].ts) / 1000) } })
          if (sigue) excesoActual = { desde: ps[ini].ts, maxKmh: Math.round(max * 3.6) }
        }
        ini = null
        max = 0
      }
    }
  }

  // ── Sin señal (los puntos llegaron tarde, juntos): el recorrido está, pero logística no lo vio en vivo.
  {
    let ini: number | null = null
    let atraso = 0
    let n = 0
    for (let i = 0; i <= ps.length; i++) {
      const p = ps[i]
      const tarde = p && p.recibido != null && p.recibido - p.ts >= aj.atrasoSinSenalSeg * 1000
      if (tarde) {
        if (ini == null) ini = i
        atraso = Math.max(atraso, p.recibido! - p.ts)
        n++
        continue
      }
      if (ini != null) {
        const fin = i - 1
        hitos.push({ clave: `senal:${ps[ini].ts}`, tipo: 'sin_senal', ts: ps[ini].ts, hasta: ps[fin].ts, paradaId: null, vuelta: null, lat: ps[ini].lat, lng: ps[ini].lng, datos: { atrasoMaxSeg: Math.round(atraso / 1000), puntos: n, recuperado: true } })
        ini = null
        atraso = 0
        n = 0
      }
    }
  }

  // ── Huecos sin datos: ¿GPS apagado, app cerrada o sin señal? Cuenta todo lo que mandó el teléfono,
  // también los puntos imprecisos que no sirven para el recorrido (bajo un techo, en la playa de un
  // expreso): mientras lleguen, el teléfono y el GPS siguen andando.
  const clasificar = (ls: LatidoGps[], vacio: EstadoSeguimiento): EstadoSeguimiento => {
    if (!ls.length) return vacio
    if (ls.some((l) => l.gps === false)) return 'gps_apagado'
    if (ls.some((l) => l.primerPlano === false && l.app === 'web')) return 'app_cerrada'
    // Late y dice que el GPS está prendido: no consigue posición (no es que lo apagó).
    return 'sin_senal'
  }
  const senal = crudos.map((p) => p.ts)
  // Si el latido dice que el GPS está apagado, es un hueco sin esperar los huecoSeg (alcanza con que
  // falten unos puntos), y queda aunque el GPS vuelva enseguida. Un hueco del rastreador sin latidos del teléfono es
  // "sin señal" (el rastreador no tiene una app que se cierre).
  const huecos: { desde: number; hasta: number; estado: EstadoSeguimiento; enCurso: boolean }[] = []
  for (let i = 1; i < senal.length; i++) {
    const [desde, hasta] = [senal[i - 1], senal[i]]
    const enElMedio = latidos.filter((l) => l.ts > desde && l.ts <= hasta)
    const apagado = hasta - desde > HUECO_GPS_APAGADO_MS && enElMedio.some((l) => l.gps === false)
    const vacio: EstadoSeguimiento = hasta >= e.ahora - 1000 || esRastreador(crudos[i - 1].dispositivo) ? 'sin_senal' : 'app_cerrada'
    if (hasta - desde > toleranciaTras(crudos[i - 1], crudos[i]) || apagado) huecos.push({ desde, hasta, estado: clasificar(enElMedio, vacio), enCurso: false })
  }
  const ultimo = ps.at(-1) ?? null
  const ultimaSenal = senal.at(-1) ?? null
  if (!e.finReal) {
    const desde = ultimaSenal ?? Math.max(citacion, latidos[0]?.ts ?? citacion)
    // En curso: lo dice el último latido (si es reciente). Si en este hueco el GPS estuvo apagado y el
    // último latido dice que se prendió hace muy poco, todavía es el GPS apagado: el primer punto tarda
    // unos segundos en llegar (no es un "sin señal" que dura lo que tarda ese punto).
    const enElHueco = latidos.filter((l) => l.ts > desde)
    const reciente = enElHueco.filter((l) => e.ahora - l.ts <= aj.huecoSeg * 1000).at(-1)
    const recienPrendido = reciente != null && reciente.gps !== false && e.ahora - reciente.ts < PRIMER_PUNTO_GPS_MS && enElHueco.some((l) => l.gps === false)
    const apagado = (reciente?.gps === false || recienPrendido) && e.ahora - desde > HUECO_GPS_APAGADO_MS
    if ((e.ahora - desde > (ultimoCrudo ? toleranciaTras(ultimoCrudo, null) : aj.huecoSeg * 1000) || apagado) && (ultimaSenal != null || latidos.length)) {
      huecos.push({ desde, hasta: e.ahora, estado: recienPrendido ? 'gps_apagado' : clasificar(reciente ? [reciente] : [], 'sin_senal'), enCurso: true })
    }
  }
  for (const h of huecos) {
    const p = crudos.find((x) => x.ts === h.desde) ?? null
    hitos.push({ clave: `hueco:${h.desde}`, tipo: h.estado === 'sin_senal' ? 'sin_senal' : h.estado === 'gps_apagado' ? 'gps_apagado' : 'app_cerrada', ts: h.desde, hasta: h.enCurso ? null : h.hasta, paradaId: null, vuelta: null, lat: p?.lat ?? null, lng: p?.lng ?? null, datos: { minutos: r1(minutos(h.hasta - h.desde)), sinDatos: true } })
  }

  // ── Estados en el tiempo.
  const estadoPunto = (i: number): { estado: EstadoSeguimiento; paradaId?: number | null } => {
    if (enDeposito.has(i)) return { estado: 'en_deposito' }
    if (enVisita.has(i)) return { estado: 'en_cliente', paradaId: zonas[i].tipo === 'parada' ? zonas[i].id : null }
    if (enNoPlan.has(i)) return { estado: 'detenido' }
    return { estado: 'manejando' }
  }
  const segmentos: SegmentoEstado[] = []
  const agregar = (s: SegmentoEstado) => {
    const u = segmentos.at(-1)
    if (u && u.estado === s.estado && (u.paradaId ?? null) === (s.paradaId ?? null) && Math.abs(u.hasta - s.desde) < 1000) u.hasta = s.hasta
    else if (s.hasta > s.desde) segmentos.push(s)
  }
  // Los huecos de antes del primer punto preciso (sólo llegaban imprecisos).
  for (const h of huecos) if (h.desde < (ps[0]?.ts ?? Infinity)) agregar({ estado: h.estado, desde: h.desde, hasta: h.hasta })
  for (let i = 0; i < ps.length; i++) {
    // Cada punto preciso vale hasta el siguiente (los imprecisos del medio no lo mueven); el último,
    // mientras el teléfono siga mandando algo.
    const finTramo = i + 1 < ps.length ? ps[i + 1].ts : (e.finReal ?? Math.min(e.ahora, Math.max(ps[i].ts, ultimaSenal ?? ps[i].ts) + (ultimoCrudo ? toleranciaTras(ultimoCrudo, null) : aj.huecoSeg * 1000)))
    let desde = ps[i].ts
    for (const h of huecos) {
      if (h.desde < desde || h.desde >= finTramo) continue
      agregar({ ...estadoPunto(i), desde, hasta: Math.max(h.desde, desde + 1000) })
      agregar({ estado: h.estado, desde: h.desde, hasta: h.hasta })
      desde = h.hasta
    }
    if (finTramo > desde) agregar({ ...estadoPunto(i), desde, hasta: finTramo })
  }
  if (e.finReal && segmentos.length) agregar({ estado: 'terminada', desde: e.finReal, hasta: Math.max(e.finReal + 1000, e.ahora) })

  // ── Estado actual.
  let estado: EstadoSeguimiento = 'sin_datos'
  let estadoDesde: number | null = null
  if (e.finReal) {
    estado = 'terminada'
    estadoDesde = e.finReal
  } else {
    const enCurso = huecos.find((h) => h.enCurso)
    if (enCurso) {
      estado = enCurso.estado
      estadoDesde = enCurso.desde
    } else if (ultimo) {
      const u = segmentos.at(-1)
      estado = u?.estado ?? 'manejando'
      estadoDesde = u?.desde ?? ultimo.ts
    }
  }
  let paradaActualId: number | null = null
  let paradaActualDesde: number | null = null
  const ultimaCorrida = corridas.at(-1)
  // En un cliente; o se quedó sin datos estando en uno (sigue ahí hasta que se sepa otra cosa).
  const sinDatosEnCliente = huecos.some((h) => h.enCurso) && ultimaCorrida != null && enVisita.has(ultimaCorrida.i1)
  if ((estado === 'en_cliente' || sinDatosEnCliente) && ultimaCorrida?.zona.tipo === 'parada') {
    paradaActualId = ultimaCorrida.zona.id
    paradaActualDesde = ps[ultimaCorrida.i0].ts
  }

  // ── Entregas fuera de secuencia (en el orden en que llegó, contra el del plan; misma vuelta).
  const fueraDeSecuencia: number[] = []
  {
    const llegadas = e.paradas
      .map((p) => ({ p, t: visitaDe.get(p.id)?.llegada ?? p.llegadaBoton ?? (estaCerradaTxt(p.estado) && p.salidaBoton != null ? p.salidaBoton : null) }))
      .filter((x): x is { p: ParadaSeguimiento; t: number } => x.t != null)
    for (const { p, t } of llegadas) {
      const antes = llegadas.find((o) => o.p.vuelta === p.vuelta && o.p.orden < p.orden && o.t > t)
      if (antes) {
        fueraDeSecuencia.push(p.id)
        hitos.push({ clave: `secuencia:${p.id}`, tipo: 'fuera_de_secuencia', ts: t, hasta: null, paradaId: p.id, vuelta: p.vuelta, lat: p.lat, lng: p.lng, datos: { ordenPlan: p.orden, antesQue: antes.p.id, nombre: p.nombre } })
      }
    }
  }

  // ── Tramos: manejo planificado contra real (sin las paradas no planificadas del medio).
  const tramos: TramoReal[] = []
  {
    type Evento = { tipo: 'dep' | 'par'; id: number; vuelta: number; llegada: number; salida: number | null }
    const evs: Evento[] = [
      ...vueltas.filter((v) => v.salida != null).map((v) => ({ tipo: 'dep' as const, id: v.numero, vuelta: v.numero, llegada: v.llegadaDeposito ?? v.salida!, salida: v.salida })),
      ...[...visitaDe.values()].map((v) => ({ tipo: 'par' as const, id: v.paradaId, vuelta: e.paradas.find((p) => p.id === v.paradaId)?.vuelta ?? 1, llegada: v.llegada, salida: v.salida })),
    ].sort((a, b) => a.llegada - b.llegada)
    for (let k = 1; k < evs.length; k++) {
      const desde = evs[k - 1]
      const hasta = evs[k]
      if (hasta.tipo !== 'par' || desde.salida == null || hasta.llegada <= desde.salida) continue
      const p = e.paradas.find((x) => x.id === hasta.id)!
      const previo = e.paradas.find((x) => x.vuelta === p.vuelta && x.orden === p.orden - 1)
      const esComoElPlan = p.orden === 1 ? desde.tipo === 'dep' : desde.tipo === 'par' && previo?.id === desde.id
      const parado = noPlanificadas.filter((q) => ps[q.i0].ts >= desde.salida! && ps[q.i1].ts <= hasta.llegada).reduce((s, q) => s + (ps[q.i1].ts - ps[q.i0].ts), 0)
      const realMin = r1(minutos(hasta.llegada - desde.salida - parado))
      const salidaMin = minutoDelDia(e.fecha, desde.salida)
      let planMin: number | null = null
      let libreMin: number | null = null
      if (esComoElPlan && p.manejoPlanMin != null && p.manejoPlanMin > 0) {
        planMin = r1(p.manejoPlanMin)
        const salidaPlan = (p.etaLlegada ?? salidaMin) - p.manejoPlanMin
        libreMin = r1(p.manejoPlanMin / factorTrafico(e.trafico, salidaPlan))
      }
      const metrosTramo = kmLimpios(ps.filter((x) => x.ts >= desde.salida! && x.ts <= hasta.llegada)).metros
      const t: TramoReal = {
        desde: desde.tipo === 'dep' ? `deposito:${desde.id}` : `parada:${desde.id}`,
        hasta: p.id,
        salida: desde.salida,
        llegada: hasta.llegada,
        salidaMin: Math.round(salidaMin),
        realMin,
        planMin,
        libreMin,
        factorObservado: libreMin && libreMin > 0.5 ? Math.round((realMin / libreMin) * 100) / 100 : null,
        metros: Math.round(metrosTramo),
      }
      tramos.push(t)
      hitos.push({ clave: `tramo:${t.desde}:${p.id}`, tipo: 'tramo', ts: t.salida, hasta: t.llegada, paradaId: p.id, vuelta: p.vuelta, lat: null, lng: null, datos: { ...t } })
    }
  }

  // ── Recorrido: velocidad máxima (sostenida unos segundos) y promedio en movimiento.
  let velMax = 0
  for (let i = 1; i < ps.length; i++) {
    if (ps[i].ts - ps[i - 1].ts > 60_000) continue
    velMax = Math.max(velMax, Math.min(vel[i], vel[i - 1]))
  }
  // Promedio en movimiento: la velocidad de los puntos andando (> 4 km/h), pesada por el tiempo.
  let tMov = 0
  let vMov = 0
  for (let i = 1; i < ps.length; i++) {
    const dt = ps[i].ts - ps[i - 1].ts
    if (dt > 60_000 || vel[i] < 1.1) continue
    tMov += dt
    vMov += vel[i] * dt
  }

  // ── Lo que está pasando ahora.
  const ultimaNoPlan = noPlanificadas.at(-1)
  const detenido =
    ultimaNoPlan && ultimaNoPlan.i1 === ps.length - 1 && !e.finReal && estado === 'detenido'
      ? { desde: ps[ultimaNoPlan.i0].ts, lat: ultimaNoPlan.lat, lng: ultimaNoPlan.lng, minutos: r1(minutos(e.ahora - ps[ultimaNoPlan.i0].ts)) }
      : null

  return {
    hitos,
    segmentos,
    visitas: [...visitaDe.values()].map(({ paradaId, llegada, salida, minutos }) => ({ paradaId, llegada, salida, minutos })),
    vueltas,
    tramos,
    estado,
    estadoDesde,
    paradaActualId,
    paradaActualDesde,
    ultimaPosicion: ultimo,
    fuente: ultimo ? fuenteDe(ultimo.dispositivo) : null,
    dispositivo: traza.dispositivo,
    // El del teléfono (su batería, su GPS), aunque la traza sea la del rastreador.
    ultimoLatido: [...traza.latidosTelefono].sort((a, b) => a.ts - b.ts).at(-1) ?? null,
    rastreadorSeQuedo: traza.rastreador?.seQuedo ?? null,
    metros: Math.round(metros),
    velMaxKmh: Math.round(velMax * 3.6),
    velPromKmh: tMov > 30_000 ? Math.round((vMov / tMov) * 3.6 * 10) / 10 : 0,
    citacion: { llegada: llegadaCitacion, puntualidadMin, ...(citacionSinDato ? { sinDato: true } : {}) },
    detenido,
    desvio: desvioActual,
    exceso: excesoActual,
    fueraDeSecuencia,
    noPlanificadas: noPlanificadas.length,
  }
}

const estaCerradaTxt = (e: string) => e === 'entregada' || e === 'parcial' || e === 'no_entregada'

/** Minuto del día (Buenos Aires) del plan de `fecha`, para un instante. */
export function minutoDelDia(fecha: string, ms: number): number {
  return (ms - instanteBA(fecha, 0).getTime()) / 60_000
}

// ───────────────────────────── ETA en vivo ─────────────────────────────

/**
 * Un nodo de lo que falta: una parada o el depósito (volver a cargar / terminar ahí). `desde` (ms):
 * la carga no empieza antes (la citación, si todavía no es la hora).
 */
export type NodoEta = { tipo: 'parada'; id: number; atencionMin: number; ventanas: Ventana[]; etaPlan: number | null } | { tipo: 'deposito'; cargaMin: number; desde?: number }

/** Una parada como la necesita la ETA en vivo. */
export type ParadaEta = {
  id: number
  vuelta: number
  orden: number
  lat: number | null
  lng: number | null
  estado: string
  atencionMin: number
  ventanas: Ventana[]
  etaLlegada: number | null
  llegadaBoton: number | null
  salidaBoton: number | null
  bultos: number
}

/** Minutos de carga de una vuelta: el mismo modelo que el plan (evaluar.ts). */
export const cargaPlanificada = (cargaMin: number, cargaMinPorBulto: number, bultos: number) => cargaMin + cargaMinPorBulto * bultos

/** Carga planificada de cada vuelta (número de vuelta → minutos) con los bultos de sus paradas. */
export function cargasPorVuelta(cargaMin: number, cargaMinPorBulto: number, paradas: { vuelta: number; bultos: number }[]): Record<number, number> {
  const bultos = new Map<number, number>()
  for (const p of paradas) bultos.set(p.vuelta, (bultos.get(p.vuelta) ?? 0) + (Number(p.bultos) || 0))
  return Object.fromEntries([...bultos].map(([v, b]) => [v, cargaPlanificada(cargaMin, cargaMinPorBulto, b)]))
}

/**
 * Lo que le falta a una jornada, en orden, para la ETA en vivo: las paradas abiertas y el depósito
 * (volver a cargar entre vueltas, la carga que falta si está cargando, y el final si termina ahí).
 *
 * - Una parada sale de lo que falta si el chofer la cerró, o si el GPS lo vio quedarse y irse y era
 *   la que seguía en el orden (o se quedó por lo menos la mitad de lo que lleva atenderla): pasar
 *   por al lado de un cliente que viene después no lo saca de la ETA.
 * - Si la primera que falta es de una vuelta que todavía no cargó, antes va el depósito: el regreso
 *   y la carga planificada de esa vuelta. Si está en el depósito cargando, la carga que le falta
 *   (desde la citación si todavía no es la hora). Antes de la citación, si todavía no pasó por el
 *   depósito, también: ir y cargar desde la citación.
 * - Si el GPS arrancó ya adentro del depósito y después de la citación (prendió la app tarde: no se
 *   sabe a qué hora llegó), la carga se cuenta desde la citación, como en el plan: contarla entera
 *   desde el primer punto inventaría un atraso grave que no existe (y se iría solo al salir).
 * - "Todavía no cargó" se decide con las vueltas anteriores a esa, no con todo lo cerrado: una parada
 *   de una vuelta posterior que se cerró antes de tiempo (un cliente que canceló) no la saltea.
 */
export function pendientesEta(d: {
  paradas: ParadaEta[]
  analisis: Pick<ResultadoAnalisis, 'visitas' | 'vueltas' | 'paradaActualId' | 'paradaActualDesde' | 'citacion'>
  deposito: { lat: number; lng: number } | null
  finModo: FinModo
  cargaMin: number
  cargaMinPorBulto: number
  /** Instante de la citación (ms): la carga de la primera vuelta no se cuenta desde antes. */
  citacion: number
  ahora: number
}): { nodos: NodoEta[]; coords: { lat: number; lng: number }[]; enCliente: { llegada: number } | null } {
  const r = d.analisis
  const enOrden = [...d.paradas].sort((a, b) => a.vuelta - b.vuelta || a.orden - b.orden)
  const cargas = cargasPorVuelta(d.cargaMin, d.cargaMinPorBulto, enOrden)
  const cargaDe = (vuelta: number) => cargas[vuelta] ?? d.cargaMin
  const visita = new Map(r.visitas.map((v) => [v.paradaId, v]))

  const hechas = new Set<number>()
  let faltaAntes = false
  for (const p of enOrden) {
    const v = visita.get(p.id)
    const porGps = v?.salida != null && (!faltaAntes || v.minutos >= Math.max(3, p.atencionMin / 2))
    if (estaCerradaTxt(p.estado) || porGps) hechas.add(p.id)
    else faltaAntes = true
  }
  const abiertas = enOrden.filter((p) => !hechas.has(p.id))
  // Si está en una parada (GPS o botón), va primero.
  const actual = abiertas.find((p) => p.id === r.paradaActualId) ?? abiertas.find((p) => p.estado === 'en_destino') ?? null
  const orden = actual ? [actual, ...abiertas.filter((p) => p.id !== actual.id)] : abiertas
  const enCliente = actual ? { llegada: (r.paradaActualId === actual.id ? r.paradaActualDesde : null) ?? actual.llegadaBoton ?? visita.get(actual.id)?.llegada ?? d.ahora } : null

  const nodos: NodoEta[] = []
  const coords: { lat: number; lng: number }[] = []
  const deposito = (cargaMin: number, desde?: number) => {
    if (!d.deposito) return
    nodos.push(desde != null ? { tipo: 'deposito', cargaMin, desde } : { tipo: 'deposito', cargaMin })
    coords.push(d.deposito)
  }

  // ¿Le falta pasar por el depósito antes de la primera?
  const primera = orden[0]
  if (primera && !actual) {
    // Cuándo terminó las vueltas anteriores: lo que dice el GPS, si no el botón. Una parada sin
    // entregar que no se visitó (canceló el cliente) no dice nada de dónde anda el camión.
    const cierre = (p: ParadaEta) => visita.get(p.id)?.salida ?? (p.estado === 'no_entregada' ? 0 : (p.salidaBoton ?? 0))
    const anteriores = enOrden.filter((p) => p.vuelta < primera.vuelta)
    const terminoAnteriores = Math.max(0, ...anteriores.map(cierre))
    const ultima = r.vueltas.at(-1)
    if (ultima?.llegadaDeposito != null && ultima.salida == null) {
      // Está en el depósito: le falta lo que queda de la carga de esa vuelta, contada desde la
      // citación. Salvo que haya vuelto a mitad de la vuelta: ya había salido a hacerla (después de
      // terminar las anteriores; en la primera, cualquier salida).
      const salioAntes = r.vueltas.at(-2)?.salida ?? null
      const volvioAMitad = salioAntes != null && (!anteriores.length || (terminoAnteriores > 0 && salioAntes >= terminoAnteriores))
      if (!volvioAMitad) {
        // El GPS arrancó acá adentro, tarde: no se sabe cuándo llegó y se supone que carga desde la citación.
        const sinLaLlegada = r.citacion.sinDato === true && r.citacion.llegada != null && r.citacion.llegada === ultima.llegadaDeposito
        const desde = sinLaLlegada ? d.citacion : Math.max(ultima.llegadaDeposito, d.citacion)
        deposito(Math.max(0, cargaDe(primera.vuelta) - Math.max(0, d.ahora - desde) / 60_000), desde)
      }
    } else if (anteriores.length) {
      // Terminó la vuelta anterior y no volvió a cargar después: vuelve al depósito y carga.
      if (!(ultima?.salida != null && ultima.salida >= terminoAnteriores)) deposito(cargaDe(primera.vuelta))
    } else if (!r.vueltas.length && d.ahora < d.citacion) {
      // Prendió la app en camino al depósito, antes de la citación: va y carga desde la citación.
      deposito(cargaDe(primera.vuelta), d.citacion)
    }
  }
  let vuelta = primera?.vuelta ?? null
  for (const p of orden) {
    if (p.lat == null || p.lng == null) continue
    if (vuelta != null && p.vuelta !== vuelta) deposito(cargaDe(p.vuelta))
    vuelta = p.vuelta
    nodos.push({ tipo: 'parada', id: p.id, atencionMin: p.atencionMin, ventanas: p.ventanas, etaPlan: p.etaLlegada })
    coords.push({ lat: p.lat, lng: p.lng })
  }
  if (d.finModo === 'deposito') deposito(0)
  return { nodos, coords, enCliente }
}

export type EtaParada = { id: number; llegada: number; salida: number; atrasoMin: number | null; fueraDeVentana: boolean }

export type EtaVivo = {
  calculado: number
  paradas: EtaParada[]
  /** Fin proyectado (ms) y en minutos del día. */
  fin: number
  finMin: number
  extraMin: number
  extraPagaMin: number
  costoExtra: number
}

/**
 * ETA de lo que falta desde donde está ahora. `segundos[i]` es el manejo en calle libre del nodo
 * i−1 (la posición actual para i = 0) al nodo i; el tráfico se aplica por franja como en el plan.
 * Si ya está en la primera parada (`enCliente`), arranca terminando su atención.
 */
export function calcularEtaVivo(d: {
  ahora: number
  fecha: string
  inicioMin: number
  pagasMin: number
  redondeo: RedondeoExtra
  costoHoraExtra: number
  trafico: FranjaTrafico[]
  nodos: NodoEta[]
  segundos: number[]
  enCliente: { llegada: number } | null
  finModo: FinModo
}): EtaVivo {
  const base = instanteBA(d.fecha, 0).getTime()
  const aMin = (ms: number) => (ms - base) / 60_000
  let t = aMin(d.ahora)
  const paradas: EtaParada[] = []
  d.nodos.forEach((n, i) => {
    const enEsta = i === 0 && d.enCliente != null && n.tipo === 'parada'
    if (!enEsta) {
      const libre = d.segundos[i] ?? 0
      t += manejo({ duracion: [[0, libre], [libre, 0]], distancia: [[0, 0], [0, 0]] }, d.trafico, 0, 1, t)
    }
    if (n.tipo === 'deposito') {
      if (n.desde != null) t = Math.max(t, aMin(n.desde))
      t += n.cargaMin
      return
    }
    const llegada = enEsta ? aMin(d.enCliente!.llegada) : t
    const [inicio, fuera] = enEsta ? [llegada, false] : inicioAtencion(llegada, n.ventanas)
    const salida = Math.max(t, inicio + n.atencionMin)
    paradas.push({
      id: n.id,
      llegada: base + llegada * 60_000,
      salida: base + salida * 60_000,
      atrasoMin: n.etaPlan != null ? Math.round(llegada - n.etaPlan) : null,
      fueraDeVentana: fuera,
    })
    t = salida
  })
  const extraMin = Math.max(0, t - d.inicioMin - d.pagasMin)
  const extraPagaMin = redondearExtra(extraMin, d.redondeo)
  return {
    calculado: d.ahora,
    paradas,
    fin: base + t * 60_000,
    finMin: Math.round(t),
    extraMin: Math.round(extraMin),
    extraPagaMin,
    costoExtra: Math.round((extraPagaMin / 60) * d.costoHoraExtra),
  }
}

// ───────────────────────────── Resumen (lo que viaja a En vivo) ─────────────────────────────

export type ResumenSeguimiento = {
  calculado: number
  estado: EstadoSeguimiento
  estadoDesde: number | null
  paradaActualId: number | null
  ultimaPosicion: PuntoGps | null
  /** De dónde viene `ultimaPosicion`: el rastreador GPS o el teléfono (los resúmenes viejos no lo tienen: teléfono). */
  fuente?: FuenteGps | null
  /** La última vez que se supo algo del camión (posición o latido del teléfono). */
  ultimaSenal: number | null
  /** El último latido del teléfono (su batería y su GPS), aunque la posición venga del rastreador. */
  ultimoLatido: LatidoGps | null
  /** Con rastreador: se quedó en un lugar (el depósito) y el camión siguió con el teléfono. */
  rastreadorSeQuedo?: RastreadorSeQuedo | null
  velocidadKmh: number | null
  metros: number
  velMaxKmh: number
  velPromKmh: number
  citacion: Citacion
  vueltas: VueltaReal[]
  detenido: ResultadoAnalisis['detenido']
  desvio: ResultadoAnalisis['desvio']
  exceso: ResultadoAnalisis['exceso']
  fueraDeSecuencia: number[]
  noPlanificadas: number
  segmentos: SegmentoEstado[]
  eta: EtaVivo | null
}

/** Factor de tráfico sugerido por franja a partir de los tramos observados (mediana; hacen falta 5). */
export function factoresSugeridos(trafico: FranjaTrafico[], tramos: { salidaMin: number; factorObservado: number | null }[]) {
  return trafico.map((f) => {
    const obs = tramos.filter((t) => t.factorObservado != null && t.factorObservado > 0.3 && t.factorObservado < 5 && t.salidaMin >= f.desde && t.salidaMin < f.hasta).map((t) => t.factorObservado!)
    return { desde: f.desde, hasta: f.hasta, factorActual: f.factor, factorSugerido: obs.length >= 5 ? Math.round(mediana(obs) * 100) / 100 : null, observaciones: obs.length, mediana: obs.length ? Math.round(mediana(obs) * 100) / 100 : null }
  })
}
