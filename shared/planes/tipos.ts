/**
 * Contrato de la API del planificador (/api/planes/:fecha…). Lo comparten el servidor
 * (server/planes) y la pantalla Planificar (src/pages/planificar).
 *
 * La unidad que se asigna es el DESTINO: un punto de entrega con todos sus remitos pendientes es una
 * sola parada. En la asignación, cada parada se identifica por su `destinoId`.
 */
import type { FinModo, FranjaTrafico, JornadaOpt, JornadaPlan, RedondeoExtra, Ventana } from '../optimizador/tipos'
import type { FueraDelMapa, TipoEntrega } from '../alcance'

export type EstadoPlan = 'borrador' | 'confirmado' | 'en_curso' | 'cerrado'
export type EstadoJornada = 'borrador' | 'confirmada' | 'en_curso' | 'terminada' | 'cancelada'

/** Lo de Configuración que la pantalla necesita para calcular en vivo. */
export type ParametrosPlan = {
  inicioMin: number
  pagasMin: number
  extraMaxMin: number
  capacidadBultos: number
  costoServicio: number
  pctHoraExtra: number
  vueltasMax: number
  trafico: FranjaTrafico[]
  optimizarMs: number
}

export type DestinoPlan = {
  id: number
  nombre: string
  direccion: string
  localidad: string | null
  lat: number | null
  lng: number | null
  esExpreso: boolean
  geoRevisar: boolean
  geoPrecision: string | null
  ventanas: Ventana[]
  requiere: string[]
  telefono: string | null
  notas: string | null
  /** Minutos de atención que se usan para el cálculo (el fijado, el aprendido o el estimado). */
  atencionMin: number
  /** Suma de sus remitos en este plan (los de su parada o, si no está asignado, los pendientes). */
  bultos: number
  kg: number
  remitos: number
  importe: number
  /** Fecha de carga más vieja de sus remitos (ISO), para priorizar lo que espera hace más. */
  cargaMasVieja: string | null
  /** Fecha de carga más nueva (ISO), para el filtro de "últimos días". */
  cargaMasNueva: string | null
  /** 1 normal, 2 importante, 3 urgente (por antigüedad, por el remito o porque no se entregó). */
  prioridad: 1 | 2 | 3
  /** Remitos que salieron otro día y no se entregaron (vuelven a ofrecerse). */
  noEntregados: number
  /** El punto cae fuera de la zona de reparto (sólo puede estar en el mapa si ya estaba en una parada). */
  fueraDeZona: boolean
  /** Tipos de entrega de sus remitos (reparto propio, expreso, sin transportista). */
  tipos: TipoEntrega[]
}

/** Un destino con remitos que NO entran al mapa (retiros o fuera de la zona de reparto), con el motivo. */
export type DestinoFueraDelMapa = {
  motivo: FueraDelMapa
  destino: {
    id: number
    nombre: string
    direccion: string
    localidad: string | null
    lat: number | null
    lng: number | null
    esExpreso: boolean
    geoRevisar: boolean
    geoFuente: string | null
  }
  remitos: number
  bultos: number
  cargaMasVieja: string | null
  cargaMasNueva: string | null
  pedidos: { id: number; nombre: string; clienteNombre: string; bultos: number; tipoEntrega: TipoEntrega; transportista: string | null; fechaCarga: string | null }[]
}

export type PedidoPlan = {
  id: number
  nombre: string
  destinoId: number
  bultos: number
  kg: number | null
  clienteNombre: string
  expreso: string | null
  fechaCarga: string | null
  venta: string | null
  codigoWms: string | null
  estadoWms: string | null
  estadoOdoo: string | null
  importe: number | null
  observaciones: string | null
  paradaId: number | null
  /** 'pendiente', 'planificado' o 'no_entregado' (salió otro día y no se pudo entregar). */
  estado: string
  /** Quién lo lleva según el transportista del remito en Odoo. */
  tipoEntrega: TipoEntrega
  /** Si es un reintento: cuándo salió y por qué no se entregó. */
  noEntregado: { fecha: string | null; motivo: string | null; nota: string | null } | null
}

