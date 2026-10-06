/**
 * Para los tests de costos: una base PGlite en memoria con las migraciones aplicadas, y una lectura
 * de Odoo chiquita armada a mano (dos días, tres citaciones, sus hojas de ruta y renglones).
 */
import fs from 'node:fs'
import { eq } from 'drizzle-orm'
import { openDatabase, type Database, type Executor } from '../db/client'
import { jornadas, planes, vehiculos, type EstadoJornada } from '../db/schema'
import type { LecturaOdoo } from '../odoo/tipos'
import { PARAMETROS_POR_DEFECTO } from '../parametros'

export async function baseDePrueba(): Promise<Database> {
  return openDatabase({ pgliteDir: null })
}

export const FOTO_ODOO = 'C:/tms/data/snapshot-odoo.json'

/** La foto de Producción, si está en esta PC (fuera de git). */
export function leerFoto(): LecturaOdoo | null {
  if (!fs.existsSync(FOTO_ODOO)) return null
  const f = JSON.parse(fs.readFileSync(FOTO_ODOO, 'utf8'))
  return {
    momento: f.extraido,
    remitos: f.pickings,
    contactos: f.partners,
    transportistas: f.transportistas,
    vehiculos: f.vehiculos,
    servicios: f.servicios,
    citaciones: f.citaciones,
    hojasRuta: f.hojas_ruta,
    lineasHojaRuta: f.hojas_ruta_lineas,
  }
}

const citacion = (o: Partial<LecturaOdoo['citaciones'][number]> & { id: number; name: string; date: string; transport_id: number }): LecturaOdoo['citaciones'][number] => ({
  empresa_id: 9,
  service_id: 10,
  area: 'pg',
  hour_citation: 7,
  hour_arrival: 14,
  extra_hours: null,
  tolls_quantity: null,
  amount_service: 600_000,
  amount_extra_hours: null,
  tolls_amount: null,
  amount_total: 600_000,
  state: 'completed',
  observations: null,
  ...o,
})

const linea = (id: number, roadmap_id: number, o: Partial<NonNullable<LecturaOdoo['lineasHojaRuta']>[number]> = {}): NonNullable<LecturaOdoo['lineasHojaRuta']>[number] => ({
  id,
  roadmap_id,
  tms_stock_picking_id: null,
  partner_id: 500 + id,
  in_ruta: '1',
  direction: `CALLE ${id} 100, CABA`,
  type_roadmap: 'delivery',
  bulk_defendant: 10,
  bulk_picking: 10,
  is_canceled: false,
  ...o,
})

/**
 * Día 1 (2026-09-01): el camión 1 (citación 101) vuelve 16:30 con 1,5 h de extra sin importe; el
 * camión 2 (102) vuelve 15:20 con la extra cargada ($ 60.000 = 1 h × 10 % de $ 600.000).
 * Día 2 (2026-09-02): el camión 1 (103) con 36 h de extra (error de carga: llegó 15:00) y un peaje.
 * Una citación cancelada (104) no cuenta.
 */
