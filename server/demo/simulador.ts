/**
 * El simulador de la demo: hace de teléfono de los choferes de las jornadas de la demo.
 *
 * Para cada camión arma de antemano el ITINERARIO del día (armarCamion): llega al depósito, carga, sale, maneja por
 * las calles (el dibujo de OSRM de cada tramo) con el tiempo de manejo del plan, atiende en cada parada su tiempo,
 * entrega (o "no pude"), vuelve a cargar si tiene otra vuelta y termina. Con su guion de incidentes creíbles: una
 * demora larga en un cliente (atraso), un desvío, quedarse detenido, un corte de señal (los puntos llegan todos
 * juntos al volver), un "no pude", una entrega sin la foto del remito, llegar tarde a la citación o la batería del
 * celular baja. Cada entrega lleva su foto del remito firmado (una imagen de mentira con sus remitos de verdad, ver
 * remitoFalso.ts), que sale detrás de la entrega como en la app.
 *
 * Después lo MANDA por el mismo camino que la app del chofer: entra con el código de la jornada (POST
 * /api/chofer/ingresar) y manda posiciones, latidos y marcas a la API de la demo con su token, a medida que el reloj de
 * la demo (acelerable) llega a cada hora. Así funcionan igual que con un camión de verdad el seguimiento, la ETA, las
 * geocercas y las alertas de En vivo.
 *
 * Lo de antes de "ahora" (la mañana que ya pasó, al armar el día a media mañana) se pone al día de una vez
 * (ponerAlDia): las posiciones y latidos van directo a la base, con la hora en que habrían llegado (las del corte de
 * señal, al volver la señal), y las marcas por la API, en orden. El itinerario y lo que ya se mandó quedan en la base de
 * la demo: si el servidor se reinicia, sigue donde estaba. Se frena solo al reiniciar o apagar la demo (parar).
 */
import { eq, inArray } from 'drizzle-orm'
import type { Hono } from 'hono'
import { hashToken } from '../auth'
import { idDispositivo } from '../chofer/servicio'
import type { AppEnv, Contexto } from '../contexto'
import { config as tablaConfig, jornadas, latidos, posiciones, rastreadores } from '../db/schema'
import { metrosEntre } from '../geo/motores'
import type { LatLng, MotorRuteo } from '../geo/tipos'
import { seguimiento } from '../vivo/seguimiento'
import type { MotivoNoEntrega } from '../../shared/chofer'
import type { JornadaPlan, Ventana } from '../../shared/optimizador/tipos'
import { instanteBA } from '../../shared/tiempo'
import type { Azar } from './azar'
import { RECEPTORES } from './catalogo'
import type { RelojDemo } from './reloj'
import { mensajeTraccar, urlOsmand } from './rastreadores'
import { dispositivoRastreador } from '../../shared/rastreo'
import { remitoFalso, type DatosRemitoFalso } from './remitoFalso'

const MIN = 60_000
/** Cada cuánto anota el GPS manejando y quieto (ms de la demo). */
const PASO_MANEJANDO = 12_000
const PASO_QUIETO = 40_000
/** Cada cuánto manda el latido el teléfono. */
const PASO_LATIDO = 60_000
/** El teléfono de la demo, para la lista de teléfonos de la jornada. */
export const AGENTE_SIMULADOR = 'Simulador de la demo (TMS Sebigus)'
export const CLAVE_SIMULACION = 'demo.simulacion'
export const CLAVE_AVANCE = 'demo.simulacion.avance'

/** [hora, lat, lng, velocidad m/s, rumbo °, precisión m, batería %] */
export type PuntoSim = [number, number, number, number, number, number, number]
/** Una marca del teléfono. `foto`: es una foto del remito (va como multipart, con la imagen hecha al mandarla). */
export type OpSim = { ts: number; ruta: string; cuerpo: Record<string, unknown>; foto?: DatosRemitoFalso }
export type TipoIncidente = 'demora' | 'no_pude' | 'detenido' | 'desvio' | 'corte' | 'tarde' | 'bateria' | 'rastreador' | 'sin_foto'
export type IncidenteSim = { tipo: TipoIncidente; ts: number; texto: string }

export type CamionSim = {
  jornadaId: number
  codigo: string
  chofer: string
  vehiculo: string
  puntos: PuntoSim[]
  ops: OpSim[]
  /** [hora, batería] */
  latidos: [number, number][]
  /** Cortes de señal: [desde, hasta]. Lo que el teléfono anota en el medio llega todo junto al final. */
  cortes: [number, number][]
  incidentes: IncidenteSim[]
  inicio: number
  fin: number
  /** El rastreador GPS que lleva (la demo muestra las dos fuentes): lo que manda, desde que se lo dan al cargar. */
  rastreador?: RastreadorSim
}

/** Un rastreador de la demo en un camión: por dónde manda (Traccar u OsmAnd) y sus puntos. */
export type RastreadorSim = { id: number; nombre: string; identificador: string; via: 'traccar' | 'osmand'; protocolo: string | null; desde: number; puntos: PuntoSim[] }

/** Lo que ya se mandó de cada camión (índices en sus listas) y su token. */
export type AvanceCamion = { token: string | null; punto: number; op: number; latido: number; terminado: boolean; intentos: number; rastreadorPunto?: number }

// ───────────────────────────── Geometría ─────────────────────────────

type Linea = { pts: LatLng[]; acum: number[]; largo: number }

function linea(geom: [number, number][] | LatLng[]): Linea {
  const pts: LatLng[] = (geom as unknown[]).map((g) => (Array.isArray(g) ? { lng: g[0] as number, lat: g[1] as number } : (g as LatLng)))
  const limpios = pts.filter((p, i) => i === 0 || p.lat !== pts[i - 1].lat || p.lng !== pts[i - 1].lng)
  const acum = [0]
  for (let i = 1; i < limpios.length; i++) acum.push(acum[i - 1] + metrosEntre(limpios[i - 1], limpios[i]))
  return { pts: limpios, acum, largo: acum[acum.length - 1] ?? 0 }
}

