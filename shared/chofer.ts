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

// ───────────────────────────── Catálogos ─────────────────────────────

export type MotivoNoEntrega = 'cerrado' | 'rechazo' | 'direccion' | 'sin_tiempo' | 'otro'

export const MOTIVOS: { id: MotivoNoEntrega; texto: string; detalle: string }[] = [
  { id: 'cerrado', texto: 'Cerrado', detalle: 'No había nadie para recibir' },
  { id: 'rechazo', texto: 'No lo quisieron recibir', detalle: 'Rechazó la mercadería' },
  { id: 'direccion', texto: 'Dirección incorrecta', detalle: 'No es acá o no existe' },
  { id: 'sin_tiempo', texto: 'No me dio el tiempo', detalle: 'Se terminó la jornada' },
  { id: 'otro', texto: 'Otro motivo', detalle: 'Contalo en la nota' },
]

export const textoMotivo = (m: string | null | undefined) => MOTIVOS.find((x) => x.id === m)?.texto ?? m ?? ''

export type TipoGastoChofer = 'peaje' | 'estacionamiento' | 'combustible' | 'otro'

export const TIPOS_GASTO: { id: TipoGastoChofer; texto: string }[] = [
  { id: 'peaje', texto: 'Peaje' },
  { id: 'estacionamiento', texto: 'Estacionamiento' },
  { id: 'combustible', texto: 'Combustible' },
  { id: 'otro', texto: 'Otro' },
]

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
  conFoto: boolean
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

/** Cada acción lleva un id generado en el dispositivo (idempotencia) y su hora (funciona sin señal). */
export type OpChofer =
  | (Base & { tipo: 'iniciar' })
  | (Base & { tipo: 'llegue'; paradaId: number })
  | (Base & { tipo: 'entregada'; paradaId: number; bultosEntregados?: number | null; receptor?: string | null; nota?: string | null; remitosNoEntregados?: number[] })
  | (Base & { tipo: 'no_entregada'; paradaId: number; motivo: MotivoNoEntrega; nota?: string | null })
  | (Base & { tipo: 'gasto'; gasto: TipoGastoChofer; importe: number; nota?: string | null })
  | (Base & { tipo: 'terminar' })
  | { tipo: 'posiciones'; id: string; ts: number; posiciones: PosicionChofer[] }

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
  }
}

/** Lo que admite foto (va como multipart: `datos` JSON + `foto`). */
export const OPS_CON_FOTO: readonly TipoOp[] = ['entregada', 'no_entregada', 'gasto']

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

/** Metros recorridos según el GPS (ignora puntos imprecisos y saltos imposibles). Las posiciones, ordenadas por hora. */
export function metrosRecorridos(pos: { ts: number; lat: number; lng: number; precision?: number | null }[]): number {
  let total = 0
  let prev: (typeof pos)[number] | null = null
  for (const p of pos) {
    if (p.precision != null && p.precision > 100) continue
    if (prev) {
      const m = metrosEntre(prev, p)
      const seg = Math.max(1, (p.ts - prev.ts) / 1000)
      // Más de 150 km/h es un salto del GPS, no un viaje.
      if (m / seg < 42) total += m
      else continue
    }
    prev = p
  }
  return total
}

// ───────────────────────────── En vivo: proyección y alertas ─────────────────────────────

export type NivelAlerta = 'info' | 'atencion' | 'grave'
export type TipoAlerta = 'atraso' | 'detenido' | 'sin_senal' | 'extra' | 'sin_iniciar' | 'no_entregada'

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

export type UltimaPosicion = { lat: number; lng: number; ts: string; velocidad: number | null; rumbo: number | null; precision: number | null; bateria: number | null }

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
  /** URL de la foto (para usuarios logueados). */
  foto: string | null
}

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
}

const fmtMin = (m: number) => {
  const r = Math.round(m)
  if (r < 60) return `${r} min`
  const h = Math.floor(r / 60)
  const mm = r % 60
  return mm ? `${h} h ${mm} min` : `${h} h`
}

export function calcularAlertas(d: DatosAlertas, ahora: Date): AlertaVivo[] {
  const out: AlertaVivo[] = []
  const add = (tipo: TipoAlerta, nivel: NivelAlerta, texto: string, desde: Date | null = null) =>
    out.push({ clave: `${d.jornadaId}:${tipo}`, jornadaId: d.jornadaId, tipo, nivel, texto, desde: desde?.toISOString() ?? null })
  const p = d.proyeccion
  const ahoraMin = minutoDelPlan(d.fecha, ahora)

  if (d.estado === 'terminada' || d.estado === 'cancelada' || d.estado === 'borrador') return out

  if (d.estado === 'confirmada' && !d.inicioReal) {
    if (ahoraMin - d.inicioMin > UMBRALES.sinIniciarMin) add('sin_iniciar', 'atencion', `Citado a las ${hhmmCorto(d.inicioMin)} y todavía no inició la jornada`)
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

function hhmmCorto(min: number): string {
  const t = Math.round(min)
  return `${Math.floor(t / 60)}:${String(((t % 60) + 60) % 60).padStart(2, '0')}`
}
