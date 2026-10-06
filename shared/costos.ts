/**
 * Costos: los tipos que comparten el servidor (server/costos) y la pantalla (src/pages/costos).
 *
 * Una jornada es un vehículo citado un día. Puede venir del TMS (planificada acá, con su plan) o de
 * Odoo (una citación histórica importada, sólo para medir: no tiene paradas con hora).
 */

export type Area = 'pg' | 'gc' | 'millan' | 'other'

export const AREAS: Record<Area, string> = {
  pg: 'Pedidos generales',
  gc: 'Grandes cadenas',
  millan: 'Millán',
  other: 'Otro',
}

/** Qué tan firme es un dato: lo que dice Odoo, lo que calculamos con la regla o lo que no sabemos. */
export type Fuente = 'real' | 'plan' | 'estimado' | 'sin_dato'

export type NivelAviso = 'dudoso' | 'estimado' | 'info'

/** Algo raro o estimado en los datos de una jornada: se muestra, no se esconde. */
export type AvisoDato = { nivel: NivelAviso; codigo: string; texto: string }

/** Una parada de una jornada de Odoo ubicada en el mapa (para el detalle). */
export type PuntoParada = {
  vuelta: number
  direccion: string
  lat: number
  lng: number
  /** Parece mal ubicada: queda lejos del recorrido de la jornada (una calle homónima, por ejemplo). No cuenta para el regreso. */
  dudoso?: boolean
}

/** El regreso al depósito estimado con la matriz (las citaciones de Odoo no tienen el orden de las paradas). */
export type RegresoEstimado = {
  /** Depósito con el que se calculó (si se mueve, se recalcula). */
  deposito?: { lat: number; lng: number }
  calculado: string
  /** Direcciones + depósito + motor con los que se calculó: si cambia algo, se recalcula. */
  firma?: string
  /** Las paradas que se pudieron ubicar (todas las vueltas). */
  paradas?: PuntoParada[]
} & (
  | {
      /** Minutos de manejo del promedio de las paradas de la última vuelta hasta el depósito (con tráfico). */
      medioMin: number
      minMin: number
      maxMin: number
      /** Paradas de la última vuelta con punto en el mapa (sin las que parecen mal ubicadas) / total. */
      conPunto: number
      /** Paradas de la última vuelta que se dejaron afuera porque parecen mal ubicadas. */
      dudosas?: number
      total: number
      motor: string
    }
  | { sinDato: string }
)

/** Lo que dijo Odoo de la citación (tms.citation), tal cual, más lo que encontramos al importarla. */
export type DatosCitacionOdoo = {
  nombre: string
  estado: string | null
  area: Area
  servicioOdooId: number | null
  empresaOdooId: number | null
  /** Horas como las guarda Odoo (7.5 = 7:30). */
  horaCitacion: number | null
  horaLlegada: number | null
  horasExtra: number | null
  importeServicio: number | null
  importeExtra: number | null
  importePeajes: number | null
  importeTotal: number | null
  peajesCantidad: number | null
  observaciones: string | null
  /** La hora de llegada es la que Odoo pone por defecto (14:00) y no hay extra: no se cargó la real. */
  llegadaPorDefecto: boolean
  /**
   * El % del servicio que valía la hora extra cuando se importó la citación por primera vez (el del vehículo o el
   * general de ese momento). Queda congelado: cambiar la tarifa en Flota no reescribe lo que ya pasó.
   */
  pctHoraExtra?: number
  avisos: AvisoDato[]
  /**
   * Jornadas del TMS: el fin real (ISO) que puso la importación con la hora de llegada de la citación.
   * Mientras el fin siga siendo ése, lo sigue corrigiendo Odoo; si lo cambia el chofer o el analista, no.
   */
  finImportado?: string | null
  /** Se completa en segundo plano (geocodificación + matriz). */
  regreso?: RegresoEstimado
}

// ───────────────────────────── Indicadores ─────────────────────────────

