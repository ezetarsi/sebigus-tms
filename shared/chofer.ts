/**
 * App del chofer y pantalla En vivo: lo que viaja entre la API y la web (tipos), y la lógica pura
 * que usan los dos lados: lo real de una jornada (tiempo pago, extra con el redondeo de la jornada),
 * la proyección contra el plan, las alertas y el aprendizaje del tiempo de atención.
 *
 * Los costos y el redondeo de la extra salen de shared/optimizador/evaluar.ts (la referencia).
 */
import { redondearExtra } from './optimizador/evaluar'
import type { FinModo, RedondeoExtra, Ventana } from './optimizador/tipos'
import { instanteBA } from './tiempo'
import { esRastreador, rastreadorCallado, type FuenteGps, type RastreadorDeJornada } from './rastreo'
import { AJUSTES_SEGUIMIENTO, kmLimpios, TEXTO_ESTADO, type AjustesSeguimiento, type HitoSeguimiento, type ResumenSeguimiento, type SegmentoEstado } from './seguimiento'

// ───────────────────────────── Catálogos ─────────────────────────────

export type MotivoNoEntrega = 'cerrado' | 'rechazo' | 'direccion' | 'sin_tiempo' | 'otro' | 'sin_marcar'

/**
 * La parada quedó sin ninguna marca del chofer y se cerró sola al terminar el día (o con un "Terminé" de una jornada
 * que nunca arrancó): no se sabe qué pasó. Sus remitos vuelven a Planificar, pero no es un "no pude" del chofer: a Odoo
 * no se le dice "devuelto" y Costos los cuenta como planificados. El chofer no lo puede elegir (no está en MOTIVOS).
 */
export const MOTIVO_SIN_MARCAR = 'sin_marcar' satisfies MotivoNoEntrega

/** Los motivos que elige el chofer en "No pude entregar". */
export const MOTIVOS: { id: MotivoNoEntrega; texto: string; detalle: string }[] = [
  { id: 'cerrado', texto: 'Cerrado', detalle: 'No había nadie para recibir' },
  { id: 'rechazo', texto: 'No lo quisieron recibir', detalle: 'Rechazó la mercadería' },
  { id: 'direccion', texto: 'Dirección incorrecta', detalle: 'No es acá o no existe' },
  { id: 'sin_tiempo', texto: 'No me dio el tiempo', detalle: 'Se terminó la jornada' },
  { id: 'otro', texto: 'Otro motivo', detalle: 'Contalo en la nota' },
]

export const textoMotivo = (m: string | null | undefined) =>
  m === MOTIVO_SIN_MARCAR ? 'Sin marcar (se cerró sola)' : (MOTIVOS.find((x) => x.id === m)?.texto ?? m ?? '')

export type TipoGastoChofer = 'peaje' | 'estacionamiento' | 'combustible' | 'otro'

export const TIPOS_GASTO: { id: TipoGastoChofer; texto: string }[] = [
  { id: 'peaje', texto: 'Peaje' },
  { id: 'estacionamiento', texto: 'Estacionamiento' },
  { id: 'combustible', texto: 'Combustible' },
  { id: 'otro', texto: 'Otro' },
]

// ───────────────────────────── Fotos de los remitos ─────────────────────────────

/**
 * Por qué una entrega se cerró sin la foto del remito firmado. Los tres primeros los elige el operario ("No puedo
 * sacar la foto"); 'no_subio' lo pone la app cuando el servidor no aceptó la foto (no parecía una foto, era enorme) y
 * 'no_informado' el servidor, con una app vieja que no pide el motivo.
 */
export type MotivoSinFoto = 'sin_firma' | 'camara' | 'otro' | 'no_subio' | 'no_informado'

export type SinFotoRemito = { motivo: MotivoSinFoto; texto?: string | null }

/** Lo que elige el operario en "No puedo sacar la foto". */
export const MOTIVOS_SIN_FOTO: { id: 'sin_firma' | 'camara' | 'otro'; texto: string; detalle: string }[] = [
  { id: 'sin_firma', texto: 'No me firmaron el remito', detalle: 'No quisieron o no pudieron firmar' },
  { id: 'camara', texto: 'La cámara no anda', detalle: 'No abre, se cuelga o sale negra' },
  { id: 'otro', texto: 'Otro motivo', detalle: 'Contalo en una línea' },
]

/** "No le firmaron el remito", "La cámara no andaba"… (para logística). */
export function textoSinFoto(s: SinFotoRemito | null | undefined): string {
  if (!s) return ''
  const texto = s.texto?.trim()
  switch (s.motivo) {
    case 'sin_firma':
      return `No le firmaron el remito${texto ? ` (${texto})` : ''}`
    case 'camara':
      return `La cámara no andaba${texto ? ` (${texto})` : ''}`
    case 'no_subio':
      return `La foto no se pudo subir${texto ? `: ${texto.replace(/[.\s]+$/, '')}` : ''}`
    case 'no_informado':
      return 'La app no mandó la foto (versión vieja de la app)'
    default:
      return texto || 'Otro motivo'
  }
}

/** 'entrega': el remito firmado. 'no_entrega': la del lugar, al no poder entregar (opcional). */
export type TipoFoto = 'entrega' | 'no_entrega'

/** Una foto de una parada, para logística (las URL piden sesión). `mini`: la miniatura que hizo el teléfono. */
export type FotoParada = { id: number; url: string; mini: string | null; tipo: TipoFoto; ts: string; orden: number }

/** Una foto de una parada que ya llegó al servidor, para la app del chofer (las URL piden el token de la jornada). */
export type FotoChofer = { id: number; url: string; mini: string | null; tipo: TipoFoto }

/** Fotos del remito por entrega (una por remito, o varios remitos en una) y lo que pesa cada operación. */
export const MAX_FOTOS_POR_ENTREGA = 20

export type EstadoParadaChofer = 'pendiente' | 'en_camino' | 'en_destino' | 'entregada' | 'parcial' | 'no_entregada'
export type EstadoJornadaChofer = 'borrador' | 'confirmada' | 'en_curso' | 'terminada' | 'cancelada'