function rumbo(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180
  const y = Math.sin((b.lng - a.lng) * rad) * Math.cos(b.lat * rad)
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lng - a.lng) * rad)
  return ((Math.atan2(y, x) / rad) + 360) % 360
}

/** El punto a `d` metros del comienzo de la línea y hacia dónde va. */
function enLinea(l: Linea, d: number): { p: LatLng; rumbo: number } {
  if (l.pts.length === 1 || l.largo <= 0) return { p: l.pts[0], rumbo: 0 }
  const x = Math.max(0, Math.min(l.largo, d))
  let lo = 0
  let hi = l.acum.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (l.acum[mid] <= x) lo = mid
    else hi = mid
  }
  const a = l.pts[lo]
  const b = l.pts[hi]
  const tramo = l.acum[hi] - l.acum[lo] || 1
  const f = (x - l.acum[lo]) / tramo
  return { p: { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f }, rumbo: rumbo(a, b) }
}

/** Parte la línea a `d` metros del comienzo: lo de antes y lo de después (el punto de corte va en las dos). */
function partir(l: Linea, d: number): [Linea, Linea] {
  const x = Math.max(0, Math.min(l.largo, d))
  const { p } = enLinea(l, x)
  const i = l.acum.findIndex((a) => a > x)
  const antes = i === -1 ? l.pts : l.pts.slice(0, Math.max(1, i))
  const despues = i === -1 ? [] : l.pts.slice(Math.max(1, i))
  return [linea([...antes, p]), linea([p, ...despues])]
}

