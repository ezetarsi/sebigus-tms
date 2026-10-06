/**
 * aplicarLectura (Odoo → TMS) contra PGlite en memoria: cómo se arman los destinos a partir de los remitos.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase, type Database } from '../db/client'
import { destinos, jornadas, paradas, pedidos, planes, vehiculos } from '../db/schema'
import { aplicarLectura, numeroDeCalle } from './sincronizar'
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

describe('el número de la calle', () => {
  it('es el de la calle, sin el código postal, el piso ni la localidad', () => {
    expect(numeroDeCalle('URIBURU 531, 1044, Capital Federal')).toBe('531')
    expect(numeroDeCalle('URIBURU 531 Capital Federal Capital Federal, 1044, Capital Federal')).toBe('531')
    expect(numeroDeCalle('VALENTIN GOMEZ 3756 - Piso 12, 1191, Capital Federal')).toBe('3756')
    expect(numeroDeCalle('AV 25 DE MAYO 1234, Quilmes')).toBe('1234')
    expect(numeroDeCalle('Calle sin número, CABA')).toBeNull()
  })
})

describe('destinos', () => {
  it('el mismo contacto en el mismo número es un solo destino aunque la dirección venga escrita distinto', async () => {
    const cs = [contacto(3690, 'KIOSCO URIBURU', 'URIBURU 531'), contacto(3853, 'MAIPU SRL', 'MAIPU 7474')]
    await aplicarLectura(
      database.db,
      lectura(
        [
          remito(1, 3690, 'URIBURU 531, 1044, Capital Federal'),
          remito(2, 3690, 'URIBURU 531 Capital Federal Capital Federal, 1044, Capital Federal'),
          // Otra dirección de verdad del mismo cliente: otro destino.
          remito(3, 3690, 'BARTOLOME MITRE 2591, 1039, Capital Federal'),
          remito(4, 3853, 'MAIPU 7474, 1664, TRUJUI'),
        ],
        cs,
      ),
    )
    expect(await destinoDe(2)).toBe(await destinoDe(1))
    expect(await destinoDe(3)).not.toBe(await destinoDe(1))
    // Una lectura más tarde con la otra forma de escribirla tampoco crea otro.
    await aplicarLectura(database.db, lectura([remito(5, 3853, 'Maipu 7474 MORENO MORENO MORENO, 1664, MORENO')], cs))
    expect(await destinoDe(5)).toBe(await destinoDe(4))
  })

  it('un destino que quedó como "Reparto Propio" (expreso) vuelve a ser del cliente', async () => {
    const db = database.db
    // Como lo dejaba la sincronización de antes: el reparto propio tomado por expreso.
    const [viejo] = await db
      .insert(destinos)
      .values({ clave: 'dir:peron 2282, 1044, capital federal', nombre: 'Reparto Propio', direccion: 'PERON 2282, 1044, Capital Federal', esExpreso: true, lat: -34.6, lng: -58.41, geoFuente: 'georef' })
      .returning()
    await aplicarLectura(db, lectura([remito(10, 3700, 'PERON 2282, 1044, Capital Federal')], [contacto(3700, 'JI XIAO', 'TTE. GRAL. JUAN DOMINGO PERON 2282', { phone: '11 5555-0000' })]))
    const [d] = await db.select().from(destinos).where(eq(destinos.id, viejo.id))
    expect(d).toMatchObject({ nombre: 'JI XIAO', esExpreso: false, odooPartnerId: 3700, telefono: '11 5555-0000', lat: -34.6, geoFuente: 'georef' })
    expect(await destinoDe(10)).toBe(viejo.id)
  })

  it('los expresos se siguen juntando por dirección (muchos clientes, un depósito)', async () => {
    const cs = [contacto(3800, 'JUGUETERÍA SALTA', 'Belgrano 100', { city: 'Salta', zip: '4400' }), contacto(3801, 'LIBRERÍA JUJUY', 'Alvear 50', { city: 'Jujuy', zip: '4600' })]
    await aplicarLectura(
      database.db,
      lectura([remito(20, 3800, 'Av. Sáenz 1200, 1437, CABA', { carrier_id: 400 }), remito(21, 3801, 'Av. Sáenz 1200, 1437, CABA', { carrier_id: 400 })], cs),
    )
    const d = await destinoDe(20)
    expect(await destinoDe(21)).toBe(d)
    const [fila] = await database.db.select().from(destinos).where(eq(destinos.id, d!))
    expect(fila).toMatchObject({ esExpreso: true, nombre: 'EXPRESO OLIVA' })
  })
})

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
