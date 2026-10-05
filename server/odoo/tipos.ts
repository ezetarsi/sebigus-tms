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

/** Lo que se manda a Odoo al confirmar un plan: una citación por jornada y una hoja de ruta por vuelta. */
export type JornadaParaOdoo = {
  fecha: string
  citacionId: number | null
  transportistaOdooId: number
  vehiculoOdooId: number
  servicioOdooId: number
  area: 'pg' | 'gc' | 'millan' | 'other'
  horaCitacion: number
  vueltas: { numero: number; remitos: { remitoOdooId: number; partnerOdooId: number | null; bultos: number }[] }[]
  observaciones?: string
}

export type ResultadoEscritura = { citacionId: number; hojasRuta: number[] }

export interface OdooTms {
  readonly modo: 'apagado' | 'snapshot' | 'jsonrpc'
  /** Puede escribir (la escritura está prendida y el modo lo permite). */
  readonly escribe: boolean
  /** Remitos pendientes de entrega y todo lo que hace falta para rutearlos. */
  leer(): Promise<LecturaOdoo>
  /** Crea o actualiza la citación y sus hojas de ruta. */
  escribirJornada(j: JornadaParaOdoo): Promise<ResultadoEscritura>
  /** Marca la entrega de un remito (delivery_state) con su fecha. */
  marcarEntrega(remitoOdooId: number, estado: 'delivered' | 'returned' | 'no', cuando: Date): Promise<void>
  /** Cierra la citación con la hora real de llegada/liberación y las horas extra. */
  cerrarCitacion(citacionId: number, horaFin: number, horasExtra: number): Promise<void>
}

export class OdooSinEscritura extends Error {
  constructor() {
    super('La escritura en Odoo está apagada (ODOO_ESCRITURA=1 la prende).')
  }
}