export const CERRADAS: readonly EstadoParadaChofer[] = ['entregada', 'parcial', 'no_entregada']
export const estaCerrada = (e: string) => (CERRADAS as readonly string[]).includes(e)

// ───────────────────────────── Mi jornada (lo que ve el chofer) ─────────────────────────────

export type RemitoChofer = {
  id: number
  nombre: string
  bultos: number
  cliente: string
  expreso: string | null
  observaciones: string | null
  estado: string
}

export type ParadaChofer = {
  id: number
  vuelta: number
  orden: number
  estado: EstadoParadaChofer
  etaLlegada: number | null
  etaSalida: number | null
  ventanas: Ventana[]
  destino: {
    id: number
    nombre: string
    direccion: string
    localidad: string | null
    lat: number | null
    lng: number | null
    telefono: string | null
    notas: string | null
    esExpreso: boolean
  }
  remitos: RemitoChofer[]
  bultos: number
  /** Instantes reales (ISO). */
  llegadaReal: string | null
  salidaReal: string | null
  receptor: string | null
  motivo: string | null
  nota: string | null
  bultosEntregados: number | null
  /** Tiene alguna foto en el servidor (lo leen las apps viejas). */
  conFoto: boolean
  /** Las fotos que ya llegaron al servidor (del remito y, si no se entregó, del lugar). */
  fotos: FotoChofer[]
  /** Cuántas fotos del remito mandó (o anunció) el teléfono: si llegaron menos, las demás se están subiendo. */
  fotosEsperadas: number
  /** Se entregó sin la foto del remito: por qué. */
  sinFoto: SinFotoRemito | null
}

export type VueltaChofer = { numero: number; salida: number | null; regreso: number | null; paradas: ParadaChofer[] }

export type GastoChofer = { id: number; tipo: string; importe: number; nota: string | null; ts: string; conFoto: boolean }

export type MiJornada = {
  id: number
  fecha: string
  estado: EstadoJornadaChofer
  color: string
  vehiculo: { nombre: string; patente: string | null }
  transportista: string | null
  choferNombre: string | null
  inicioMin: number
  cargaMin: number
  pagasMin: number
  finModo: FinModo
  /** Fin según el plan (minuto del día) y lo que tardaría en volver (no se paga con 'ultima_entrega'). */
  planFin: number | null
  regresoNoPagoMin: number
  inicioReal: string | null
  finReal: string | null
  deposito: { nombre: string; direccion: string; lat: number; lng: number }
  vueltas: VueltaChofer[]
  gastos: GastoChofer[]
  /** Recorrido planificado por vuelta: [[lng, lat], …]. */
  geometria: [number, number][][] | null
  real: JornadaReal | null
  /** Hora del servidor (ISO), para detectar un reloj del teléfono muy corrido. */
  servidor: string
  /**
   * Desde y hasta cuándo se puede marcar (ISO): desde 3 h antes de la citación hasta que cierra su día. Antes de
   * `desde` (la ruta de mañana, vista la tarde anterior) "Iniciar" no va: el servidor lo rechaza.
   */
  marcas?: { desde: string; hasta: string }
}

// ───────────────────────────── Operaciones (lo que manda el chofer) ─────────────────────────────

/** Un punto del GPS. `ts` en milisegundos (hora del dispositivo). */
export type PosicionChofer = {
  ts: number
  lat: number
  lng: number
  precision?: number | null
  velocidad?: number | null
  rumbo?: number | null
  bateria?: number | null
}

type Base = { id: string; ts: number; lat?: number | null; lng?: number | null; precision?: number | null }

/**
 * Cada acción lleva un id generado en el dispositivo (idempotencia) y su hora (funciona sin señal).
 *
 * Las fotos de una entrega (o de un "no pude") viajan aparte, detrás de su marca, por la misma cola: la marca dice
 * cuántas son (`fotos`) y cada una es una operación 'foto' con el id de la marca (`opId`) y su lugar (`orden`). Así la
 * entrega se cierra en el servidor apenas hay un poco de señal y cada foto se reintenta sola. Una app vieja manda una
 * sola foto dentro de la marca (multipart): también vale.
 *
 * `fotos` en la entrega es además la señal de la app nueva: sin fotos tiene que decir por qué (`sinFoto`).
 */
export type OpChofer =
  | (Base & { tipo: 'iniciar' })
  | (Base & { tipo: 'llegue'; paradaId: number })
  | (Base & {
      tipo: 'entregada'
      paradaId: number
      bultosEntregados?: number | null
      receptor?: string | null
      nota?: string | null
      remitosNoEntregados?: number[]
      fotos?: number
      sinFoto?: SinFotoRemito | null
    })
  | (Base & { tipo: 'no_entregada'; paradaId: number; motivo: MotivoNoEntrega; nota?: string | null; fotos?: number })
  | (Base & { tipo: 'gasto'; gasto: TipoGastoChofer; importe: number; nota?: string | null })
  | (Base & { tipo: 'terminar' })
  | { tipo: 'posiciones'; id: string; ts: number; posiciones: PosicionChofer[] }
  /** Una foto de la marca `opId` (su entrega o su "no pude"), la número `orden` (desde 0) de `total`. */
  | { tipo: 'foto'; id: string; ts: number; paradaId: number; opId: string; de: 'entregada' | 'no_entregada'; orden: number; total: number }

export type TipoOp = OpChofer['tipo']

/** Ruta de la API de cada operación. */
export function rutaDeOp(op: OpChofer): string {
  switch (op.tipo) {
    case 'iniciar':
      return '/api/chofer/iniciar'
    case 'llegue':
      return `/api/chofer/paradas/${op.paradaId}/llegue`
    case 'entregada':
      return `/api/chofer/paradas/${op.paradaId}/entregada`
    case 'no_entregada':
      return `/api/chofer/paradas/${op.paradaId}/no-entregada`
    case 'gasto':
      return '/api/chofer/gastos'
    case 'terminar':
      return '/api/chofer/terminar'
    case 'posiciones':
      return '/api/chofer/posiciones'
    case 'foto':
      return `/api/chofer/paradas/${op.paradaId}/fotos`
  }
}