export type ParadaDia = {
  id: number
  jornadaId: number
  destinoId: number
  vuelta: number
  orden: number
  fija: boolean
  ordenFijo: boolean
  etaLlegada: number | null
  etaSalida: number | null
  estado: string
}

export type JornadaDia = {
  id: number
  color: string
  estado: EstadoJornada
  codigo: string | null
  odooCitacionId: number | null
  origen: 'tms' | 'odoo'
  vehiculo: { id: number; nombre: string; patente: string | null; tipo: string | null }
  transportista: { id: number; nombre: string } | null
  choferNombre: string | null
  choferTelefono: string | null
  notas: string | null
  inicioMin: number
  cargaMin: number
  cargaMinPorBulto: number
  pagasMin: number
  extraMaxMin: number
  vueltasMax: number
  finModo: FinModo
  capacidadBultos: number | null
  capacidadKg: number | null
  costoServicio: number
  costoHoraExtra: number
  redondeo: RedondeoExtra
  costoRegresoOperario: number
  costoKm: number
  /** La jornada como la entiende el optimizador (lo que usa evaluarJornada en la web y en el servidor). */
  opt: JornadaOpt
  /** Cómo quedó según lo último guardado (los id de las paradas son los de la tabla paradas). */
  plan: JornadaPlan | null
  /** El rastreador GPS que lleva (se elige al cargar en el depósito: Flota › Rastreadores). */
  rastreador?: { id: number; nombre: string; desde: string } | null
}

/**
 * Una citación histórica de Odoo de esa fecha (la importa Costos como jornada de origen Odoo): se
 * muestra sólo como referencia, atenuada y sin editar.
 */
export type JornadaReferencia = {
  id: number
  vehiculo: string
  patente: string | null
  transportista: string | null
  odooCitacionId: number | null
  inicioMin: number
  /** Hora real de llegada/liberación según Odoo, si la hay. */
  finMin: number | null
  /** Lo que se pagó (servicio + extra), si se sabe. */
  costo: number | null
}

export type VehiculoDisponible = {
  id: number
  nombre: string
  patente: string | null
  tipo: string | null
  capacidadBultos: number | null
  transportista: string | null
  /** Ya tiene jornada en este plan. */
  enPlan: boolean
}

export type PlanDia = {
  plan: {
    id: number
    fecha: string
    estado: EstadoPlan
    version: number
    confirmado: string | null
    confirmadoPor: string | null
    /** El día sólo tenía la historia de Odoo (plan creado por la importación): se planifica como borrador. */
    historico: boolean
  }
  deposito: { id: number; nombre: string; direccion: string; lat: number; lng: number }
  parametros: ParametrosPlan
  /** Jornadas del TMS (origen 'tms'). */
  jornadas: JornadaDia[]
  /** Citaciones de Odoo de esa fecha, sólo para mirar. */
  referencia: JornadaReferencia[]
  paradas: ParadaDia[]
  /** Todos los destinos del plan: los asignados y los que tienen remitos pendientes. */
  destinos: DestinoPlan[]
  pedidos: PedidoPlan[]
  /** Lo pendiente que no entra al mapa (retiros y fuera de la zona de reparto): se muestra aparte. */
  fueraDelMapa: DestinoFueraDelMapa[]
  vehiculos: VehiculoDisponible[]
  /** Hay jornadas que ya arrancaron (no se puede volver a borrador). */
  arranco: boolean
}

// ───────────────────────────── Asignación ─────────────────────────────

export type ItemAsignacion = { destinoId: number; fija?: boolean; ordenFijo?: boolean }
export type AsignacionJornada = { jornadaId: number; vueltas: ItemAsignacion[][] }

export type GuardarAsignacion = { version: number; jornadas: AsignacionJornada[] }

