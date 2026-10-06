/**
 * El Odoo del modo demo: un "mundo" de mentira en memoria (remitos, clientes, transportistas, vehículos, y lo que el
 * TMS le escribe: citaciones, hojas de ruta y entregas) guardado en la misma base de la demo (config 'demo.odoo'),
 * así sobrevive a un reinicio del servidor y se borra con "Reiniciar demo". NUNCA sale de la PC: no tiene red.
 *
 * Imita lo justo de tms_service para que el TMS de la demo funcione como el real: la lectura trae todo el mundo (la
 * sincronización es la misma de siempre, server/odoo/sincronizar.ts) y escribir una jornada deja los remitos en su
 * hoja de ruta con renglones del TMS (MARCA_RENGLON), como en Producción.
 */
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { config } from '../db/schema'
import { MARCA_RENGLON } from '../odoo/escrituraRpc'
import type {
  CierreParaOdoo,
  CitacionOdoo,
  ContactoOdoo,
  DetalleEntrega,
  HojaRutaOdoo,
  JornadaParaOdoo,
  LecturaOdoo,
  LineaHojaRutaOdoo,
  OdooTms,
  OpcionesLectura,
  RemitoOdoo,
  ResultadoEscritura,
  ServicioOdoo,
  TransportistaOdoo,
  VehiculoOdoo,
} from '../odoo/tipos'

export type Punto = { lat: number; lng: number }

export type MundoDemo = {
  version: 1
  proximoId: number
  numeroRemito: number
  remitos: RemitoOdoo[]
  contactos: ContactoOdoo[]
  transportistas: TransportistaOdoo[]
  vehiculos: VehiculoOdoo[]
  servicios: ServicioOdoo[]
  /** Las que "escribió" el TMS de la demo (la lectura no las trae: Costos usa las jornadas del TMS). */
  citaciones: CitacionOdoo[]
  hojas: HojaRutaOdoo[]
  lineas: LineaHojaRutaOdoo[]
  /** El punto de cada dirección de mentira (clave normalizada): lo usa el geocodificador de la demo. */
  puntos: Record<string, Punto>
  /** Lo que el TMS le escribió, para mirarlo (los tests y el panel). */
  escrituras: { tipo: 'jornada' | 'entrega' | 'cierre' | 'cancelacion'; ts: string; datos: unknown }[]
}

export const CLAVE_MUNDO = 'demo.odoo'

export function mundoVacio(): MundoDemo {
  return {
    version: 1,
    proximoId: 1,
    numeroRemito: 1,
    remitos: [],
    contactos: [],
    transportistas: [],
    vehiculos: [],
    servicios: [{ id: 10, name: 'PEDIDOS GENERALES', code: 'PG', active: true }],
    citaciones: [],
    hojas: [],
    lineas: [],
    puntos: {},
    escrituras: [],
  }
}

export class OdooDemo implements OdooTms {
  readonly modo = 'demo' as const
  readonly escribe = true
  private m: MundoDemo = mundoVacio()
  private cola: Promise<unknown> = Promise.resolve()

  constructor(private readonly db: Db) {}

  /** Lee el mundo guardado en la base de la demo (o arranca vacío). */
  async cargar(): Promise<void> {
    const [f] = await this.db.select().from(config).where(eq(config.clave, CLAVE_MUNDO))
    const v = f?.valor as MundoDemo | undefined
    this.m = v?.version === 1 ? { ...mundoVacio(), ...v } : mundoVacio()
  }

  /** El mundo tal como está (sólo para leer). */
  get mundo(): Readonly<MundoDemo> {
    return this.m
  }

  /** Cambia el mundo y lo guarda, de a un cambio por vez. */
  cambiar<T>(fn: (m: MundoDemo) => T): Promise<T> {
    const tarea = this.cola.then(async () => {
      const r = fn(this.m)
      await this.guardar()
      return r
    })
    this.cola = tarea.catch(() => undefined)
    return tarea
  }