/** Lo que admite foto (va como multipart: `datos` JSON + `foto`, y la `miniatura` en las fotos sueltas). */
export const OPS_CON_FOTO: readonly TipoOp[] = ['entregada', 'no_entregada', 'gasto', 'foto']

// ───────────────────────────── Lo real de una jornada ─────────────────────────────

export type JornadaReal = {
  calculado: string
  /** Instante de la citación (desde ahí se paga). */
  citacion: string
  inicio: string | null
  fin: string | null
  ultimaEntrega: string | null
  /** Desde la citación hasta el fin (o hasta ahora si sigue en curso). */
  pagoMin: number
  extraMin: number
  /** Extra que se paga con el redondeo de la jornada. */
  extraPagaMin: number
  costoServicio: number
  costoExtra: number
  costoRegresoOperario: number
  gastos: number
  peajes: number
  costoTotal: number
  paradas: number
  entregadas: number
  parciales: number
  noEntregadas: number
  pendientes: number
  bultosPlan: number
  bultosEntregados: number
  /** Suma de (salida − llegada) en las paradas con las dos marcas. */
  atencionMin: number
  metrosGps: number
  planPagoMin: number | null
  planExtraPagaMin: number | null
  /** Regreso al depósito que no se pagó porque la jornada terminó en la última entrega. */
  regresoAhorradoMin: number
}

export type DatosJornadaReal = {
  fecha: string
  inicioMin: number
  pagasMin: number
  finModo: FinModo
  costoServicio: number
  costoHoraExtra: number
  redondeo: RedondeoExtra
  costoRegresoOperario: number
  inicioReal: Date | null
  finReal: Date | null
  paradas: { estado: string; llegadaReal: Date | null; salidaReal: Date | null; bultos: number; bultosEntregados: number | null }[]
  gastos: { tipo: string; importe: number }[]
  metrosGps: number
  plan: { pagoMin: number; extraPagaMin: number; regresoNoPagoMin: number } | null
}

/** Minutos (con decimales) entre dos instantes. */
export const minutosEntre = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 60_000

/** Minuto "del plan": minutos desde la medianoche de Buenos Aires del día del plan (pasa de 1440 si cruza la medianoche). */
export function minutoDelPlan(fecha: string, d: Date | string | number): number {
  return minutosEntre(instanteBA(fecha, 0), new Date(d))
}

/** Una marca vale desde 3 h antes de la citación (el chofer llega temprano al depósito). */
export const MARGEN_ANTES_DE_LA_CITACION_MIN = 3 * 60
/**
 * El día de una jornada cierra a las 4 de la mañana del día siguiente (lo poco que cruce la medianoche). Pasado eso,
 * la jornada que quedó abierta se cierra sola y su código ya no sirve.
 */
export const CIERRE_DEL_DIA_MIN = 24 * 60 + 4 * 60

/**
 * Un "Terminé" que llega más de esto después de la última marca real de la jornada y del fin del plan es un olvido
 * (lo tocó a la noche, o al otro día): la jornada termina con la última marca real, no con la hora en que se tocó.
 */
export const MARGEN_TERMINE_MIN = 2 * 60

/** Entre qué instantes valen las horas que manda el teléfono para una jornada (del día del plan). */
export function ventanaDeLaJornada(fecha: string, inicioMin: number): { desde: Date; hasta: Date } {
  return { desde: instanteBA(fecha, inicioMin - MARGEN_ANTES_DE_LA_CITACION_MIN), hasta: instanteBA(fecha, CIERRE_DEL_DIA_MIN) }
}

export function calcularReal(d: DatosJornadaReal, ahora: Date = new Date()): JornadaReal {
  const citacion = instanteBA(d.fecha, d.inicioMin)
  const fin = d.finReal ?? (d.inicioReal ? ahora : null)
  const pagoMin = fin ? Math.max(0, minutosEntre(citacion, fin)) : 0
  const extraMin = Math.max(0, pagoMin - d.pagasMin)
  const extraPagaMin = redondearExtra(extraMin, d.redondeo)
  const costoExtra = (extraPagaMin / 60) * d.costoHoraExtra
  const cuenta = (e: string) => d.paradas.filter((p) => p.estado === e).length
  const salidas = d.paradas.filter((p) => p.salidaReal && (p.estado === 'entregada' || p.estado === 'parcial')).map((p) => p.salidaReal!.getTime())
  const atencionMin = d.paradas.reduce((s, p) => (p.llegadaReal && p.salidaReal && p.salidaReal > p.llegadaReal ? s + minutosEntre(p.llegadaReal, p.salidaReal) : s), 0)
  const gastos = d.gastos.reduce((s, g) => s + g.importe, 0)
  const peajes = d.gastos.filter((g) => g.tipo === 'peaje').reduce((s, g) => s + g.importe, 0)
  const regresoOperario = d.finReal && d.finModo === 'ultima_entrega' ? d.costoRegresoOperario : 0
  const costoServicio = d.inicioReal ? d.costoServicio : 0
  return {
    calculado: ahora.toISOString(),
    citacion: citacion.toISOString(),
    inicio: d.inicioReal?.toISOString() ?? null,
    fin: d.finReal?.toISOString() ?? null,
    ultimaEntrega: salidas.length ? new Date(Math.max(...salidas)).toISOString() : null,
    pagoMin: redondear1(pagoMin),
    extraMin: redondear1(extraMin),
    extraPagaMin,
    costoServicio,
    costoExtra: Math.round(costoExtra),
    costoRegresoOperario: regresoOperario,
    gastos,
    peajes,
    costoTotal: Math.round(costoServicio + costoExtra + regresoOperario + gastos),
    paradas: d.paradas.length,
    entregadas: cuenta('entregada'),
    parciales: cuenta('parcial'),
    noEntregadas: cuenta('no_entregada'),
    pendientes: d.paradas.filter((p) => !estaCerrada(p.estado)).length,
    bultosPlan: d.paradas.reduce((s, p) => s + p.bultos, 0),
    bultosEntregados: d.paradas.reduce((s, p) => s + (p.bultosEntregados ?? 0), 0),
    atencionMin: redondear1(atencionMin),
    metrosGps: Math.round(d.metrosGps),
    planPagoMin: d.plan ? redondear1(d.plan.pagoMin) : null,
    planExtraPagaMin: d.plan?.extraPagaMin ?? null,
    regresoAhorradoMin: d.finReal && d.finModo === 'ultima_entrega' ? redondear1(d.plan?.regresoNoPagoMin ?? 0) : 0,
  }
}