/** Corre un punto unos metros en una dirección. */
function correr(p: LatLng, metros: number, anguloRad: number): LatLng {
  return { lat: p.lat + (metros * Math.cos(anguloRad)) / 111_320, lng: p.lng + (metros * Math.sin(anguloRad)) / (111_320 * Math.cos((p.lat * Math.PI) / 180)) }
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6
const r1 = (x: number) => Math.round(x * 10) / 10

// ───────────────────────────── El itinerario ─────────────────────────────

export type ParadaEntrada = {
  id: number
  destinoId: number
  nombre: string
  vuelta: number
  orden: number
  lat: number
  lng: number
  bultos: number
  ventanas: Ventana[]
  remitos: number[]
  esExpreso: boolean
  /** Para la foto del remito: los nombres y bultos de sus remitos, el cliente y la dirección. */
  remitosDetalle?: { id: number; nombre: string; bultos: number }[]
  cliente?: string
  direccion?: string
}

export type EntradaCamion = {
  jornadaId: number
  codigo: string
  vehiculo: string
  fecha: string
  inicioMin: number
  cargaMin: number
  cargaMinPorBulto: number
  finModo: 'ultima_entrega' | 'deposito'
  plan: JornadaPlan | null
  deposito: LatLng
  paradas: ParadaEntrada[]
}

/** Lo que le va a pasar a un camión en el día (cada cosa, la primera vez que se puede desde `desde`). */
export type GuionIncidentes = {
  demora?: { desde: number; extraMin: number }
  noPude?: { desde: number }
  detenido?: { desde: number; minutos: number }
  desvio?: { desde: number; metros: number }
  corte?: { desde: number; minutos: number }
  tarde?: boolean
  /** El teléfono viejo: la batería cruza el 20 % a esa hora. */
  bateriaBaja?: { cruza: number }
  /** Un peaje cargado desde la app (va a Costos). */
  peaje?: boolean
  /** Una entrega sin la foto del remito ("No me firmaron el remito"): logística recibe el aviso. */
  sinFoto?: { desde: number }
}

const NO_PUDE: { motivo: MotivoNoEntrega; nota: string }[] = [
  { motivo: 'cerrado', nota: 'Persiana baja: cerrado por inventario. Avisaron que reciben mañana.' },
  { motivo: 'rechazo', nota: 'El encargado dice que el pedido no es de ellos: no lo recibe.' },
  { motivo: 'direccion', nota: 'En esa altura no hay ningún local: el número parece estar mal.' },
]

class Constructor {
  puntos: PuntoSim[] = []
  ops: OpSim[] = []
  incidentes: IncidenteSim[] = []
  cortes: [number, number][] = []
  private n = 0
  private ultimoRumbo = 0
  bateria: (ts: number) => number = () => 90

  constructor(
    private readonly azar: Azar,
    private readonly jornadaId: number,
  ) {}

  private punto(ts: number, p: LatLng, vel: number, rumbo: number) {
    const ang = this.azar() * 2 * Math.PI
    const q = correr(p, this.azar() * 3.5, ang)
    this.puntos.push([Math.round(ts), r6(q.lat), r6(q.lng), r1(Math.max(0, vel)), Math.round(rumbo), this.azar.entre(4, 13), Math.round(this.bateria(ts))])
    this.ultimoRumbo = rumbo
  }

  /** Maneja por la línea desde t0 durante `dur` (ms), con velocidad que va y viene (semáforos, tránsito). */
  manejar(l: Linea, t0: number, dur: number) {
    if (dur <= 0) return
    const media = l.largo / (dur / 1000)
    const k = this.azar.entre(2, 6)
    const fase = this.azar() * 2 * Math.PI
    // Que el pico no pase los ~85 km/h (no queremos una alerta de exceso de velocidad por el azar).
    const A = Math.max(0, Math.min(this.azar.real(0.3, 0.6), media > 0 ? 23.5 / media - 1 : 0.5))
    const f = (x: number) => x - (A * (Math.sin(2 * Math.PI * k * x + fase) - Math.sin(fase))) / (2 * Math.PI * k)
    const fin = f(1)
    for (let ts = t0 + PASO_MANEJANDO; ts < t0 + dur; ts += PASO_MANEJANDO) {
      const x = (ts - t0) / dur
      const d = (f(x) / fin) * l.largo
      const { p, rumbo } = enLinea(l, d)
      const vel = (media * (1 - A * Math.cos(2 * Math.PI * k * x + fase))) / fin
      this.punto(ts, p, vel * this.azar.real(0.92, 1.08), rumbo)
    }
    const { p, rumbo } = enLinea(l, l.largo)
    this.punto(t0 + dur, p, media * 0.3, rumbo)
  }

  /** Quieto (en el depósito, en un cliente, detenido) entre t0 y t1. */
  quieto(p: LatLng, t0: number, t1: number) {
    for (let ts = t0 + PASO_QUIETO; ts < t1; ts += PASO_QUIETO) this.punto(ts, p, this.azar.real(0, 0.4), this.ultimoRumbo)
  }

  op(ts: number, ruta: string, cuerpo: Record<string, unknown> = {}, foto?: DatosRemitoFalso): string {
    const id = `demo-${this.jornadaId}-${String(++this.n).padStart(3, '0')}`
    this.ops.push({ ts: Math.round(ts), ruta, cuerpo: { id, ts: Math.round(ts), ...cuerpo }, ...(foto ? { foto } : {}) })
    return id
  }

  incidente(tipo: TipoIncidente, ts: number, texto: string) {
    this.incidentes.push({ tipo, ts: Math.round(ts), texto })
  }
}

/** Remitos por foto: los de una parada con muchos remitos se fotografían en partes (como hace el operario). */
const REMITOS_POR_FOTO = 6

/** Los remitos de cada foto de una entrega. */
export function remitosPorFoto<T>(remitos: T[]): T[][] {
  const partes: T[][] = []
  for (let i = 0; i < remitos.length; i += REMITOS_POR_FOTO) partes.push(remitos.slice(i, i + REMITOS_POR_FOTO))
  return partes.length ? partes : [[]]
}

/** Manejo estimado (min) si el plan no lo dice: línea recta × 1,4 a 22 km/h. */
const manejoEstimado = (a: LatLng, b: LatLng) => Math.max(4, (metrosEntre(a, b) * 1.4) / (22_000 / 60))

/**
 * Arma el día de un camión. Las horas salen del plan (manejo y atención de cada parada, carga de cada vuelta) con un
 * poco de azar, y de lo que pasa (llega tarde, una demora se arrastra al resto del día).
 */
export async function armarCamion(e: EntradaCamion, guion: GuionIncidentes, motor: MotorRuteo, azar: Azar, chofer: string): Promise<CamionSim> {
  const b = new Constructor(azar, e.jornadaId)
  const citacion = instanteBA(e.fecha, e.inicioMin).getTime()
  const g = { ...guion }

  // ── Llega al depósito (algunos minutos antes; el del guion, tarde) y ahí prende la app: el GPS arranca en el
  // depósito (lo de antes no es de la jornada, y el seguimiento lo tomaría por un desvío).
  let t = citacion + (g.tarde ? azar.entre(13, 19) : -azar.entre(4, 14)) * MIN
  const inicio = t - azar.real(0.5, 1.5) * MIN
  // La batería: arranca casi llena y baja con el GPS prendido; la del teléfono viejo del guion cruza el 20 % a la hora
  // que dice el guion.
  const gasto = g.bateriaBaja ? 0.16 : azar.real(0.09, 0.13)
  const bat0 = g.bateriaBaja ? Math.min(96, 20 + (gasto * Math.max(0, g.bateriaBaja.cruza - inicio)) / MIN) : azar.entre(88, 100)
  b.bateria = (ts) => Math.max(4, bat0 - (gasto * (ts - inicio)) / MIN)
  b.quieto(e.deposito, inicio - PASO_QUIETO, t)

  /**
   * Maneja de `a` a `hasta` desde la hora t, con lo que el guion le haga pasar en el camino (un rodeo, un rato
   * detenido, un corte de señal: cada cosa una vez, la primera vez que se puede desde su hora). Devuelve a qué hora
   * llega, a qué punto de la calle (la puerta) y cuánto manejó.
   */
  const recorrer = async (a: LatLng, hasta: LatLng, manejoPlan: number): Promise<{ llega: number; puerta: LatLng; largo: number; dur: number }> => {
    let tramo = linea(await motor.geometria([a, hasta]))
    let manejo = manejoPlan
    type Seg = { l: Linea; dur: number } | { p: LatLng; dur: number }
    let segs: Seg[] = [{ l: tramo, dur: manejo }]
    // Desvío: desde donde va a esa hora, el resto del tramo da un rodeo (~1 km de la ruta) y tarda lo que tarda.
    if (g.desvio && t + manejo > g.desvio.desde + 4 * MIN && tramo.largo > 1500) {
      const frac = Math.min(0.5, Math.max(0, g.desvio.desde - t) / manejo)
      const [antes, resto] = partir(tramo, tramo.largo * frac)
      if (resto.largo > 1200) {
        const medio = enLinea(resto, resto.largo / 2)
        const w = correr(medio.p, g.desvio.metros, ((medio.rumbo + (azar.chance(0.5) ? 90 : -90)) * Math.PI) / 180)
        const rodeo = linea(await motor.geometria([resto.pts[0], w, hasta]))
        if (rodeo.largo > resto.largo * 1.15) {
          const d1 = manejo * frac
          const d2 = manejo * (1 - frac) * (rodeo.largo / resto.largo)
          segs = [...(antes.largo > 1 ? [{ l: antes, dur: d1 }] : []), { l: rodeo, dur: d2 }]
          b.incidente('desvio', t + d1 + d2 * 0.3, `${e.vehiculo} se desvía de la ruta planificada`)
          manejo = d1 + d2
          tramo = rodeo
          g.desvio = undefined
        }
      }
    }
    // Detenido: en el camino, lejos de las paradas, un rato quieto (parada no planificada; a los 15 min, alerta).
    if (g.detenido && t + manejo > g.detenido.desde + 2 * MIN) {
      const momento = Math.max(g.detenido.desde, t + manejo * 0.3)
      let tt = t
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i]
        if (!('l' in s) || momento > tt + s.dur) {
          tt += s.dur
          continue
        }
        if (s.l.largo < 1500) break
        const d = Math.max(600, Math.min(s.l.largo - 600, s.l.largo * ((momento - tt) / s.dur)))
        const [x, y] = partir(s.l, d)
        const dx = s.dur * (x.largo / s.l.largo)
        const quieto = { p: x.pts[x.pts.length - 1], dur: g.detenido.minutos * MIN }
        segs.splice(i, 1, { l: x, dur: dx }, quieto, { l: y, dur: s.dur - dx })
        b.incidente('detenido', tt + dx, `${e.vehiculo} se queda detenido ${g.detenido.minutos} min fuera de una parada`)
        manejo += quieto.dur
        g.detenido = undefined
        break
      }
    }
    // Corte de señal (manejando): lo que anota el teléfono en el medio llega todo junto al volver la señal.
    if (g.corte && t + manejo > g.corte.desde) {
      const c0 = Math.max(g.corte.desde, t + manejo * 0.15)
      b.cortes.push([Math.round(c0), Math.round(c0 + g.corte.minutos * MIN)])
      b.incidente('corte', c0, `${e.vehiculo} se queda sin señal ${g.corte.minutos} min`)
      g.corte = undefined
    }
    let tt = t
    for (const s of segs) {
      if ('l' in s) b.manejar(s.l, tt, s.dur)
      else b.quieto(s.p, tt, tt + s.dur)
      tt += s.dur
    }
    return { llega: tt, puerta: tramo.pts[tramo.pts.length - 1] ?? hasta, largo: tramo.largo, dur: manejo }
  }
  if (g.tarde) b.incidente('tarde', t, `${chofer} llega ${Math.round((t - citacion) / MIN)} min tarde a la citación`)
  b.op(t + azar.real(0.6, 2.5) * MIN, '/api/chofer/iniciar', { lat: r6(e.deposito.lat), lng: r6(e.deposito.lng) })

  const vueltas = [...new Set(e.paradas.map((p) => p.vuelta))].sort((x, y) => x - y)
  let pos: LatLng = e.deposito
  let regresoPlan: number | null = null
  for (const [iv, numero] of vueltas.entries()) {
    const ps = e.paradas.filter((p) => p.vuelta === numero).sort((x, y) => x.orden - y.orden)
    const vp = e.plan?.vueltas.find((v) => v.numero === numero) ?? e.plan?.vueltas[iv]
    // ── Carga en el depósito.
    const bultos = ps.reduce((s, p) => s + p.bultos, 0)
    const cargaPlan = vp ? vp.salida - (iv === 0 ? e.inicioMin : (regresoPlan ?? vp.salida - e.cargaMin)) : e.cargaMin + e.cargaMinPorBulto * bultos
    const arranca = iv === 0 ? Math.max(t, citacion) : t
    const salida = arranca + Math.max(10, cargaPlan * azar.real(0.93, 1.1)) * MIN
    b.quieto(e.deposito, t, salida)
    t = salida

    for (const p of ps) {
      // En el plan guardado, cada parada va con el id de la tabla paradas (en el del optimizador, el del destino).
      const pp = vp?.paradas.find((x) => Number(x.id) === p.id) ?? vp?.paradas.find((x) => Number(x.id) === p.destinoId && x.orden === p.orden)
      const destino = { lat: p.lat, lng: p.lng }
      const manejo = (pp?.manejoMin ?? manejoEstimado(pos, destino)) * azar.real(0.94, 1.1) * MIN
      const r = await recorrer(pos, destino, manejo)
      t = r.llega
      const enLaPuerta = r.puerta
      const llegaA = t

      // En el cliente: espera si llegó antes de que reciba, atiende, y marca.
      const minuto = (t - instanteBA(e.fecha, 0).getTime()) / MIN
      const ventana = p.ventanas.find((w) => minuto < w.hasta)
      const espera = ventana && minuto < ventana.desde ? (ventana.desde - minuto) * MIN : 0
      let atencion = (pp ? Math.max(4, pp.salida - pp.inicio) : (p.esExpreso ? 25 : 10) + p.bultos * 0.25) * azar.real(0.85, 1.18) * MIN
      let noPude = false
      if (g.noPude && t >= g.noPude.desde && !p.esExpreso) {
        noPude = true
        atencion = azar.real(4, 7) * MIN
        g.noPude = undefined
      } else if (g.demora && t >= g.demora.desde) {
        atencion += g.demora.extraMin * MIN
        b.incidente('demora', t + atencion * 0.5, `Demora larga en ${p.nombre} (+${g.demora.extraMin} min)`)
        g.demora = undefined
      }
      const sale = t + espera + atencion
      b.quieto(enLaPuerta, t, sale)
      const coords = { lat: r6(enLaPuerta.lat), lng: r6(enLaPuerta.lng), precision: azar.entre(5, 15) }
      // Algunos choferes se olvidan de tocar "Llegué" (el GPS igual lo ve).
      if (azar.chance(0.82)) b.op(llegaA + azar.real(0.4, 1.6) * MIN, `/api/chofer/paradas/${p.id}/llegue`, coords)
      if (noPude) {
        const x = azar.elegir(NO_PUDE)
        b.op(sale - azar.real(0.3, 0.9) * MIN, `/api/chofer/paradas/${p.id}/no-entregada`, { ...coords, motivo: x.motivo, nota: x.nota })
        b.incidente('no_pude', sale, `No va a poder entregar en ${p.nombre}`)
      } else {
        const parcial = p.remitos.length > 1 && azar.chance(0.08)
        const entrega = sale - azar.real(0.2, 0.8) * MIN
        const receptor = azar.elegir(RECEPTORES)
        // La foto del remito firmado: una por cada tanda de remitos (los que no se entregaron no se firman). La del guion
        // no la pudo sacar: no le firmaron el remito.
        const sinFoto = !!g.sinFoto && t >= g.sinFoto.desde
        if (sinFoto) g.sinFoto = undefined
        const noEntregado = parcial ? p.remitos[p.remitos.length - 1] : null
        const firmados = (p.remitosDetalle ?? p.remitos.map((id) => ({ id, nombre: `R-${String(id).padStart(8, '0')}`, bultos: p.bultos / Math.max(1, p.remitos.length) }))).filter((r) => r.id !== noEntregado)
        const partes = sinFoto ? [] : remitosPorFoto(firmados)
        const opId = b.op(entrega, `/api/chofer/paradas/${p.id}/entregada`, {
          ...coords,
          receptor,
          fotos: partes.length,
          ...(sinFoto ? { sinFoto: { motivo: 'sin_firma' } } : {}),
          ...(parcial ? { remitosNoEntregados: [noEntregado], nota: 'Faltó un remito: vuelve a depósito.' } : {}),
        })
        partes.forEach((rs, i) =>
          b.op(
            entrega + (i + 1) * 4_000,
            `/api/chofer/paradas/${p.id}/fotos`,
            { opId, orden: i, total: partes.length, paradaId: p.id, de: 'entregada' },
            {
              remitos: rs.map((r) => ({ nombre: r.nombre, bultos: Math.round(r.bultos * 10) / 10 })),
              cliente: p.cliente ?? p.nombre,
              direccion: p.direccion ?? '',
              fecha: e.fecha,
              receptor,
              parte: { n: i + 1, de: partes.length },
              semilla: e.jornadaId * 1000 + p.id * 10 + i,
            },
          ),
        )
        if (sinFoto) b.incidente('sin_foto', entrega, `Entrega en ${p.nombre} sin foto del remito (no se lo firmaron)`)
      }
      // Un peaje en el día (lo carga el chofer desde la app y va a Costos).
      if (g.peaje && r.largo > 6000) {
        b.op(llegaA - r.dur * 0.4, '/api/chofer/gastos', { gasto: 'peaje', importe: azar.elegir([1850, 2300, 2650, 3100]), nota: 'Peaje de la autopista' })
        g.peaje = undefined
      }
      t = sale
      pos = enLaPuerta
    }
    regresoPlan = vp?.regreso ?? null
    const ultima = iv === vueltas.length - 1
    if (!ultima || e.finModo === 'deposito') {
      const ultimaPP = vp?.paradas[vp.paradas.length - 1]
      const minRegreso = vp?.regreso != null && ultimaPP ? vp.regreso - ultimaPP.salida : manejoEstimado(pos, e.deposito)
      const r = await recorrer(pos, e.deposito, Math.max(5, minRegreso) * azar.real(0.94, 1.1) * MIN)
      t = r.llega
      pos = e.deposito
    }
  }

  // ── Terminó: toca "Terminé" (en la última entrega, o al volver al depósito).
  const fin = t + azar.real(0.8, 2.5) * MIN
  b.quieto(pos, t, fin)
  b.op(fin, '/api/chofer/terminar', { lat: r6(pos.lat), lng: r6(pos.lng) })
  if (g.bateriaBaja) {
    const cruza = inicio + ((bat0 - 20) / gasto) * MIN
    if (cruza < fin) b.incidente('bateria', cruza, `Al celular de ${chofer} le queda poca batería`)
  }

  const latidosSim: [number, number][] = []
  for (let ts = inicio + PASO_LATIDO * azar.real(0.3, 1); ts < fin; ts += PASO_LATIDO) latidosSim.push([Math.round(ts), Math.round(b.bateria(ts))])
  const puntos = b.puntos.sort((x, y) => x[0] - y[0]).filter((p, i, xs) => i === 0 || p[0] !== xs[i - 1][0])
  return {
    jornadaId: e.jornadaId,
    codigo: e.codigo,
    chofer,
    vehiculo: e.vehiculo,
    puntos,
    ops: b.ops.sort((x, y) => x.ts - y.ts),
    latidos: latidosSim,
    cortes: b.cortes,
    incidentes: b.incidentes.sort((x, y) => x.ts - y.ts),
    inicio: Math.round(inicio),
    fin: Math.round(fin),
  }
}

