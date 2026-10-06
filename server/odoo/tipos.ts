/**
 * Lo que el TMS lee y escribe en Odoo (módulo tms_service del repo ettt). Dos implementaciones:
 *  - snapshot.ts: una foto de Producción en JSON (desarrollo, demos, pruebas).
 *  - jsonrpc.ts:  Odoo de verdad por JSON-RPC con el usuario de API.
 *
 * Los nombres de campos son los de Odoo 19 (ver tms_service/models/*.py en ettt).
 */

/** tms.stock.picking: el remito que hay que entregar. */
export type RemitoOdoo = {
  id: number
  name: string
  create_date: string | null
  /** "Fecha de Carga". */
  fecha_entrega: string | null
  fecha_despacho: string | null
  codigo_wms: string | null
  doc_origen: string | null
  partner_id: number | null
  partner_address_id: number | null
  cantidad_bultos: number | null
  cantidad_lineas: number | null
  /** tms.transportista (el expreso que lo lleva al interior, o el reparto). */
  carrier_id: number | null
  observaciones: string | null
  estado_digip: string | null
  /** void | pending | in_preparation | prepared | delivered */
  estado_despacho: string | null
  /** no | delivered | returned */
  delivery_state: string | null
  direccion_entrega: string | null
  contacto_calle: string | null
  contacto_cp: string | null
  contacto_ciudad: string | null
  company_id: number | null
  sale_id: number | null
  sale_name: string | null
  amount_totals: number | null
  tms_roadmap_line_id: number | null
  tms_roadmap_id: number | null
  tms_citation_id: number | null
}

export type ContactoOdoo = {
  id: number
  name: string | null
  display_name: string | null
  parent_id: number | null
  type: string | null
  is_company: boolean | null
  street: string | null
  street2: string | null
  city: string | null
  zip: string | null
  state: string | null
  lat: number | null
  lng: number | null
  phone: string | null
  vat: string | null
  industry_id: number | null
  transportista_id: number | null
}

export type TransportistaOdoo = { id: number; partner_id: number }

export type VehiculoOdoo = {
  id: number
  name: string
  patente_trc: string | null
  patente_semi: string | null
  active: boolean
  transport_type_id: number | null
  tipo: string | null
  transportista_id: number | null
  weight_capacity_limit: number | null
  package_limit: number | null
}

export type CitacionOdoo = {
  id: number
  name: string
  date: string
  empresa_id: number | null
  transport_id: number | null
  service_id: number | null
  area: string | null
  hour_citation: number | null
  hour_arrival: number | null
  extra_hours: number | null
  tolls_quantity: number | null
  amount_service: number | null
  amount_extra_hours: number | null
  tolls_amount: number | null
  amount_total: number | null
  state: string | null
  observations: string | null
}

export type ServicioOdoo = { id: number; name: string; code: string | null; active: boolean }

/** tms.roadmap: la hoja de ruta de una citación (lo que lleva el camión). */
export type HojaRutaOdoo = {
  id: number
  name: string
  date: string | null
  transport_id: number | null
  citation_id: number | null
  area: string | null
  state: string | null
  /** El de la hoja no se recalcula: la vuelta de verdad está en cada renglón. */
  in_ruta: string | null
  assistants: number | null
  observations: string | null
}

/** tms.roadmap.line: una entrega (o retiro) de la hoja de ruta. */
export type LineaHojaRutaOdoo = {
  id: number
  roadmap_id: number
  tms_stock_picking_id: number | null
  partner_id: number | null
  /** Vuelta: '1', '2', '3'… */
  in_ruta: string | null
  direction: string | null
  /** delivery | pickup | samples */
  type_roadmap: string | null
  bulk_defendant: number | null
  bulk_picking: number | null
  is_canceled: boolean | null
  /** Etiqueta del renglón: los que escribe el TMS dicen "TMS" (escrituraRpc.ts, MARCA_RENGLON). */
  name?: string | null
}

export type LecturaOdoo = {
  /** Cuándo se tomó (para la foto, cuándo se extrajo). */
  momento: string
  remitos: RemitoOdoo[]
  contactos: ContactoOdoo[]
  transportistas: TransportistaOdoo[]
  vehiculos: VehiculoOdoo[]
  servicios: ServicioOdoo[]
  citaciones: CitacionOdoo[]
  /** Hojas de ruta de esas citaciones y sus renglones (para los costos por bulto, destino y remito). */
  hojasRuta?: HojaRutaOdoo[]
  lineasHojaRuta?: LineaHojaRutaOdoo[]
}

/** Un remito dentro de una vuelta: un renglón de la hoja de ruta (tms.roadmap.line). */
export type RemitoParaOdoo = {
  /** tms.stock.picking. */
  remitoOdooId: number
  /** Cliente del remito (res.partner): el `partner_id` del renglón. */
  partnerOdooId: number | null
  /** Bultos del remito: `bulk_defendant` (los demandados) del renglón. */
  bultos: number
  /** Dirección de entrega tal como la ve el chofer: `direction` del renglón. */
  direccion?: string | null
}

/**
 * Lo que se manda a Odoo al confirmar un plan: una citación (tms.citation) por jornada y sus hojas
 * de ruta (tms.roadmap) con un renglón por remito; `in_ruta` del renglón = número de vuelta.
 * Ver docs/odoo.md.
 */