const redondear1 = (x: number) => Math.round(x * 10) / 10

// ───────────────────────────── Aprendizaje de la atención ─────────────────────────────

/** Peso de la última medición en el promedio móvil exponencial. */
export const PESO_ATENCION = 0.3

/**
 * Nuevo tiempo de atención aprendido de un destino: promedio móvil exponencial. Descarta lo que no
 * es creíble (menos de 1 minuto: apretó los dos botones juntos; más de 3 horas: se olvidó).
 */
export function aprenderAtencion(anterior: number | null | undefined, medidoMin: number): number | null {
  if (!Number.isFinite(medidoMin) || medidoMin < 1 || medidoMin > 180) return anterior ?? null
  if (anterior == null) return redondear1(medidoMin)
  return redondear1(anterior * (1 - PESO_ATENCION) + medidoMin * PESO_ATENCION)
}

// ───────────────────────────── Distancias ─────────────────────────────

export function metrosEntre(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(s))
}

/**
 * Metros recorridos según el GPS. Las posiciones, ordenadas por hora. Es la misma cuenta que el seguimiento
 * (kmLimpios): descarta puntos imprecisos y saltos imposibles, y sólo suma cuando se alejó del último punto
 * contado más que el error del GPS. Así el ida y vuelta entre dos teléfonos de la misma cabina (el del chofer
 * y el del acompañante, a unos metros) o el temblor estando quieto no se cuentan como kilómetros.
 */
export function metrosRecorridos(pos: { ts: number; lat: number; lng: number; precision?: number | null; velocidad?: number | null }[]): number {
  return kmLimpios(pos.map((p) => ({ ts: p.ts, lat: p.lat, lng: p.lng, precision: p.precision ?? null, velocidad: p.velocidad ?? null }))).metros
}

// ───────────────────────────── En vivo: proyección y alertas ─────────────────────────────

export type NivelAlerta = 'info' | 'atencion' | 'grave'
export type TipoAlerta =
  | 'atraso'
  | 'detenido'
  | 'sin_senal'
  | 'extra'
  | 'sin_iniciar'
  | 'no_entregada'
  | 'tarde_citacion'
  | 'carga_larga'
  | 'parada_no_planificada'
  | 'desvio'
  | 'exceso_velocidad'
  | 'bateria_baja'
  | 'gps_apagado'
  | 'app_cerrada'
  | 'fuera_de_secuencia'
  /** El rastreador GPS asignado no manda nada (apagado, sin batería, sin cobertura). */
  | 'rastreador_sin_datos'
  /** El rastreador quedó en el depósito (u otro lugar) y el camión siguió sin él. */
  | 'rastreador_olvidado'
  | 'rastreador_bateria'

export type AlertaVivo = {
  /** Única por jornada y tipo (para no repetirla). */
  clave: string
  jornadaId: number
  tipo: TipoAlerta
  nivel: NivelAlerta
  texto: string
  /** Desde cuándo pasa (ISO), si se sabe. */
  desde: string | null
}

export type UltimaPosicion = {
  lat: number
  lng: number
  ts: string
  velocidad: number | null
  rumbo: number | null
  precision: number | null
  bateria: number | null
  /** De dónde viene: el rastreador GPS o el teléfono (si no dice, el teléfono). */
  fuente?: FuenteGps
}

export type JornadaVivo = {
  id: number
  color: string
  codigo: string | null
  estado: EstadoJornadaChofer
  vehiculo: string
  patente: string | null
  transportista: string | null
  chofer: string | null
  telefono: string | null
  finModo: FinModo
  inicioMin: number
  pagasMin: number
  inicioReal: string | null
  finReal: string | null
  paradas: { total: number; cerradas: number; entregadas: number; parciales: number; noEntregadas: number; enDestino: number }
  bultos: { plan: number; entregados: number }
  avance: number
  proxima: { id: number; nombre: string; etaLlegada: number | null; estado: string } | null
  ultimaPosicion: UltimaPosicion | null
  /** Minutos de atraso contra el plan (negativo = adelantado). null = todavía no arrancó. */
  atrasoMin: number | null
  finPlan: number | null
  finProyectado: number | null
  /** Minutos pagos ya consumidos (desde la citación hasta ahora o el fin). */
  pagoConsumidoMin: number
  extraProyectadaMin: number
  extraPagaProyectadaMin: number
  costoExtraProyectado: number
  costoHoraExtra: number
  alertas: AlertaVivo[]
  /** Seguimiento con el GPS (sin los segmentos, que van en el detalle). */
  seguimiento: ResumenLiviano | null
  /** Por las calles, desde donde está hasta lo que le falta ([lng, lat]). */
  rutaViva: [number, number][] | null
  /** Zona / localidad más común de sus paradas (para filtrar). */
  zona: string | null
  /** En qué parada está (según el GPS o el botón). */
  actual: { id: number; nombre: string } | null
  /** La próxima parada con su ETA en vivo (para el temporizador del mapa). */
  proximaVivo: ProximaVivo | null
  /** El rastreador GPS que lleva (o el último que llevó), con lo último que se sabe de él. */
  rastreador?: RastreadorDeJornada | null
}

export type ResumenLiviano = Omit<ResumenSeguimiento, 'segmentos'>

export type ProximaVivo = {
  id: number
  nombre: string
  lat: number | null
  lng: number | null
  /** ETA del plan (minuto del día) y la ETA en vivo (ms). */
  etaPlan: number | null
  etaVivo: number | null
  atrasoMin: number | null
  fueraDeVentana: boolean
}