// ───────────────────────────── El que lo manda ─────────────────────────────

const enCorte = (c: CamionSim, ts: number) => c.cortes.find(([d, h]) => ts >= d && ts < h) ?? null

/** Hasta dónde se puede mandar a la hora T: si hay un corte de señal en curso, lo de antes del corte. */
function limite(c: CamionSim, T: number): number {
  const corte = enCorte(c, T)
  return corte ? corte[0] - 1 : T
}

type Respuesta = { status: number; json: Record<string, unknown> | null }

export type ResumenSimulador = {
  camiones: { jornadaId: number; vehiculo: string; chofer: string; estado: 'esperando' | 'en_viaje' | 'termino'; entregas: number; paradas: number }[]
  /** Lo que se viene (para quien presenta): los próximos incidentes del guion. */
  proximos: { jornadaId: number; tipo: TipoIncidente; texto: string; en: number }[]
}

export class Simulador {
  camiones: CamionSim[] = []
  avance = new Map<number, AvanceCamion>()
  private timer: ReturnType<typeof setInterval> | null = null
  private corriendo = false
  private avanceGuardado = 0
  private cambioAvance = false
  private ultimoEmpujon = new Map<number, number>()
  private detenido = false
  private pasoEnCurso: Promise<void> | null = null
  /** Cada cuánto (ms reales) avanza. */
  pasoMs = 1000