export type JornadaParaOdoo = {
  /** YYYY-MM-DD (Buenos Aires). */
  fecha: string
  /** La citación que ya se escribió antes (para actualizarla en vez de crear otra). */
  citacionId: number | null
  /** tms.transportista: la "Empresa" de la citación. */
  transportistaOdooId: number
  /** tms.transport: el "Vehículo". Tipo y patentes se copian de él, como hace el formulario de Odoo. */
  vehiculoOdooId: number
  /** tms.service; null = el de código PG ("PEDIDOS GENERALES"). */
  servicioOdooId: number | null
  area: 'pg' | 'gc' | 'millan' | 'other'
  /** Hora de citación en minutos del día (420 = 7:00). En Odoo va como 7.0. */
  horaCitacion: number
  vueltas: { numero: number; remitos: RemitoParaOdoo[] }[]
  /**
   * Remitos (tms.stock.picking) que ya viajaron en esta jornada (entregados, o anulados con el camión en la calle): no
   * se agregan a la hoja de ruta, pero si ya tienen renglón del TMS en la citación, se deja como está.
   */
  conservar?: number[]
  observaciones?: string | null
  /** Ayudantes (acompañantes del chofer): `assistants` de la hoja de ruta. */
  ayudantes?: number
  /** Deja la citación confirmada (estado "Pendiente", como el botón Confirmar). Por defecto sí. */
  confirmar?: boolean
}

export type ResultadoEscritura = {
  citacionId: number
  /** Número de la citación en Odoo (CT/00042). */
  citacion?: string
  /** Hojas de ruta de la citación que escribió el TMS (sin repetir). */
  hojasRuta: number[]
  /** En qué hoja de ruta quedó cada vuelta. */
  hojaPorVuelta: Record<number, number>
  lineas?: { creadas: number; actualizadas: number; borradas: number }
  /** Cosas para avisarle al analista (un remito que no existe en Odoo, una citación cancelada…). */
  avisos?: string[]
  /** Remitos que en Odoo ya estaban en otra citación (quedan en las dos: lo resuelve una persona). */
  enOtraCitacion?: RemitoEnOtraCitacion[]
}

/** Un remito que el TMS mete en su citación y que en Odoo ya estaba en otra. */
export type RemitoEnOtraCitacion = { remitoOdooId: number; remito: string; citacionId: number; citacion: string }

/** Lo que pasó con un remito (va al chatter del remito en Odoo). */
export type DetalleEntrega = {
  receptor?: string | null
  motivo?: string | null
  nota?: string | null
  bultos?: number | null
}

/** Al terminar la jornada: la hora de llegada (liberación) y las horas extra de la citación. */
export type CierreParaOdoo = {
  citacionId: number
  /** Minuto del día en que se liberó el vehículo: `hour_arrival` (15:29 → 15.4833). */
  horaFin: number
  /** Minutos de extra reales, sin redondear (Odoo guarda las horas extra reales: 29 min → 0.4833). */
  extraMin: number
  peajes?: { cantidad: number; importe: number } | null
  /** Lo que se pagó de verdad, si el analista lo cerró. Si no, Odoo queda como está (se carga a mano). */
  importeServicio?: number | null
  importeExtra?: number | null
  observaciones?: string | null
  /** Pasa la citación a "Despachado" (completed), como el botón Completar Citación. Por defecto sí. */
  completar?: boolean
}

export type OpcionesLectura = {
  /**
   * Remitos (tms.stock.picking) que hay que releer aunque sean más viejos que la ventana de la lectura: los que en
   * el TMS siguen abiertos (pendientes, planificados, no entregados). Si no, un remito viejo queda congelado.
   */
  remitos?: number[]
}

export interface OdooTms {
  /** 'demo': el Odoo de mentira del modo demo (server/demo/odooDemo.ts), que nunca sale de la memoria. */
  readonly modo: 'apagado' | 'snapshot' | 'jsonrpc' | 'demo'
  /** Puede escribir (la escritura está prendida y el modo lo permite). */
  readonly escribe: boolean
  /** Remitos pendientes de entrega y todo lo que hace falta para rutearlos. */
  leer(opciones?: OpcionesLectura): Promise<LecturaOdoo>
  /** Crea o actualiza la citación y sus hojas de ruta. Idempotente. */
  escribirJornada(j: JornadaParaOdoo): Promise<ResultadoEscritura>
  /** Marca la entrega de un remito (delivery_state) y deja la constancia en su chatter. */
  marcarEntrega(remitoOdooId: number, estado: 'delivered' | 'returned' | 'no', cuando: Date, detalle?: DetalleEntrega): Promise<void>
  /** Cierra la citación con la hora real de llegada/liberación y las horas extra. */
  cerrarCitacion(c: CierreParaOdoo): Promise<void>
  /**
   * La jornada se canceló en el TMS: suelta sus remitos (borra los renglones) y cancela la citación.
   * Opcional para que los dobles de prueba de otros módulos no tengan que implementarlo.
   */
  cancelarCitacion?(citacionId: number): Promise<void>
}

export class OdooSinEscritura extends Error {
  constructor() {
    super('La escritura en Odoo está apagada: allá no se creó ni se cambió nada (la prende quien administra el servidor).')
  }
}