  private async guardar(): Promise<void> {
    // Las escrituras son para mirar: se guardan las últimas.
    if (this.m.escrituras.length > 500) this.m.escrituras = this.m.escrituras.slice(-300)
    await this.db
      .insert(config)
      .values({ clave: CLAVE_MUNDO, valor: this.m })
      .onConflictDoUpdate({ target: config.clave, set: { valor: this.m, actualizado: new Date() } })
  }

  nuevoId(m: MundoDemo = this.m): number {
    return m.proximoId++
  }

  /**
   * Como el de verdad: lo abierto (sin entregar) y lo que el TMS pide releer. Lo entregado o devuelto ya no cambia y no
   * se vuelve a mandar (con la historia de la demo, el mundo junta cientos de remitos).
   */
  async leer(opciones: OpcionesLectura = {}): Promise<LecturaOdoo> {
    const m = this.m
    const releer = new Set(opciones.remitos ?? [])
    return {
      momento: new Date().toISOString(),
      remitos: m.remitos.filter((r) => r.delivery_state === 'no' || releer.has(r.id)).map((r) => ({ ...r })),
      contactos: m.contactos.map((c) => ({ ...c })),
      transportistas: m.transportistas.map((t) => ({ ...t })),
      vehiculos: m.vehiculos.map((v) => ({ ...v })),
      servicios: m.servicios.map((s) => ({ ...s })),
      citaciones: [],
      hojasRuta: m.hojas.map((h) => ({ ...h })),
      lineasHojaRuta: m.lineas.map((l) => ({ ...l })),
    }
  }

  /** Una citación por jornada con UNA hoja de ruta (la vuelta va en el renglón), como se trabaja en Producción. */
  escribirJornada(j: JornadaParaOdoo): Promise<ResultadoEscritura> {
    return this.cambiar((m) => {
      let cit = j.citacionId != null ? m.citaciones.find((c) => c.id === j.citacionId) : undefined
      if (!cit) {
        const id = this.nuevoId(m)
        cit = {
          id,
          name: `CT/D${String(id).padStart(5, '0')}`,
          date: j.fecha,
          empresa_id: j.transportistaOdooId,
          transport_id: j.vehiculoOdooId,
          service_id: j.servicioOdooId ?? 10,
          area: j.area,
          hour_citation: j.horaCitacion / 60,
          hour_arrival: null,
          extra_hours: null,
          tolls_quantity: null,
          amount_service: null,
          amount_extra_hours: null,
          tolls_amount: null,
          amount_total: null,
          state: j.confirmar === false ? 'draft' : 'pending',
          observations: j.observaciones ?? null,
        }
        m.citaciones.push(cit)
      } else {
        Object.assign(cit, { date: j.fecha, empresa_id: j.transportistaOdooId, transport_id: j.vehiculoOdooId, hour_citation: j.horaCitacion / 60, state: cit.state === 'canceled' ? 'pending' : cit.state })
      }
      const citacion = cit
      let hoja = m.hojas.find((h) => h.citation_id === citacion.id)
      const conRemitos = j.vueltas.filter((v) => v.remitos.length)
      if (!hoja && conRemitos.length) {
        const id = this.nuevoId(m)
        hoja = { id, name: `HDR/D${String(id).padStart(5, '0')}`, date: j.fecha, transport_id: j.vehiculoOdooId, citation_id: citacion.id, area: j.area, state: 'pending', in_ruta: '1', assistants: j.ayudantes ?? 0, observations: null }
        m.hojas.push(hoja)
      }
      const hojaPorVuelta: Record<number, number> = {}
      let creadas = 0
      let actualizadas = 0
      let borradas = 0
      if (hoja) {
        const h = hoja
        const quedan = new Set<number>()
        for (const v of conRemitos) {
          hojaPorVuelta[v.numero] = h.id
          for (const r of v.remitos) {
            quedan.add(r.remitoOdooId)
            let l = m.lineas.find((x) => x.roadmap_id === h.id && x.tms_stock_picking_id === r.remitoOdooId)
            if (l) {
              Object.assign(l, { in_ruta: String(v.numero), bulk_defendant: r.bultos, direction: r.direccion ?? null, is_canceled: false })
              actualizadas++
            } else {
              l = { id: this.nuevoId(m), roadmap_id: h.id, tms_stock_picking_id: r.remitoOdooId, partner_id: r.partnerOdooId, in_ruta: String(v.numero), direction: r.direccion ?? null, type_roadmap: 'delivery', bulk_defendant: r.bultos, bulk_picking: r.bultos, is_canceled: false, name: MARCA_RENGLON }
              m.lineas.push(l)
              creadas++
            }
            const remito = m.remitos.find((x) => x.id === r.remitoOdooId)
            if (remito) Object.assign(remito, { tms_roadmap_line_id: l.id, tms_roadmap_id: h.id, tms_citation_id: citacion.id })
          }
        }
        for (const id of j.conservar ?? []) quedan.add(id)
        // Lo que ya no va en esta citación: se borra el renglón y el remito queda libre.
        for (const l of m.lineas.filter((x) => x.roadmap_id === h.id && x.name === MARCA_RENGLON && !quedan.has(x.tms_stock_picking_id ?? -1))) {
          this.soltar(m, l)
          borradas++
        }
      }
      m.escrituras.push({ tipo: 'jornada', ts: new Date().toISOString(), datos: { citacion: citacion.name, vehiculo: j.vehiculoOdooId, vueltas: j.vueltas.length } })
      return { citacionId: citacion.id, citacion: citacion.name, hojasRuta: hoja ? [hoja.id] : [], hojaPorVuelta, lineas: { creadas, actualizadas, borradas } }
    })
  }