  constructor(private readonly base: { ctx: Contexto; app: Hono<AppEnv>; reloj: RelojDemo }) {}

  private get log() {
    return this.base.ctx.log
  }

  /** Lo que había quedado andando en la base de la demo (después de un reinicio del servidor). */
  async cargar(): Promise<void> {
    const db = this.base.ctx.database.db
    const filas = await db.select().from(tablaConfig).where(inArray(tablaConfig.clave, [CLAVE_SIMULACION, CLAVE_AVANCE]))
    const sim = filas.find((f) => f.clave === CLAVE_SIMULACION)?.valor as { version?: number; camiones?: CamionSim[] } | undefined
    const av = (filas.find((f) => f.clave === CLAVE_AVANCE)?.valor ?? {}) as Record<string, AvanceCamion>
    if (sim?.version !== 1 || !sim.camiones) return
    this.camiones = sim.camiones
    const T = this.base.reloj.ahoraMs()
    for (const c of this.camiones) {
      const a = av[String(c.jornadaId)]
      // Sin avance guardado: lo de antes de la hora de la demo ya se había mandado.
      this.avance.set(
        c.jornadaId,
        a ?? { token: null, punto: c.puntos.findIndex((p) => p[0] > T) === -1 ? c.puntos.length : c.puntos.findIndex((p) => p[0] > T), op: c.ops.filter((o) => o.ts <= T).length, latido: c.latidos.filter((l) => l[0] <= T).length, terminado: T >= c.fin, intentos: 0 },
      )
      // Lo del rastreador anterior a la hora de la demo ya se había mandado.
      const avance = this.avance.get(c.jornadaId)!
      if (c.rastreador && avance.rastreadorPunto == null) avance.rastreadorPunto = c.rastreador.puntos.filter((p) => p[0] <= T).length
    }
  }