export type EstadoVivo = { fecha: string; ahora: string; deposito: { lat: number; lng: number; nombre: string } | null; jornadas: JornadaVivo[] }

// ───────────────────────────── Detalle de una jornada (monitor) ─────────────────────────────

export type ParadaDetalle = {
  id: number
  vuelta: number
  orden: number
  estado: string
  nombre: string
  direccion: string
  lat: number | null
  lng: number | null
  etaLlegada: number | null
  etaSalida: number | null
  llegadaReal: string | null
  salidaReal: string | null
  receptor: string | null
  motivo: string | null
  nota: string | null
  bultos: number
  bultosEntregados: number | null
  remitos: { id: number; nombre: string; bultos: number; estado: string }[]
  /** URL de la primera foto del remito (para usuarios logueados; la leían las pantallas de antes). */
  foto: string | null
  /** Todas las fotos de la parada: los remitos firmados y, si no se entregó, la del lugar. */
  fotos: FotoParada[]
  /** Cuántas fotos del remito anunció el teléfono (si llegaron menos, faltan subir). */
  fotosEsperadas: number
  /** Se entregó sin la foto del remito: por qué. */
  sinFoto: SinFotoRemito | null
  /** Lo que detectó el GPS (geocerca). */
  llegadaAuto: string | null
  salidaAuto: string | null
  /** Cuando lo marcado con los botones no coincide con el GPS. */
  discrepancias: string[]
}

/**
 * Cómo quedó una parada (lo que marcó el operario y sus fotos), para mirarla desde Planificar sin cargar todo el
 * detalle de En vivo: GET /api/vivo/jornadas/:id/entregas.
 */
export type EntregaParada = Pick<
  ParadaDetalle,
  'id' | 'estado' | 'nombre' | 'direccion' | 'llegadaReal' | 'salidaReal' | 'receptor' | 'motivo' | 'nota' | 'bultos' | 'bultosEntregados' | 'remitos' | 'fotos' | 'fotosEsperadas' | 'sinFoto'
> & { destinoId: number }

/** Fotos del remito que llegaron de una parada (las del lugar, al no poder entregar, no cuentan). */
export const fotosDelRemito = <F extends { tipo: TipoFoto }>(fotos: F[]): F[] => fotos.filter((f) => f.tipo === 'entrega')

/** Cuántas fotos del remito faltan llegar (el teléfono las está subiendo, o se quedó sin señal). */
export const fotosQueFaltan = (p: { fotos: { tipo: TipoFoto }[]; fotosEsperadas: number }) => Math.max(0, p.fotosEsperadas - fotosDelRemito(p.fotos).length)

export type HitoDetalle = Omit<HitoSeguimiento, 'ts' | 'hasta'> & { ts: string; hasta: string | null; origen: string }

export type DetalleJornada = {
  id: number
  fecha: string
  color: string
  estado: string
  inicioMin: number
  pagasMin: number
  cargaMin: number
  finModo: string
  inicioReal: string | null
  finReal: string | null
  plan: { fin: number; extraPagaMin: number; pagoMin: number; regresoNoPagoMin: number; vueltas: { numero: number; salida: number; regreso: number | null }[] } | null
  real: JornadaReal | null
  paradas: ParadaDetalle[]
  /** Recorrido planificado por vuelta ([[lng, lat], …]). */
  geometria: [number, number][][] | null
  /** Recorrido real del GPS ([lng, lat, ms]). */
  recorrido: [number, number, number][]
  gastos: { id: number; tipo: string; importe: number; nota: string | null; ts: string; foto: string | null }[]
  hitos: HitoDetalle[]
  /** Estados en el tiempo (en depósito, manejando, en cliente, detenido, sin señal…). */
  segmentos: SegmentoEstado[]
  seguimiento: ResumenSeguimiento | null
}

/** Parada como la necesita la proyección. */
export type ParadaProyeccion = {
  id: number
  nombre: string
  vuelta: number
  orden: number
  estado: string
  etaLlegada: number | null
  etaSalida: number | null
  llegadaReal: Date | null
  salidaReal: Date | null
  lat: number | null
  lng: number | null
}

export type DatosProyeccion = {
  fecha: string
  estado: EstadoJornadaChofer
  inicioMin: number
  pagasMin: number
  redondeo: RedondeoExtra
  costoHoraExtra: number
  inicioReal: Date | null
  finReal: Date | null
  planFin: number | null
  paradas: ParadaProyeccion[]
}

export type Proyeccion = {
  atrasoMin: number | null
  finProyectado: number | null
  pagoConsumidoMin: number
  extraProyectadaMin: number
  extraPagaProyectadaMin: number
  costoExtraProyectado: number
  proxima: ParadaProyeccion | null
}

/**
 * Atraso contra el plan y fin proyectado. El atraso sale de la última parada cerrada (salida real
 * contra la ETA de salida) o de la que está atendiendo (llegada real contra la ETA de llegada); si
 * ya pasó la ETA de la próxima y todavía no llegó, por lo menos va atrasado eso. El fin proyectado
 * corre el fin del plan por el atraso.
 */