export type RespuestaAsignacion = {
  version: number
  /** Planes recalculados por el servidor (por jornada). */
  planes: Record<number, JornadaPlan>
  paradas: ParadaDia[]
  /** Destinos que se pidieron pero ya no se pueden planificar (entregados, anulados o sin punto). */
  descartados: number[]
}

// ───────────────────────────── Matriz y geometría ─────────────────────────────

/** Matriz del plan: el nodo 0 es el depósito y `nodos[i]` es el destino del nodo i + 1. */
export type MatrizPlan = {
  nodos: number[]
  duracion: number[][]
  distancia: number[][]
  motor: string
  /** Algún tiempo es una estimación en línea recta porque el mapa vial no respondió: pedirla de nuevo en un rato. */
  estimada?: boolean
}

/** Recorrido por calle de una vuelta (clave = claveVuelta). */
export type GeometriaVuelta = { clave: string; coords: [number, number][] }

/** Pedido de dibujo por calle de una secuencia cualquiera (lo que está en pantalla, aunque no se haya guardado). */
export type PedidoGeometria = { destinoIds: number[]; vuelve: boolean }

// ───────────────────────────── Sugerido ─────────────────────────────

export type ModoSugerir = 'completar' | 'reoptimizar' | 'menos' | 'orden'

export type PedidoSugerir = {
  modo: ModoSugerir
  /** Sólo estas jornadas (por defecto, todas las del plan). */
  jornadaIds?: number[]
  /** Sólo estos destinos pendientes (lo que el analista ve con sus filtros). Por defecto, todos. */
  destinoIds?: number[]
  /** La asignación que se ve en pantalla (si no se manda, la guardada). */
  asignacion?: AsignacionJornada[]
}

export type ResumenPlan = {
  camiones: number
  paradas: number
  bultos: number
  metros: number
  /** Minutos que se pagan (8 h o más por camión usado). */
  pagoMin: number
  extraMin: number
  extraPagaMin: number
  costo: number
  productividad: number
  sinAsignar: number
}

export type Propuesta = {
  modo: ModoSugerir
  asignacion: AsignacionJornada[]
  antes: ResumenPlan
  despues: ResumenPlan
  sinAsignar: { destinoId: number; motivo: string }[]
  ms: number
  iteraciones: number
}

// ───────────────────────────── Confirmar y hojas ─────────────────────────────

export type Validacion = { errores: string[]; avisos: string[] }

export type ResultadoConfirmar = {
  version: number
  jornadas: { id: number; codigo: string }[]
  odoo: { escrito: boolean; motivo?: string; detalle?: unknown }
  avisos: string[]
}

export type RemitoHoja = {
  id: number
  nombre: string
  cliente: string
  bultos: number
  expreso: string | null
  venta: string | null
  codigoWms: string | null
  observaciones: string | null
}

export type ParadaHoja = {
  orden: number
  destino: { id: number; nombre: string; direccion: string; localidad: string | null; telefono: string | null; notas: string | null; esExpreso: boolean }
  remitos: RemitoHoja[]
  bultos: number
  ventanas: Ventana[]
  eta: number | null
  etaSalida: number | null
}

export type HojaJornada = {
  tipo: 'ruta' | 'carga'
  fecha: string
  plan: { estado: EstadoPlan }
  jornada: {
    id: number
    color: string
    vehiculo: string
    patente: string | null
    transportista: string | null
    chofer: string | null
    codigo: string | null
    inicioMin: number
    finMin: number | null
    finModo: FinModo
    /** El rastreador GPS que lleva (null = ninguno todavía). */
    rastreador?: string | null
  }
  /** Hay rastreadores GPS dados de alta: la hoja deja dónde anotar cuál lleva si todavía no se eligió. */
  conRastreadores?: boolean
  deposito: { nombre: string; direccion: string }
  /** Con tipo 'carga' las paradas van al revés: lo último que se entrega entra primero. */
  vueltas: { numero: number; salida: number | null; regreso: number | null; bultos: number; paradas: ParadaHoja[] }[]
}