/** El regreso al depósito al final del día: lo que se pagó (Odoo, o TMS con fin en el depósito) o lo que ya no se paga. */
export type RegresoJornada = {
  min: number
  fuente: 'estimado' | 'plan' | 'real'
  /** true = se pagó (volvió al depósito); false = se liberó en la última entrega y no se pagó. */
  pagado: boolean
  /** Rango del estimado (las citaciones de Odoo no dicen cuál fue la última parada). */
  rango?: [number, number]
}

/** Una jornada con todo lo que costó y lo que hizo. */
export type FilaCosto = {
  id: number
  fecha: string
  origen: 'tms' | 'odoo'
  estado: string
  /** Número de la citación de Odoo (CT/00033), si tiene. */
  citacion: string | null
  area: Area
  vehiculoId: number
  vehiculo: string
  patente: string | null
  color: string
  esRetiro: boolean
  transportistaId: number | null
  transportista: string
  /** Minutos del día (420 = 7:00). */
  inicioMin: number
  /** Cuándo se liberó (real) o, si no hay real, cuándo se liberaría según el plan. null = no se sabe. */
  finMin: number | null
  finFuente: Fuente
  pagasMin: number
  /** Tiempo pago de verdad: de la citación al fin. null = no se sabe. */
  pagoMin: number | null
  /** Extra trabajada y la que se paga (redondeada según la regla). */
  extraMin: number
  extraPagaMin: number
  servicio: number
  servicioFuente: Fuente
  extra: number
  extraFuente: Fuente
  peajes: number
  /** Gastos cargados a la jornada (combustible, estacionamiento, Uber real…), sin peajes. */
  otros: number
  /** Uber/remis del operario cuando se libera en la última entrega (estimado o real). */
  regresoOperario: number
  total: number
  /** Bultos entregados (pickeados) y los que pedían los remitos (demandados). */
  bultos: number
  bultosDemandados: number
  /** Destinos visitados (una dirección por vuelta). */
  paradas: number
  /** Remitos (entregas) que llevó. */
  remitos: number
  vueltas: number
  /** Lo facturado en los remitos que llevó. null = Odoo no trae el importe. */
  importe: number | null
  remitosConImporte: number
  /**
   * La parte del costo que corresponde a los remitos con lo facturado (el total prorrateado por
   * remitos): el numerador del % logístico, sobre el mismo conjunto que `importe`. null = sin importe.
   */
  costoFacturado: number | null
  /** costoFacturado / importe. null = sin importe. */
  pctLogistico: number | null
  /** % del tiempo pago que fue productivo según el plan (sólo jornadas del TMS). */
  productividad: number | null
  regreso: RegresoJornada | null
  regresoSinDato: string | null
  /**
   * Plata del regreso: en las del TMS que terminan en la última entrega es lo que ya no se pagó; en
   * las de Odoo (que volvían al depósito) es lo que se hubiera ahorrado.
   */
  ahorro: { valorRegreso: number; extra: number; uber: number; neto: number; potencial: boolean }
  plan: { finMin: number; pagoMin: number; extraPagaMin: number; costo: number; bultos: number; paradas: number; productividad: number } | null
  /** Real − plan (minutos y pesos). Positivo = tardó o costó más de lo planeado. */
  desvio: { finMin: number | null; costo: number } | null
  avisos: AvisoDato[]
}