export function proyectar(d: DatosProyeccion, ahora: Date): Proyeccion {
  const ahoraMin = minutoDelPlan(d.fecha, ahora)
  const enOrden = [...d.paradas].sort((a, b) => a.vuelta - b.vuelta || a.orden - b.orden)
  const proxima = enOrden.find((p) => !estaCerrada(p.estado)) ?? null
  const finMin = d.finReal ? minutoDelPlan(d.fecha, d.finReal) : null
  const pagoConsumidoMin = Math.max(0, (finMin ?? (d.inicioReal || ahoraMin >= d.inicioMin ? ahoraMin : d.inicioMin)) - d.inicioMin)

  let atraso: number | null = null
  if (d.finReal && finMin != null) {
    atraso = d.planFin != null ? finMin - d.planFin : null
  } else if (d.inicioReal || d.estado === 'en_curso') {
    let base: number | null = null
    const cerradas = enOrden.filter((p) => estaCerrada(p.estado) && p.salidaReal && p.etaSalida != null)
    if (cerradas.length) {
      const ultima = cerradas.reduce((a, b) => (b.salidaReal! > a.salidaReal! ? b : a))
      base = minutoDelPlan(d.fecha, ultima.salidaReal!) - ultima.etaSalida!
    }
    if (proxima?.estado === 'en_destino' && proxima.llegadaReal && proxima.etaLlegada != null) {
      base = minutoDelPlan(d.fecha, proxima.llegadaReal) - proxima.etaLlegada
      if (proxima.etaSalida != null && ahoraMin > proxima.etaSalida) base = Math.max(base, ahoraMin - proxima.etaSalida)
    } else if (proxima?.etaLlegada != null && ahoraMin > proxima.etaLlegada) {
      base = Math.max(base ?? 0, ahoraMin - proxima.etaLlegada)
    }
    atraso = base ?? 0
  } else if (d.estado === 'confirmada' && ahoraMin > d.inicioMin) {
    // No arrancó: el plan se corre lo que pasó desde la citación (la carga ya debería estar hecha).
    const primera = enOrden[0]
    const salidaPlan = primera?.etaLlegada ?? d.inicioMin
    atraso = ahoraMin > salidaPlan ? ahoraMin - salidaPlan : 0
  }

  let finProyectado: number | null = null
  if (finMin != null) finProyectado = finMin
  else if (!proxima && d.inicioReal) finProyectado = ahoraMin
  else if (d.planFin != null) finProyectado = d.planFin + (d.inicioReal ? (atraso ?? 0) : Math.max(0, atraso ?? 0))
  if (finProyectado != null && !d.finReal) finProyectado = Math.max(finProyectado, ahoraMin)

  const extraProyectadaMin = finProyectado != null ? Math.max(0, finProyectado - d.inicioMin - d.pagasMin) : 0
  const extraPagaProyectadaMin = redondearExtra(extraProyectadaMin, d.redondeo)
  return {
    atrasoMin: atraso == null ? null : Math.round(atraso),
    finProyectado: finProyectado == null ? null : Math.round(finProyectado),
    pagoConsumidoMin: Math.round(pagoConsumidoMin),
    extraProyectadaMin: Math.round(extraProyectadaMin),
    extraPagaProyectadaMin,
    costoExtraProyectado: Math.round((extraPagaProyectadaMin / 60) * d.costoHoraExtra),
    proxima,
  }
}

export const UMBRALES = {
  /** Atraso contra el plan que merece aviso (y el que ya es grave). */
  atrasoMin: 20,
  atrasoGraveMin: 45,
  /** Quieto fuera de una parada. */
  detenidoMin: 15,
  /** Radio en el que se considera "quieto". */
  detenidoRadioM: 150,
  /** Cerca de una parada o del depósito: no es una detención rara. */
  cercaParadaM: 300,
  sinSenalMin: 10,
  /** Citado y sin iniciar. */
  sinIniciarMin: 30,
}

export type DatosAlertas = DatosProyeccion & {
  jornadaId: number
  proyeccion: Proyeccion
  /** Posiciones recientes (por lo menos los últimos 30 min), ordenadas por hora. */
  posiciones: { ts: number; lat: number; lng: number }[]
  /** Último contacto del dispositivo (cualquier petición), si se sabe. */
  ultimoContacto: Date | null
  deposito: { lat: number; lng: number } | null
  /** Con el seguimiento por GPS las alertas son más (y más finas). */
  seguimiento?: ResumenLiviano | null
  ajustes?: AjustesSeguimiento
  cargaMin?: number
  /** Carga planificada de cada vuelta en minutos (con la parte por bulto): ver cargasPorVuelta. */
  cargasPlan?: Record<number, number>
  /** El rastreador GPS de la jornada (si tiene), con lo último que se sabe de él. */
  rastreador?: RastreadorDeJornada | null
}

const fmtMin = (m: number) => {
  const r = Math.round(m)
  if (r < 60) return `${r} min`
  const h = Math.floor(r / 60)
  const mm = r % 60
  return mm ? `${h} h ${mm} min` : `${h} h`
}

/** "hace 3 min"; antes del primer minuto, "hace menos de 1 min" (el GPS apagado se avisa a los ~20 s: no "hace 0 min"). */
const haceMin = (m: number) => (m < 1 ? 'hace menos de 1 min' : `hace ${fmtMin(m)}`)