  /** Suma camiones al simulador (y los guarda en la base de la demo). */
  async agregar(nuevos: CamionSim[]): Promise<void> {
    for (const c of nuevos) {
      this.camiones = this.camiones.filter((x) => x.jornadaId !== c.jornadaId)
      this.camiones.push(c)
      this.avance.set(c.jornadaId, { token: null, punto: 0, op: 0, latido: 0, terminado: false, intentos: 0, rastreadorPunto: 0 })
    }
    const db = this.base.ctx.database.db
    const valor = { version: 1, camiones: this.camiones }
    await db.insert(tablaConfig).values({ clave: CLAVE_SIMULACION, valor }).onConflictDoUpdate({ target: tablaConfig.clave, set: { valor, actualizado: new Date() } })
    await this.guardarAvance()
  }

  async guardarAvance(): Promise<void> {
    if (!this.camiones.length) return
    const db = this.base.ctx.database.db
    const valor = Object.fromEntries([...this.avance].map(([id, a]) => [String(id), a]))
    await db.insert(tablaConfig).values({ clave: CLAVE_AVANCE, valor }).onConflictDoUpdate({ target: tablaConfig.clave, set: { valor, actualizado: new Date() } })
    this.avanceGuardado = Date.now()
    this.cambioAvance = false
  }