export function lecturaChica(): LecturaOdoo {
  return {
    momento: '2026-09-03T12:00:00Z',
    remitos: [
      {
        id: 7001, name: 'REM/7001', create_date: '2026-08-31 10:00:00', fecha_entrega: null, fecha_despacho: null, codigo_wms: null, doc_origen: null,
        partner_id: 501, partner_address_id: null, cantidad_bultos: 10, cantidad_lineas: 3, carrier_id: null, observaciones: null, estado_digip: null,
        estado_despacho: 'delivered', delivery_state: 'delivered', direccion_entrega: 'CALLE 1 100, CABA', contacto_calle: null, contacto_cp: null,
        contacto_ciudad: null, company_id: 1, sale_id: null, sale_name: null, amount_totals: 1_000_000, tms_roadmap_line_id: 1, tms_roadmap_id: 11, tms_citation_id: 101,
      },
    ],
    contactos: [
      { id: 90, name: 'Transportes Uno', display_name: 'Transportes Uno', parent_id: null, type: null, is_company: true, street: null, street2: null, city: null, zip: null, state: null, lat: null, lng: null, phone: null, vat: null, industry_id: null, transportista_id: null },
      { id: 501, name: 'Cliente Uno', display_name: 'Cliente Uno', parent_id: null, type: null, is_company: true, street: 'CALLE 1 100', street2: null, city: 'CABA', zip: null, state: null, lat: null, lng: null, phone: null, vat: null, industry_id: null, transportista_id: null },
    ],
    transportistas: [{ id: 9, partner_id: 90 }],
    vehiculos: [
      { id: 1, name: 'Camion Uno', patente_trc: 'AA111AA', patente_semi: null, active: true, transport_type_id: null, tipo: null, transportista_id: 9, weight_capacity_limit: null, package_limit: null },
      { id: 2, name: 'Camion Dos', patente_trc: 'BB222BB', patente_semi: null, active: true, transport_type_id: null, tipo: null, transportista_id: 9, weight_capacity_limit: null, package_limit: null },
    ],
    servicios: [{ id: 10, name: 'PEDIDOS GENERALES', code: 'PG', active: true }],
    citaciones: [
      citacion({ id: 101, name: 'CT/101', date: '2026-09-01', transport_id: 1, hour_arrival: 16.5, extra_hours: 1.5 }),
      citacion({ id: 102, name: 'CT/102', date: '2026-09-01', transport_id: 2, hour_arrival: 15 + 20 / 60, extra_hours: 20 / 60, amount_extra_hours: 60_000, amount_total: 660_000 }),
      citacion({ id: 103, name: 'CT/103', date: '2026-09-02', transport_id: 1, hour_arrival: 15, extra_hours: 36, tolls_amount: 5_000, amount_total: 605_000 }),
      citacion({ id: 104, name: 'CT/104', date: '2026-09-02', transport_id: 2, state: 'canceled' }),
    ],
    hojasRuta: [
      { id: 11, name: 'HDR/11', date: '2026-09-01', transport_id: 1, citation_id: 101, area: 'pg', state: 'completed', in_ruta: '1', assistants: 1, observations: null },
      { id: 12, name: 'HDR/12', date: '2026-09-01', transport_id: 2, citation_id: 102, area: 'pg', state: 'completed', in_ruta: '1', assistants: 0, observations: null },
      { id: 13, name: 'HDR/13', date: '2026-09-02', transport_id: 1, citation_id: 103, area: 'pg', state: 'completed', in_ruta: '1', assistants: 0, observations: null },
    ],
    lineasHojaRuta: [
      // Camión 1, día 1: dos vueltas, 3 entregas (una dirección repetida en la misma vuelta) y un retiro.
      linea(1, 11, { tms_stock_picking_id: 7001, bulk_defendant: 12, bulk_picking: 10, direction: 'CALLE 1 100, CABA' }),
      linea(2, 11, { direction: 'CALLE 1 100, CABA', bulk_picking: 5, bulk_defendant: 5 }),
      linea(3, 11, { in_ruta: '2', bulk_picking: 20, bulk_defendant: 25 }),
      linea(4, 11, { type_roadmap: 'pickup', bulk_defendant: 3, bulk_picking: 0 }),
      // Camión 2, día 1: 2 entregas, una cancelada.
      linea(5, 12, { bulk_picking: 40, bulk_defendant: 40 }),
      linea(6, 12, { bulk_picking: 99, bulk_defendant: 99, is_canceled: true }),
      // Camión 1, día 2.
      linea(7, 13, { bulk_picking: 30, bulk_defendant: 30 }),
    ],
  }
}

/** Una jornada planificada en el TMS (en el plan de esa fecha) para el vehículo de Odoo que se pida. */
export async function jornadaTms(
  db: Executor,
  o: { fecha: string; vehiculoOdooId: number; citacion?: number | null; estado?: EstadoJornada; costoServicio?: number },
): Promise<number> {
  await db.insert(planes).values({ fecha: o.fecha, estado: o.estado === 'borrador' ? 'borrador' : 'confirmado' }).onConflictDoNothing({ target: planes.fecha })
  const [plan] = await db.select({ id: planes.id }).from(planes).where(eq(planes.fecha, o.fecha))
  const [v] = await db.select({ id: vehiculos.id }).from(vehiculos).where(eq(vehiculos.odooId, o.vehiculoOdooId))
  const servicio = o.costoServicio ?? 600_000
  const [j] = await db
    .insert(jornadas)
    .values({
      planId: plan.id,
      vehiculoId: v.id,
      odooCitacionId: o.citacion ?? null,
      color: '#df1484',
      redondeo: PARAMETROS_POR_DEFECTO.redondeoExtra,
      costoServicio: servicio,
      costoHoraExtra: servicio / 10,
      estado: o.estado ?? 'confirmada',
      origen: 'tms',
    })
    .returning({ id: jornadas.id })
  return j.id
}
