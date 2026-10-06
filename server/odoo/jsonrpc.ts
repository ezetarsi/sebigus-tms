/**
 * Odoo de verdad por JSON-RPC (/jsonrpc, servicio "object", execute_kw) con el usuario de API.
 *
 * Lectura: los remitos TMS pendientes (no anulados, sin entregar, de los últimos N días) y lo que
 * hace falta para rutearlos. Escritura (sólo con ODOO_ESCRITURA=1): citaciones, hojas de ruta y
 * estados de entrega.
 */
import type { Config } from '../config'
import type { Logger } from '../log'
import { EscritorOdoo, type ResultadoJornada } from './escrituraRpc'
import {
  OdooSinEscritura,
  type CierreParaOdoo,
  type CitacionOdoo,
  type ContactoOdoo,
  type DetalleEntrega,
  type HojaRutaOdoo,
  type JornadaParaOdoo,
  type LecturaOdoo,
  type LineaHojaRutaOdoo,
  type OdooTms,
  type OpcionesLectura,
  type RemitoOdoo,
  type ServicioOdoo,
  type TransportistaOdoo,
  type VehiculoOdoo,
} from './tipos'

type Dominio = unknown[]
type M2o = [number, string] | false

const m2o = (v: unknown): number | null => (Array.isArray(v) ? (v[0] as number) : null)
const nom = (v: unknown): string | null => (Array.isArray(v) ? (v[1] as string) : null)
const txt = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
/**
 * Un importe o unas horas que se cargan a mano en Odoo (servicio, extra, peajes, llegada, lo
 * facturado). Por JSON-RPC Odoo nunca devuelve null: un Float o Monetary vacío llega como 0.0 (y lo
 * vacío de otros tipos como false). Para el TMS "no se cargó" es null, igual que en la foto (que sale
 * por SQL): 0 y false son null. Si no, Costos toma como pago real de $0 lo que nadie cargó.
 */
export const cargado = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : null)
/** Un número donde el 0 sí dice algo: sólo false (vacío) es null. */
const numero = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

const CAMPOS_RENGLON = ['name', 'roadmap_id', 'tms_stock_picking_id', 'partner_id', 'in_ruta', 'direction', 'type_roadmap', 'bulk_defendant', 'bulk_picking', 'is_canceled']
const renglon = (l: Record<string, unknown>): LineaHojaRutaOdoo => ({
  id: l.id as number,
  roadmap_id: m2o(l.roadmap_id)!,
  tms_stock_picking_id: m2o(l.tms_stock_picking_id),
  partner_id: m2o(l.partner_id),
  in_ruta: txt(l.in_ruta),
  direction: txt(l.direction),
  type_roadmap: txt(l.type_roadmap),
  bulk_defendant: (l.bulk_defendant as number) ?? null,
  bulk_picking: (l.bulk_picking as number) ?? null,
  is_canceled: Boolean(l.is_canceled),
  name: txt(l.name),
})

export class OdooJsonRpc implements OdooTms {
  readonly modo = 'jsonrpc' as const
  private uid: number | null = null
  private id = 0
  private escritor: EscritorOdoo

  constructor(
    private config: Config,
    private log: Logger,
    private f: typeof fetch = fetch,
  ) {
    this.escritor = new EscritorOdoo((modelo, metodo, args, kwargs) => this.ejecutar(modelo, metodo, args, kwargs), { hojaPor: config.odoo.hojaPor })
  }

  get escribe(): boolean {
    return this.config.odoo.escritura
  }