export type Totales = {
  jornadas: number
  /** Días con al menos una jornada. */
  dias: number
  vehiculos: number
  servicio: number
  extra: number
  /** Parte de `extra` que es estimada con la regla (Odoo no tenía el importe). */
  extraEstimada: number
  peajes: number
  otros: number
  regresoOperario: number
  total: number
  /** Horas pagas: las horas del servicio más la extra que se paga. */
  horasPagasMin: number
  extraMin: number
  extraPagaMin: number
  jornadasConExtra: number
  /** Jornadas con el fin conocido (para las horas y la extra). */
  jornadasConFin: number
  bultos: number
  bultosDemandados: number
  paradas: number
  remitos: number
  importe: number | null
  remitosConImporte: number
  costoPorBulto: number | null
  costoPorParada: number | null
  costoPorRemito: number | null
  /**
   * Costo / facturado sobre los mismos remitos: el costo de cada jornada se prorratea por los remitos
   * que tienen lo facturado (remitosConImporte de `remitos`). null = sin dato.
   */
  pctLogistico: number | null
  /** Extra / total. */
  pctExtra: number | null
  bultosPorHora: number | null
  paradasPorHora: number | null
  productividadPlan: number | null
  regreso: {
    pagadoMin: number
    pagadoValor: number
    /** Extra que se hubiera evitado si esas jornadas terminaban en la última entrega. */
    extraEvitable: number
    jornadasPagadas: number
    ahorradoMin: number
    ahorradoValor: number
    extraEvitada: number
    uber: number
    jornadasAhorro: number
    sinDato: number
  }
  avisos: Record<NivelAviso, number>
}

/** Un día de la curva: el costo partido (servicio, extra y el resto) y lo que se llevó. */
export type PuntoSerie = { fecha: string; total: number; servicio: number; extra: number; otros: number; bultos: number; paradas: number; jornadas: number }

export type Agrupacion = 'dia' | 'semana' | 'mes' | 'transportista' | 'vehiculo' | 'area'

export type Grupo = Totales & { clave: string; nombre: string; color?: string; desde?: string; hasta?: string }

export type ResumenCostos = {
  desde: string
  hasta: string
  filtros: { areas: Area[]; retiros: boolean }
  totales: Totales
  /** Un punto por día del rango (también los vacíos). */
  serie: PuntoSerie[]
  porTransportista: Grupo[]
  porVehiculo: Grupo[]
  porArea: Grupo[]
  grupos?: Grupo[]
  jornadas: FilaCosto[]
  /** Retiros que quedaron afuera (si no se incluyen). */
  retirosExcluidos: { jornadas: number; bultos: number; total: number }
  parametros: { pagasMin: number; pctHoraExtra: number; costoServicio: number }
}

// ───────────────────────────── Temporadas ─────────────────────────────

/** Las temporadas de Sebigus (como en el tablero de Odoo): DDN de febrero a agosto, DIC de septiembre a enero. */
export const TEMPORADAS = [
  { id: 'ddn', etiqueta: 'DDN', nombre: 'Día del Niño', desde: 2, hasta: 8 },
  { id: 'dic', etiqueta: 'DIC', nombre: 'Navidad', desde: 9, hasta: 1 },
] as const

/** La temporada en curso o, fuera de ella, la última que terminó: [desde, hasta] en ISO. */
export function rangoTemporada(id: 'ddn' | 'dic', hoy: string): [string, string] {
  const t = TEMPORADAS.find((x) => x.id === id)!
  const [y, m] = hoy.split('-').map(Number)
  // Si este año ya empezó, es la de este año (en curso o terminada); si no, la del anterior.
  const anio = m >= t.desde ? y : y - 1
  const anioFin = t.hasta < t.desde ? anio + 1 : anio
  const ultimo = new Date(Date.UTC(anioFin, t.hasta, 0)).getUTCDate()
  return [`${anio}-${String(t.desde).padStart(2, '0')}-01`, `${anioFin}-${String(t.hasta).padStart(2, '0')}-${String(ultimo).padStart(2, '0')}`]
}

/** Lunes de la semana de una fecha ISO. */
export function lunesDe(fecha: string): string {
  const [y, m, d] = fecha.split('-').map(Number)
  const f = new Date(Date.UTC(y, m - 1, d))
  const dia = (f.getUTCDay() + 6) % 7
  f.setUTCDate(f.getUTCDate() - dia)
  return f.toISOString().slice(0, 10)
}

export function sumarDias(fecha: string, n: number): string {
  const [y, m, d] = fecha.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
