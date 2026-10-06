/**
 * aplicarLectura (Odoo → TMS) contra PGlite en memoria: lo que pasa con los remitos que ya están en una parada.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase, type Database } from '../db/client'
import { jornadas, paradas, pedidos, planes, vehiculos } from '../db/schema'
import { aplicarLectura } from './sincronizar'
import type { ContactoOdoo, LecturaOdoo, RemitoOdoo } from './tipos'

let database: Database

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
})
afterAll(async () => {
  await database?.close()
})

function contacto(id: number, name: string, street: string, extra: Partial<ContactoOdoo> = {}): ContactoOdoo {
  return {
    id,
    name,
    display_name: name,
    parent_id: null,
    type: 'contact',
    is_company: true,
    street,
    street2: null,
    city: 'Capital Federal',
    zip: '1044',
    state: null,
    lat: null,
    lng: null,
    phone: null,
    vat: null,
    industry_id: null,
    transportista_id: null,
    ...extra,
  }
}

function remito(id: number, partner: number, direccion: string, extra: Partial<RemitoOdoo> = {}): RemitoOdoo {
  return {
    id,
    name: `RI/${id}`,
    create_date: '2026-10-05 12:00:00',
    fecha_entrega: '2026-10-05 12:00:00',
    fecha_despacho: null,
    codigo_wms: null,
    doc_origen: null,
    partner_id: partner,
    partner_address_id: null,
    cantidad_bultos: 5,
    cantidad_lineas: 1,
    carrier_id: 293,
    observaciones: null,
    estado_digip: null,
    estado_despacho: 'pending',
    delivery_state: 'no',
    direccion_entrega: direccion,
    contacto_calle: null,
    contacto_cp: null,
    contacto_ciudad: null,
    company_id: 1,
    sale_id: null,
    sale_name: null,
    amount_totals: null,
    tms_roadmap_line_id: null,
    tms_roadmap_id: null,
    tms_citation_id: null,
    ...extra,
  }
}

function lectura(remitos: RemitoOdoo[], contactos: ContactoOdoo[]): LecturaOdoo {
  return {
    momento: '2026-10-05T12:00:00Z',
    remitos,
    contactos: [
      ...contactos,
      contacto(5000, 'Reparto Propio', ''),
      contacto(5001, 'EXPRESO OLIVA', 'Av. Sáenz 1200', { city: 'CABA', zip: '1437' }),
    ],
    transportistas: [
      { id: 293, partner_id: 5000 },
      { id: 400, partner_id: 5001 },
    ],
    vehiculos: [],
    servicios: [],
    citaciones: [],
  }
}

const destinoDe = async (odooId: number) => (await database.db.select({ d: pedidos.destinoId }).from(pedidos).where(eq(pedidos.odooId, odooId)))[0].d

describe('remitos que ya están en una parada', () => {
  it('uno que no se entregó ayer sigue a Odoo si le corrigen la dirección (la parada de ayer es historia)', async () => {
    const db = database.db
    const cs = [contacto(3900, 'CASA PARACAS', 'Paracas 253')]
    await aplicarLectura(db, lectura([remito(30, 3900, 'Paracas 253, CABA', { delivery_state: 'returned' })], cs))
    const viejo = await destinoDe(30)
    const [v] = await db.insert(vehiculos).values({ nombre: 'Camión de prueba' }).returning()
    const [p] = await db.insert(planes).values({ fecha: '2026-10-01', estado: 'cerrado' }).returning()
    const [j] = await db.insert(jornadas).values({ planId: p.id, vehiculoId: v.id, color: '#df1484', estado: 'terminada', redondeo: { tipo: 'exacto' } }).returning()
    const [pa] = await db.insert(paradas).values({ jornadaId: j.id, destinoId: viejo!, orden: 1, estado: 'no_entregada' }).returning()
    await db.update(pedidos).set({ paradaId: pa.id, estado: 'no_entregado' }).where(eq(pedidos.odooId, 30))
    await aplicarLectura(db, lectura([remito(30, 3900, 'Paracas 2530, CABA', { delivery_state: 'returned' })], cs))
    const [ped] = await db.select().from(pedidos).where(eq(pedidos.odooId, 30))
    expect(ped.destinoId).not.toBe(viejo)
    expect(ped).toMatchObject({ paradaId: pa.id, estado: 'no_entregado' })
  })
})