  private async rpc<T>(service: string, method: string, args: unknown[]): Promise<T> {
    const r = await this.f(`${this.config.odoo.url}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'call', id: ++this.id, params: { service, method, args } }),
      signal: AbortSignal.timeout(60_000),
    })
    if (!r.ok) throw new Error(`Odoo respondió ${r.status}`)
    const j = (await r.json()) as { result?: T; error?: { message: string; data?: { message?: string } } }
    if (j.error) throw new Error(j.error.data?.message ?? j.error.message)
    return j.result as T
  }

  private async login(): Promise<number> {
    if (this.uid) return this.uid
    const { db, usuario, clave } = this.config.odoo
    const uid = await this.rpc<number | false>('common', 'login', [db, usuario, clave])
    if (!uid) throw new Error('Odoo rechazó el usuario o la clave de API del TMS')
    this.log.info(`Odoo: conectado a ${this.config.odoo.url} (${db}) como ${usuario}`)
    this.uid = uid
    return uid
  }

  async ejecutar<T>(modelo: string, metodo: string, args: unknown[], kwargs: Record<string, unknown> = {}): Promise<T> {
    const uid = await this.login()
    const { db, clave } = this.config.odoo
    return this.rpc<T>('object', 'execute_kw', [db, uid, clave, modelo, metodo, args, kwargs])
  }

  private leerTodo<T = Record<string, unknown>>(modelo: string, dominio: Dominio, campos: string[]): Promise<T[]> {
    return this.ejecutar<T[]>(modelo, 'search_read', [dominio], { fields: campos, context: { active_test: false, lang: 'es_AR' } })
  }

  async leer(opciones: OpcionesLectura = {}): Promise<LecturaOdoo> {
    const desde = new Date(Date.now() - 45 * 86400_000).toISOString().slice(0, 19).replace('T', ' ')
    const camposRemito = [
      'name', 'create_date', 'fecha_entrega', 'fecha_despacho', 'codigo_wms', 'doc_origen', 'partner_id', 'partner_address_id',
      'cantidad_bultos', 'cantidad_lineas', 'carrier_id', 'observaciones', 'estado_digip', 'estado_despacho', 'delivery_state',
      'direccion_entrega', 'contacto_calle', 'contacto_cp', 'contacto_ciudad', 'company_id', 'sale_id', 'amount_totals',
      'tms_roadmap_line_id', 'tms_roadmap_id', 'tms_citation_id',
    ]
    const crudos = await this.leerTodo('tms.stock.picking', [['create_date', '>=', desde]], camposRemito)
    // Los que el TMS todavía tiene abiertos y quedaron fuera de la ventana: se releen por id (si Odoo los anuló, los
    // entregó o los puso en una hoja de ruta, el TMS se entera igual).
    const leidos = new Set(crudos.map((r) => r.id as number))
    const viejos = [...new Set(opciones.remitos ?? [])].filter((id) => !leidos.has(id))
    for (let i = 0; i < viejos.length; i += 500) crudos.push(...(await this.leerTodo('tms.stock.picking', [['id', 'in', viejos.slice(i, i + 500)]], camposRemito)))
    const remitos: RemitoOdoo[] = crudos.map((r) => ({
      id: r.id as number,
      name: r.name as string,
      create_date: txt(r.create_date),
      fecha_entrega: txt(r.fecha_entrega),
      fecha_despacho: txt(r.fecha_despacho),
      codigo_wms: txt(r.codigo_wms),
      doc_origen: txt(r.doc_origen),
      partner_id: m2o(r.partner_id),
      partner_address_id: m2o(r.partner_address_id),
      cantidad_bultos: (r.cantidad_bultos as number) ?? 0,
      cantidad_lineas: (r.cantidad_lineas as number) ?? 0,
      carrier_id: m2o(r.carrier_id),
      observaciones: txt(r.observaciones),
      estado_digip: txt(r.estado_digip),
      estado_despacho: txt(r.estado_despacho),
      delivery_state: txt(r.delivery_state),
      direccion_entrega: txt(r.direccion_entrega),
      contacto_calle: txt(r.contacto_calle),
      contacto_cp: txt(r.contacto_cp),
      contacto_ciudad: txt(r.contacto_ciudad),
      company_id: m2o(r.company_id),
      sale_id: m2o(r.sale_id),
      sale_name: nom(r.sale_id as M2o),
      amount_totals: cargado(r.amount_totals),
      tms_roadmap_line_id: m2o(r.tms_roadmap_line_id),
      tms_roadmap_id: m2o(r.tms_roadmap_id),
      tms_citation_id: m2o(r.tms_citation_id),
    }))

    const transportistasCrudos = await this.leerTodo('tms.transportista', [], ['partner_id'])
    const transportistas: TransportistaOdoo[] = transportistasCrudos.map((t) => ({ id: t.id as number, partner_id: m2o(t.partner_id)! }))
    const idsContacto = new Set<number>()
    for (const r of remitos) for (const id of [r.partner_id, r.partner_address_id]) if (id) idsContacto.add(id)
    for (const t of transportistas) if (t.partner_id) idsContacto.add(t.partner_id)
    const contactosCrudos = idsContacto.size
      ? await this.leerTodo('res.partner', [['id', 'in', [...idsContacto]]], [
          'name', 'complete_name', 'parent_id', 'type', 'is_company', 'street', 'street2', 'city', 'zip', 'state_id',
          'partner_latitude', 'partner_longitude', 'phone', 'vat', 'industry_id', 'transportista_id',
        ])
      : []
    const contactos: ContactoOdoo[] = contactosCrudos.map((c) => ({
      id: c.id as number,
      name: txt(c.name),
      display_name: txt(c.complete_name) ?? txt(c.name),
      parent_id: m2o(c.parent_id),
      type: txt(c.type),
      is_company: Boolean(c.is_company),
      street: txt(c.street),
      street2: txt(c.street2),
      city: txt(c.city),
      zip: txt(c.zip),
      state: nom(c.state_id),
      lat: (c.partner_latitude as number) || null,
      lng: (c.partner_longitude as number) || null,
      phone: txt(c.phone),
      vat: txt(c.vat),
      industry_id: m2o(c.industry_id),
      transportista_id: m2o(c.transportista_id),
    }))

    const vehiculosCrudos = await this.leerTodo('tms.transport', [], ['name', 'patente_trc', 'patente_semi', 'active', 'transport_type_id', 'transportista_id', 'weight_capacity_limit', 'package_limit'])
    const vehiculos: VehiculoOdoo[] = vehiculosCrudos.map((v) => ({
      id: v.id as number,
      name: v.name as string,
      patente_trc: txt(v.patente_trc),
      patente_semi: txt(v.patente_semi),
      active: Boolean(v.active),
      transport_type_id: m2o(v.transport_type_id),
      tipo: nom(v.transport_type_id),
      transportista_id: m2o(v.transportista_id),
      weight_capacity_limit: (v.weight_capacity_limit as number) ?? null,
      package_limit: (v.package_limit as number) ?? null,
    }))
    const servicios = (await this.leerTodo('tms.service', [], ['name', 'code', 'active'])) as unknown as ServicioOdoo[]
    const citacionesCrudas = await this.leerTodo('tms.citation', [['date', '>=', desde.slice(0, 10)]], [
      'name', 'date', 'empresa_id', 'transport_id', 'service_id', 'area', 'hour_citation', 'hour_arrival', 'extra_hours',
      'tolls_quantity', 'amount_service', 'amount_extra_hours', 'tolls_amount', 'amount_total', 'state', 'observations',
    ])
    const citaciones: CitacionOdoo[] = citacionesCrudas.map((c) => ({
      id: c.id as number,
      name: c.name as string,
      date: c.date as string,
      empresa_id: m2o(c.empresa_id),
      transport_id: m2o(c.transport_id),
      service_id: m2o(c.service_id),
      area: txt(c.area),
      hour_citation: numero(c.hour_citation),
      // Lo que se carga a mano al despachar: vacío (0.0 / false por RPC) es null, como en la foto.
      hour_arrival: cargado(c.hour_arrival),
      extra_hours: cargado(c.extra_hours),
      tolls_quantity: cargado(c.tolls_quantity),
      amount_service: cargado(c.amount_service),
      amount_extra_hours: cargado(c.amount_extra_hours),
      tolls_amount: cargado(c.tolls_amount),
      amount_total: cargado(c.amount_total),
      state: txt(c.state),
      observations: txt(c.observations),
    }))
    const { hojasRuta, lineasHojaRuta } = await this.leerHojasRuta(citaciones.map((c) => c.id))
    // El renglón de cada remito que está en una hoja de ruta (la sincronización mira si lo escribió el TMS): los de
    // citaciones más viejas que la ventana se leen aparte, por id. Van al final: no son de ninguna hoja leída.
    const leidas = new Set(lineasHojaRuta.map((x) => x.id))
    const faltan = [...new Set(remitos.map((r) => r.tms_roadmap_line_id).filter((id): id is number => id != null && !leidas.has(id)))]
    for (let i = 0; i < faltan.length; i += 500) {
      lineasHojaRuta.push(...(await this.leerTodo('tms.roadmap.line', [['id', 'in', faltan.slice(i, i + 500)]], CAMPOS_RENGLON)).map(renglon))
    }
    return { momento: new Date().toISOString(), remitos, contactos, transportistas, vehiculos, servicios, citaciones, hojasRuta, lineasHojaRuta }
  }

  /** Las hojas de ruta de esas citaciones y sus renglones (para costos: qué llevó cada camión). */
  private async leerHojasRuta(citacionIds: number[]): Promise<{ hojasRuta: HojaRutaOdoo[]; lineasHojaRuta: LineaHojaRutaOdoo[] }> {
    if (!citacionIds.length) return { hojasRuta: [], lineasHojaRuta: [] }
    const hojasCrudas = await this.leerTodo('tms.roadmap', [['citation_id', 'in', citacionIds]], [
      'name', 'date', 'transport_id', 'citation_id', 'area', 'state', 'in_ruta', 'assistants', 'observations',
    ])
    const hojasRuta: HojaRutaOdoo[] = hojasCrudas.map((h) => ({
      id: h.id as number,
      name: h.name as string,
      date: txt(h.date),
      transport_id: m2o(h.transport_id),
      citation_id: m2o(h.citation_id),
      area: txt(h.area),
      state: txt(h.state),
      in_ruta: txt(h.in_ruta),
      assistants: (h.assistants as number) ?? null,
      observations: txt(h.observations),
    }))
    if (!hojasRuta.length) return { hojasRuta, lineasHojaRuta: [] }
    const lineasCrudas = await this.leerTodo('tms.roadmap.line', [['roadmap_id', 'in', hojasRuta.map((h) => h.id)]], CAMPOS_RENGLON)
    return { hojasRuta, lineasHojaRuta: lineasCrudas.map(renglon) }
  }

  async escribirJornada(j: JornadaParaOdoo): Promise<ResultadoJornada> {
    if (!this.escribe) throw new OdooSinEscritura()
    return this.escritor.escribirJornada(j)
  }

  async marcarEntrega(remitoOdooId: number, estado: 'delivered' | 'returned' | 'no', cuando: Date, detalle?: DetalleEntrega): Promise<void> {
    if (!this.escribe) throw new OdooSinEscritura()
    return this.escritor.marcarEntrega(remitoOdooId, estado, cuando, detalle)
  }

  async cerrarCitacion(c: CierreParaOdoo): Promise<void> {
    if (!this.escribe) throw new OdooSinEscritura()
    return this.escritor.cerrarCitacion(c)
  }

  async cancelarCitacion(citacionId: number): Promise<void> {
    if (!this.escribe) throw new OdooSinEscritura()
    return this.escritor.cancelarCitacion(citacionId)
  }
}