export function calcularAlertas(d: DatosAlertas, ahora: Date): AlertaVivo[] {
  const out: AlertaVivo[] = []
  const add = (tipo: TipoAlerta, nivel: NivelAlerta, texto: string, desde: Date | null = null) =>
    out.push({ clave: `${d.jornadaId}:${tipo}`, jornadaId: d.jornadaId, tipo, nivel, texto, desde: desde?.toISOString() ?? null })
  const p = d.proyeccion
  const ahoraMin = minutoDelPlan(d.fecha, ahora)

  if (d.estado === 'terminada' || d.estado === 'cancelada' || d.estado === 'borrador') return out

  if (d.estado === 'confirmada' && !d.inicioReal) {
    if (ahoraMin - d.inicioMin > UMBRALES.sinIniciarMin) {
      // Con rastreador se sabe si el camión ya salió aunque nadie haya tocado "Iniciar" en la app.
      const salio = d.rastreador ? d.seguimiento?.vueltas.find((v) => v.salida != null)?.salida : null
      add(
        'sin_iniciar',
        'atencion',
        salio != null
          ? `Salió del depósito a las ${hhmmCorto(minutoDelPlan(d.fecha, salio))} (lo dice el rastreador) y nadie inició la jornada en la app`
          : `Citado a las ${hhmmCorto(d.inicioMin)} y todavía no inició la jornada`,
      )
    }
    // El rastreador se pone al cargar, antes de que el chofer toque "Iniciar" (y si no va nadie con la app, nunca).
    alertasRastreador(d, d.seguimiento, ahora, add)
    return out
  }

  alertasRastreador(d, d.seguimiento, ahora, add)
  if (d.seguimiento) {
    alertasConSeguimiento(d, d.seguimiento, ahora, add)
    return out
  }

  if (p.atrasoMin != null && p.atrasoMin > UMBRALES.atrasoMin) {
    add('atraso', p.atrasoMin > UMBRALES.atrasoGraveMin ? 'grave' : 'atencion', `Va ${fmtMin(p.atrasoMin)} atrasado contra el plan`)
  }

  const ultima = d.posiciones.at(-1)
  const ultimoContacto = Math.max(ultima?.ts ?? 0, d.ultimoContacto?.getTime() ?? 0, d.inicioReal?.getTime() ?? 0)
  const sinSenal = ultimoContacto > 0 ? minutosEntre(new Date(ultimoContacto), ahora) : 0
  if (sinSenal > UMBRALES.sinSenalMin) {
    add('sin_senal', sinSenal > 30 ? 'grave' : 'atencion', `Sin señal hace ${fmtMin(sinSenal)}`, new Date(ultimoContacto))
  } else if (ultima && !d.paradas.some((x) => x.estado === 'en_destino')) {
    // Detenido: todos los puntos de los últimos minutos dentro de un radio chico…
    let desde = ultima
    for (let i = d.posiciones.length - 1; i >= 0; i--) {
      const q = d.posiciones[i]
      if (metrosEntre(q, ultima) > UMBRALES.detenidoRadioM) break
      desde = q
    }
    const quietoMin = minutosEntre(new Date(desde.ts), ahora)
    // …y lejos de las paradas y del depósito.
    const puntos = [...d.paradas.filter((x) => x.lat != null && x.lng != null).map((x) => ({ lat: x.lat!, lng: x.lng! })), ...(d.deposito ? [d.deposito] : [])]
    const cerca = puntos.some((x) => metrosEntre(x, ultima) < UMBRALES.cercaParadaM)
    if (quietoMin >= UMBRALES.detenidoMin && !cerca) add('detenido', quietoMin > 40 ? 'grave' : 'atencion', `Detenido hace ${fmtMin(quietoMin)} fuera de una parada`, new Date(desde.ts))
  }

  if (p.extraPagaProyectadaMin > 0) add('extra', 'atencion', `Se proyecta ${fmtMin(p.extraPagaProyectadaMin)} de extra (fin ${hhmmCorto(p.finProyectado ?? 0)})`)
  return out
}

type Agregar = (tipo: TipoAlerta, nivel: NivelAlerta, texto: string, desde?: Date | null) => void

/** Lo que se espera el primer punto del GPS después de "Iniciar" antes de avisar que no llegó a la citación. */
const ESPERA_PRIMER_PUNTO_MS = 5 * 60_000