  arrancar(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), this.pasoMs)
    this.timer.unref?.()
  }

  /** Deja de mandar (al reiniciar o apagar la demo). El paso que estaba corriendo corta en el próximo camión. */
  parar(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.detenido = true
  }

  /** Espera el paso que esté corriendo (antes de cerrar la base). */
  esperar(): Promise<void> {
    return this.pasoEnCurso ?? Promise.resolve()
  }

  get andando(): boolean {
    return this.timer != null
  }

  /** Manda una marca como el teléfono; una foto del remito va como multipart, con la imagen hecha en el momento. */
  private async pedir(ruta: string, token: string | null, cuerpo: unknown, foto?: DatosRemitoFalso): Promise<Respuesta> {
    let body: string | FormData = JSON.stringify(cuerpo)
    if (foto) {
      body = new FormData()
      body.set('datos', JSON.stringify(cuerpo))
      body.set('foto', new Blob([new Uint8Array(remitoFalso(foto))], { type: 'image/png' }), 'remito.png')
    }
    const r = await this.base.app.request(ruta, {
      method: 'POST',
      headers: { ...(foto ? {} : { 'content-type': 'application/json' }), 'user-agent': AGENTE_SIMULADOR, ...(token ? { authorization: `Chofer ${token}` } : {}) },
      body,
    })
    let json: Record<string, unknown> | null = null
    try {
      json = (await r.json()) as Record<string, unknown>
    } catch {
      json = null
    }
    return { status: r.status, json }
  }

  /** Entra con el código de la jornada, como el chofer, y se queda con el token del teléfono. */
  private async ingresar(c: CamionSim, a: AvanceCamion): Promise<boolean> {
    if (a.token) return true
    if (a.intentos >= 5) {
      a.terminado = true
      this.log.warn(`Simulador: ${c.vehiculo} no pudo entrar con el código ${c.codigo}; lo dejo.`)
      return false
    }
    a.intentos++
    const r = await this.pedir('/api/chofer/ingresar', null, { codigo: c.codigo, nombre: c.chofer })
    if (r.status !== 200 || typeof r.json?.token !== 'string') return false
    a.token = r.json.token
    this.cambioAvance = true
    return true
  }

  /** Una respuesta que dice que la jornada ya no sigue: el teléfono deja de mandar. */
  private cortado(c: CamionSim, a: AvanceCamion, r: Respuesta): boolean {
    if (r.status === 410) {
      a.terminado = true
      return true
    }
    if (r.status === 401) {
      // El código cambió o la jornada volvió a borrador: vuelve a entrar en la próxima.
      a.token = null
      return true
    }
    return false
  }

  /**
   * Pone al día un camión hasta la hora T de una vez (lo de la mañana que ya pasó): posiciones y latidos directo a la
   * base con la hora en que habrían llegado; las marcas por la API, en orden.
   */
  private async ponerAlDiaCamion(c: CamionSim, T: number): Promise<void> {
    const a = this.avance.get(c.jornadaId)!
    if (a.terminado || T < c.inicio) return
    if (!(await this.ingresar(c, a))) return
    const db = this.base.ctx.database.db
    const dispositivo = idDispositivo(hashToken(a.token!))
    const tope = limite(c, T)
    const llega = (ts: number) => {
      const corte = c.cortes.find(([d, h]) => ts >= d && ts < h)
      return corte ? corte[1] + 2_000 : ts + 1_500
    }
    const nuevos = []
    while (a.punto < c.puntos.length && c.puntos[a.punto][0] <= tope) nuevos.push(c.puntos[a.punto++])
    for (let i = 0; i < nuevos.length; i += 500) {
      const lote = nuevos.slice(i, i + 500)
      await db
        .insert(posiciones)
        .values(lote.map(([ts, lat, lng, vel, rumbo, precision, bateria]) => ({ jornadaId: c.jornadaId, ts: new Date(ts), lat, lng, velocidad: vel, rumbo, precision, bateria, dispositivo, recibido: new Date(llega(ts)) })))
        .onConflictDoNothing()
    }
    const ls = []
    while (a.latido < c.latidos.length && c.latidos[a.latido][0] <= T) ls.push(c.latidos[a.latido++])
    const sinCorte = ls.filter(([ts]) => !enCorte(c, ts))
    for (let i = 0; i < sinCorte.length; i += 500) {
      await db.insert(latidos).values(
        sinCorte.slice(i, i + 500).map(([ts, bateria]) => ({ jornadaId: c.jornadaId, ts: new Date(ts), bateria, cargando: false, red: '4g', gps: true, primerPlano: true, app: 'android', version: 'demo', dispositivo, recibido: new Date(ts + 1_000) })),
      )
    }
    while (a.op < c.ops.length && c.ops[a.op].ts <= tope) {
      const o = c.ops[a.op]
      const r = await this.pedir(o.ruta, a.token, o.cuerpo, o.foto)
      if (this.cortado(c, a, r)) return
      if (r.status >= 500) return
      a.op++
    }
    this.cambioAvance = true
    if (a.punto >= c.puntos.length && a.op >= c.ops.length) a.terminado = true
  }

  /**
   * Lo del rastreador de un camión hasta la hora T de una vez (la mañana que ya pasó): las posiciones directo a la base
   * (como si las hubiera reenviado Traccar a su hora) y lo último que mandó, en el rastreador.
   */
  private async ponerAlDiaRastreador(c: CamionSim, T: number): Promise<void> {
    const r = c.rastreador
    const a = this.avance.get(c.jornadaId)
    if (!r || !a) return
    const db = this.base.ctx.database.db
    const desde = a.rastreadorPunto ?? 0
    const nuevos = r.puntos.slice(desde).filter((p) => p[0] <= T)
    if (!nuevos.length) return
    const dispositivo = dispositivoRastreador(r.id)
    for (let i = 0; i < nuevos.length; i += 500) {
      await db
        .insert(posiciones)
        .values(nuevos.slice(i, i + 500).map(([ts, lat, lng, vel, rumbo, precision, bateria]) => ({ jornadaId: c.jornadaId, ts: new Date(ts), lat, lng, velocidad: vel, rumbo, precision, bateria, dispositivo, recibido: new Date(ts + 2_000) })))
        .onConflictDoNothing()
    }
    const [ts, lat, lng, vel, rumbo, precision, bateria] = nuevos[nuevos.length - 1]
    await db
      .update(rastreadores)
      .set({ ultimaTs: new Date(ts), ultimaLat: lat, ultimaLng: lng, ultimaVelocidad: vel, ultimoRumbo: rumbo, ultimaPrecision: precision, bateria, cargando: false, ultimaSenal: new Date(ts + 2_000), ultimoProtocolo: r.protocolo ? `${r.via} · ${r.protocolo}` : r.via })
      .where(eq(rastreadores.id, r.id))
    a.rastreadorPunto = desde + nuevos.length
    this.cambioAvance = true
  }

  /**
   * Manda lo del rastreador hasta la hora T, como lo haría de verdad: cada posición por Traccar (JSON a
   * /api/rastreo/traccar) u OsmAnd (a /api/rastreo/osmand), con la clave de la base de la demo. No depende del teléfono
   * (con el teléfono sin señal, el rastreador sigue).
   */
  private async emitirRastreador(c: CamionSim, T: number): Promise<void> {
    const r = c.rastreador
    const a = this.avance.get(c.jornadaId)
    const clave = this.base.ctx.config.rastreo.clave
    if (!r || !a || !clave) return
    let i = a.rastreadorPunto ?? 0
    // Un tope por paso (si el reloj saltó, se pone al día en varios).
    for (let n = 0; n < 60 && i < r.puntos.length && r.puntos[i][0] <= T; n++, i++) {
      if (this.detenido) break
      const p = r.puntos[i]
      const res =
        r.via === 'traccar'
          ? await this.base.app.request('/api/rastreo/traccar', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${clave}` }, body: JSON.stringify(mensajeTraccar(r, p, c.jornadaId * 100_000 + i)) })
          : await this.base.app.request(urlOsmand(r, p, clave))
      if (res.status >= 500) break
      a.rastreadorPunto = i + 1
      this.cambioAvance = true
    }
  }

  /** Pone al día todos los camiones hasta la hora T y deja el seguimiento calculado (al armar el día). */
  async ponerAlDia(T: number): Promise<void> {
    for (const c of this.camiones) await this.ponerAlDiaRastreador(c, T)
    for (const c of this.camiones) await this.ponerAlDiaCamion(c, T)
    const seg = seguimiento(this.base.ctx)
    for (const c of this.camiones) if (T >= c.inicio) await seg.analizar(c.jornadaId)
    await this.guardarAvance()
  }

  /** Manda lo que le toca a un camión hasta la hora T, como el teléfono (posiciones en lote, latido, marcas). */
  private async emitir(c: CamionSim, T: number): Promise<void> {
    const a = this.avance.get(c.jornadaId)!
    if (!(await this.ingresar(c, a))) return
    const tope = limite(c, T)
    const desde = a.punto
    let hasta = desde
    while (hasta < c.puntos.length && c.puntos[hasta][0] <= tope) hasta++
    for (let i = desde; i < hasta; i += 1000) {
      const lote = c.puntos.slice(i, Math.min(hasta, i + 1000)).map(([ts, lat, lng, velocidad, rumbo, precision, bateria]) => ({ ts, lat, lng, velocidad, rumbo, precision, bateria }))
      const r = await this.pedir('/api/chofer/posiciones', a.token, { posiciones: lote })
      if (this.cortado(c, a, r) || r.status >= 500) return
      a.punto = Math.min(hasta, i + 1000)
      this.cambioAvance = true
    }
    // El latido sale en el momento (no se encola): en un corte se pierde. Si se juntaron varios, el último.
    let ultimo: [number, number] | null = null
    while (a.latido < c.latidos.length && c.latidos[a.latido][0] <= T) {
      const l = c.latidos[a.latido++]
      if (!enCorte(c, l[0])) ultimo = l
    }
    if (ultimo) {
      const r = await this.pedir('/api/chofer/latido', a.token, { ts: ultimo[0], bateria: ultimo[1], cargando: false, red: '4g', gps: true, primerPlano: true, app: 'android', version: 'demo' })
      if (this.cortado(c, a, r)) return
    }
    while (a.op < c.ops.length && c.ops[a.op].ts <= tope) {
      const o = c.ops[a.op]
      const r = await this.pedir(o.ruta, a.token, o.cuerpo, o.foto)
      if (this.cortado(c, a, r) || r.status >= 500) return
      if (r.status >= 400) this.log.warn(`Simulador: ${c.vehiculo} ${o.ruta} → ${r.status} ${String(r.json?.error ?? '')}`)
      a.op++
      this.cambioAvance = true
    }
    if (a.punto >= c.puntos.length && a.op >= c.ops.length) {
      a.terminado = true
      this.cambioAvance = true
    }
  }

  /** Un paso: cada camión manda lo que le toca hasta la hora de la demo. */
  tick(): Promise<void> {
    if (this.corriendo || this.detenido || !this.camiones.length) return Promise.resolve()
    this.pasoEnCurso = this.paso().finally(() => (this.pasoEnCurso = null))
    return this.pasoEnCurso
  }

  private async paso(): Promise<void> {
    this.corriendo = true
    try {
      const T = this.base.reloj.ahoraMs()
      const seg = seguimiento(this.base.ctx)
      for (const c of this.camiones) {
        if (this.detenido) return
        const a = this.avance.get(c.jornadaId)
        if (!a) continue
        // El rastreador manda aunque el teléfono ya no (terminó, o no pudo entrar).
        if (c.rastreador && T >= c.rastreador.desde) await this.emitirRastreador(c, T)
        if (a.terminado || T < c.inicio) continue
        await this.emitir(c, T)
        // Lo que depende de la hora (sin señal, detenido, la ETA) se recalcula aunque no lleguen puntos.
        const ultimo = this.ultimoEmpujon.get(c.jornadaId) ?? 0
        if (!this.base.reloj.pausado && Date.now() - ultimo > 2_000) {
          this.ultimoEmpujon.set(c.jornadaId, Date.now())
          seg.programar(c.jornadaId)
        }
      }
      if (this.cambioAvance && Date.now() - this.avanceGuardado > 15_000) await this.guardarAvance()
    } catch (err) {
      this.log.error('Simulador de la demo', err)
    } finally {
      this.corriendo = false
    }
  }

  resumen(T = this.base.reloj.ahoraMs()): ResumenSimulador {
    return {
      camiones: this.camiones.map((c) => {
        const a = this.avance.get(c.jornadaId)
        const entregas = c.ops.filter((o, i) => /\/(entregada|no-entregada)$/.test(o.ruta) && i < (a?.op ?? 0)).length
        const paradas = c.ops.filter((o) => /\/(entregada|no-entregada)$/.test(o.ruta)).length
        return { jornadaId: c.jornadaId, vehiculo: c.vehiculo, chofer: c.chofer, estado: a?.terminado || T >= c.fin ? 'termino' : T >= c.inicio ? 'en_viaje' : 'esperando', entregas, paradas }
      }),
      proximos: this.camiones
        .flatMap((c) => c.incidentes.filter((i) => i.ts > T).map((i) => ({ jornadaId: c.jornadaId, tipo: i.tipo, texto: i.texto, en: i.ts - T })))
        .sort((x, y) => x.en - y.en)
        .slice(0, 4),
    }
  }

  /** Las jornadas de la demo que ya terminaron en la base (otro las terminó, se cerraron solas): no se mandan más. */
  async olvidarTerminadas(): Promise<void> {
    if (!this.camiones.length) return
    const filas = await this.base.ctx.database.db
      .select({ id: jornadas.id, estado: jornadas.estado })
      .from(jornadas)
      .where(inArray(jornadas.id, this.camiones.map((c) => c.jornadaId)))
    for (const f of filas) if (f.estado === 'terminada' || f.estado === 'cancelada' || f.estado === 'borrador') this.avance.get(f.id)!.terminado = true
    for (const c of this.camiones) if (!filas.some((f) => f.id === c.jornadaId)) this.avance.get(c.jornadaId)!.terminado = true
  }
}

/** Para los tests: la jornada de un camión en la base. */
export async function estadoJornada(ctx: Contexto, id: number): Promise<string | null> {
  const [f] = await ctx.database.db.select({ estado: jornadas.estado }).from(jornadas).where(eq(jornadas.id, id))
  return f?.estado ?? null
}