  private soltar(m: MundoDemo, l: LineaHojaRutaOdoo) {
    m.lineas = m.lineas.filter((x) => x.id !== l.id)
    const remito = m.remitos.find((x) => x.id === l.tms_stock_picking_id)
    if (remito && remito.tms_roadmap_line_id === l.id) Object.assign(remito, { tms_roadmap_line_id: null, tms_roadmap_id: null, tms_citation_id: null })
  }

  marcarEntrega(remitoOdooId: number, estado: 'delivered' | 'returned' | 'no', cuando: Date, detalle?: DetalleEntrega): Promise<void> {
    return this.cambiar((m) => {
      const r = m.remitos.find((x) => x.id === remitoOdooId)
      if (r) {
        r.delivery_state = estado
        if (estado === 'delivered') r.estado_despacho = 'delivered'
      }
      m.escrituras.push({ tipo: 'entrega', ts: cuando.toISOString(), datos: { remito: r?.name ?? remitoOdooId, estado, receptor: detalle?.receptor ?? null } })
    })
  }

  cerrarCitacion(c: CierreParaOdoo): Promise<void> {
    return this.cambiar((m) => {
      const cit = m.citaciones.find((x) => x.id === c.citacionId)
      if (cit) {
        cit.hour_arrival = c.horaFin / 60
        cit.extra_hours = c.extraMin / 60
        if (c.peajes) {
          cit.tolls_quantity = c.peajes.cantidad
          cit.tolls_amount = c.peajes.importe
        }
        if (c.completar !== false) cit.state = 'completed'
      }
      m.escrituras.push({ tipo: 'cierre', ts: new Date().toISOString(), datos: { citacion: cit?.name ?? c.citacionId, horaFin: c.horaFin, extraMin: Math.round(c.extraMin) } })
    })
  }

  cancelarCitacion(citacionId: number): Promise<void> {
    return this.cambiar((m) => {
      const cit = m.citaciones.find((x) => x.id === citacionId)
      if (cit) cit.state = 'canceled'
      for (const h of m.hojas.filter((x) => x.citation_id === citacionId)) {
        h.state = 'canceled'
        for (const l of m.lineas.filter((x) => x.roadmap_id === h.id)) this.soltar(m, l)
      }
      m.escrituras.push({ tipo: 'cancelacion', ts: new Date().toISOString(), datos: { citacion: cit?.name ?? citacionId } })
    })
  }
}