function alertasConSeguimiento(d: DatosAlertas, s: ResumenLiviano, ahora: Date, add: Agregar) {
  const aj = d.ajustes ?? AJUSTES_SEGUIMIENTO
  const t = ahora.getTime()
  const desde = (ms: number | null | undefined) => (ms ? new Date(ms) : null)
  const citacion = instanteBA(d.fecha, d.inicioMin).getTime()
  const v1 = s.vueltas[0]

  // Citación: no llegó, o llegó tarde (se avisa hasta media hora después de salir). Si el GPS arrancó
  // tarde (el chofer tocó "Iniciar" al salir, o ya estaba entregando) no se sabe: no se avisa. Recién
  // tocó "Iniciar" y el GPS todavía no mandó nada: tampoco se sabe dónde está (si en unos minutos sigue
  // sin mandar, sí se avisa).
  const esperandoGps = !s.ultimaPosicion && d.inicioReal != null && t - d.inicioReal.getTime() < ESPERA_PRIMER_PUNTO_MS
  const noLlego = !esperandoGps && s.citacion.llegada == null && !s.vueltas.length && t - citacion > aj.toleranciaCitacionMin * 60_000 && s.estado !== 'manejando' && s.estado !== 'en_cliente' && !d.paradas.some((x) => estaCerrada(x.estado))
  const llegoTarde = s.citacion.puntualidadMin != null && s.citacion.puntualidadMin > aj.toleranciaCitacionMin && (!v1?.salida || t - v1.salida < 30 * 60_000)
  if (s.citacion.sinDato) {
    // No se puede saber.
  } else if (noLlego) {
    add('tarde_citacion', 'atencion', `Citado a las ${hhmmCorto(d.inicioMin)}: no se registró la llegada al depósito`)
  } else if (llegoTarde && s.citacion.puntualidadMin != null) {
    add('tarde_citacion', s.citacion.puntualidadMin > 30 ? 'grave' : 'atencion', `Llegó ${fmtMin(s.citacion.puntualidadMin)} tarde a la citación (${hhmmCorto(d.inicioMin)})`, desde(s.citacion.llegada))
  }

  // Carga más larga de lo normal (la que está en curso, o la última hasta media hora después),
  // contra la carga planificada de esa vuelta (la fija más la de sus bultos).
  const ultimaVuelta = s.vueltas.at(-1)
  const cargaPlan = (ultimaVuelta ? d.cargasPlan?.[ultimaVuelta.numero] : undefined) ?? d.cargaMin ?? 45
  if (ultimaVuelta?.cargaMin != null && ultimaVuelta.cargaMin > cargaPlan + aj.cargaLargaMasMin && (s.estado === 'en_deposito' || (ultimaVuelta.salida != null && t - ultimaVuelta.salida < 30 * 60_000))) {
    add('carga_larga', 'atencion', `Carga de ${fmtMin(ultimaVuelta.cargaMin)} en la vuelta ${ultimaVuelta.numero} (lo normal: ${fmtMin(cargaPlan)})`, desde(ultimaVuelta.llegadaDeposito))
  }

  // Atraso: con la ETA en vivo de la próxima parada (o el fin contra el plan). Sin ETA en vivo (no hay
  // ninguna posición, o ya no le quedan paradas), la proyección por los botones, como sin seguimiento.
  const p = d.proyeccion
  const proxima = s.eta?.paradas[0]
  const atraso = s.eta ? (proxima?.atrasoMin ?? (d.planFin != null ? s.eta.finMin - d.planFin : null)) : p.atrasoMin
  if (atraso != null && atraso > UMBRALES.atrasoMin) add('atraso', atraso > UMBRALES.atrasoGraveMin ? 'grave' : 'atencion', `Va ${fmtMin(atraso)} atrasado contra el plan`)

  // Señal: sin señal, GPS apagado o app cerrada. Si el GPS nunca mandó nada (web sin permiso de
  // ubicación), por el último contacto del teléfono, como sin seguimiento.
  if (s.estado === 'sin_senal' || s.estado === 'gps_apagado' || s.estado === 'app_cerrada') {
    const min = s.estadoDesde ? (t - s.estadoDesde) / 60_000 : 0
    const textos = { sin_senal: 'Sin señal', gps_apagado: 'GPS apagado', app_cerrada: 'App cerrada o celular apagado' }
    add(s.estado, min > 30 ? 'grave' : 'atencion', `${textos[s.estado]} ${haceMin(min)}`, desde(s.estadoDesde))
  } else if (!s.ultimaPosicion) {
    const contacto = Math.max(s.ultimaSenal ?? 0, d.ultimoContacto?.getTime() ?? 0, d.inicioReal?.getTime() ?? 0, d.posiciones.at(-1)?.ts ?? 0)
    const sinSenal = contacto > 0 ? (t - contacto) / 60_000 : 0
    if (sinSenal > UMBRALES.sinSenalMin) add('sin_senal', sinSenal > 30 ? 'grave' : 'atencion', `Sin señal hace ${fmtMin(sinSenal)}`, new Date(contacto))
  }

  // Detenido fuera de una parada (parada no planificada).
  if (s.detenido) {
    if (s.detenido.minutos >= 15) add('detenido', s.detenido.minutos > 40 ? 'grave' : 'atencion', `Detenido hace ${fmtMin(s.detenido.minutos)} fuera de una parada`, desde(s.detenido.desde))
    else add('parada_no_planificada', 'info', `Parada no planificada (${haceMin(s.detenido.minutos)})`, desde(s.detenido.desde))
  }
  if (s.desvio) add('desvio', 'atencion', `Se desvió de la ruta planificada (a ${Math.round(s.desvio.metros)} m) ${haceMin(s.desvio.minutos)}`, desde(s.desvio.desde))
  if (s.exceso) add('exceso_velocidad', s.exceso.maxKmh > aj.velocidadMaximaKmh + 20 ? 'grave' : 'atencion', `Exceso de velocidad: ${s.exceso.maxKmh} km/h`, desde(s.exceso.desde))

  // La del celular: la del rastreador va aparte (alertasRastreador).
  const bateria = s.ultimoLatido?.bateria ?? (esRastreador(s.ultimaPosicion?.dispositivo) ? null : (s.ultimaPosicion?.bateria ?? null))
  if (bateria != null && bateria <= aj.bateriaBajaPct && !s.ultimoLatido?.cargando) add('bateria_baja', bateria <= 10 ? 'grave' : 'atencion', `Batería del celular al ${Math.round(bateria)} %`)
  if (s.fueraDeSecuencia.length) add('fuera_de_secuencia', 'info', `Entregó ${s.fueraDeSecuencia.length === 1 ? 'una parada' : `${s.fueraDeSecuencia.length} paradas`} fuera del orden planificado`)
  if (s.eta) {
    if (s.eta.extraPagaMin > 0) add('extra', 'atencion', `Se proyecta ${fmtMin(s.eta.extraPagaMin)} de extra (fin ${hhmmCorto(s.eta.finMin)})`)
  } else if (p.extraPagaProyectadaMin > 0) add('extra', 'atencion', `Se proyecta ${fmtMin(p.extraPagaProyectadaMin)} de extra (fin ${hhmmCorto(p.finProyectado ?? 0)})`)
}

/**
 * Las del rastreador GPS de la jornada: que no manda nada (apagado, sin batería, sin cobertura), que quedó en el depósito
 * y el camión salió sin él (lo dice la app del chofer: el teléfono se fue y el rastreador siguió mandando desde ahí), y
 * su batería.
 */
function alertasRastreador(d: DatosAlertas, s: ResumenLiviano | null | undefined, ahora: Date, add: Agregar) {
  const r = d.rastreador
  if (!r || r.hasta) return
  const aj = d.ajustes ?? AJUSTES_SEGUIMIENTO
  const t = ahora.getTime()
  const seQuedo = s?.rastreadorSeQuedo
  if (seQuedo && s!.vueltas.some((v) => v.salida != null)) {
    const donde = seQuedo.enDeposito ? 'en el depósito' : 'quieto en un lugar'
    add('rastreador_olvidado', 'grave', `El rastreador ${r.nombre} quedó ${donde} y el camión siguió sin él (la posición sale de la app del chofer)`, new Date(seQuedo.desde))
  } else {
    const callado = rastreadorCallado(r, t, aj)
    if (callado) {
      const texto = callado.nunca
        ? `El rastreador ${r.nombre} no mandó nada desde que se lo asignaron (${haceMin(callado.minutos)}): ¿está prendido?`
        : `El rastreador ${r.nombre} no manda nada ${haceMin(callado.minutos)}: ¿se apagó o se quedó sin batería?`
      add('rastreador_sin_datos', callado.minutos > 30 ? 'grave' : 'atencion', texto, new Date(callado.desde))
    }
  }
  if (r.bateria != null && r.bateria <= aj.bateriaBajaPct && !r.cargando) add('rastreador_bateria', r.bateria <= 10 ? 'grave' : 'atencion', `Batería del rastreador ${r.nombre} al ${Math.round(r.bateria)} %`)
}

export const textoEstado = (e: keyof typeof TEXTO_ESTADO) => TEXTO_ESTADO[e]

function hhmmCorto(min: number): string {
  const t = Math.round(min)
  return `${Math.floor(t / 60)}:${String(((t % 60) + 60) % 60).padStart(2, '0')}`
}
