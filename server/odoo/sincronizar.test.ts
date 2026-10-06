/**
 * aplicarLectura (Odoo → TMS) contra PGlite en memoria: cómo se arman los destinos a partir de los remitos y qué pasa
 * con los que ya están en una parada o en una hoja de ruta de Odoo.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase, type Database } from '../db/client'
import { destinos, jornadas, paradas, pedidos, planes, vehiculos } from '../db/schema'
import { instanteBA } from '../../shared/tiempo'
import { MARCA_RENGLON } from './escrituraRpc'
import { aplicarLectura, numeroDeCalle } from './sincronizar'
import type { ContactoOdoo, LecturaOdoo, LineaHojaRutaOdoo, RemitoOdoo } from './tipos'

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

describe('lo que Odoo entrega o anula de un camión con el plan confirmado', () => {
  /** Un remito planificado en la parada (pendiente) de una jornada de ese día. */
  async function enUnaParada(odooId: number, fecha: string, estado: 'confirmada' | 'borrador' = 'confirmada') {
    const db = database.db
    const cs = [contacto(4000 + odooId, `CLIENTE ${odooId}`, `Lavalle ${1000 + odooId}`)]
    const r = (extra: Partial<RemitoOdoo> = {}) => remito(odooId, 4000 + odooId, `Lavalle ${1000 + odooId}, CABA`, extra)
    await aplicarLectura(db, lectura([r()], cs))
    const [v] = await db.insert(vehiculos).values({ nombre: `Camión ${odooId}` }).returning()
    const [p] = await db.insert(planes).values({ fecha, estado: estado === 'confirmada' ? 'confirmado' : 'borrador' }).returning()
    const [j] = await db.insert(jornadas).values({ planId: p.id, vehiculoId: v.id, color: '#df1484', estado, inicioMin: 420, redondeo: { tipo: 'exacto' } }).returning()
    const [pa] = await db.insert(paradas).values({ jornadaId: j.id, destinoId: (await destinoDe(odooId))!, orden: 1 }).returning()
    await db.update(pedidos).set({ paradaId: pa.id, estado: 'planificado' }).where(eq(pedidos.odooId, odooId))
    /** Odoo lo marca entregado y se lee a esa hora. */
    const entregar = (ahora: Date) => aplicarLectura(db, lectura([r({ delivery_state: 'delivered' })], cs), { ahora })
    const fila = async () => (await db.select().from(pedidos).where(eq(pedidos.odooId, odooId)))[0]
    const laParada = async () => (await db.select().from(paradas).where(eq(paradas.id, pa.id)))[0]
    return { pa, entregar, fila, laParada }
  }

  it('si el camión ya salió (un día que pasó, u hoy después de la hora de citación) queda en su parada', async () => {
    // El chofer no usó la app: la jornada sigue "confirmada". Lo entregado es lo que llevó (Costos lo cuenta).
    const ayer = await enUnaParada(40, '2026-09-20')
    await ayer.entregar(instanteBA('2026-09-21', 600))
    expect(await ayer.fila()).toMatchObject({ estado: 'entregado', paradaId: ayer.pa.id })

    const hoy = await enUnaParada(41, '2026-09-22')
    await hoy.entregar(instanteBA('2026-09-22', 8 * 60))
    expect(await hoy.fila()).toMatchObject({ estado: 'entregado', paradaId: hoy.pa.id })

    // Un borrador de un día que ya pasó también es historia.
    const viejo = await enUnaParada(42, '2026-09-18', 'borrador')
    await viejo.entregar(instanteBA('2026-09-19', 600))
    expect(await viejo.fila()).toMatchObject({ estado: 'entregado', paradaId: viejo.pa.id })
  })

  it('si todavía no salió (hoy antes de la hora de citación, o un día que viene) se suelta, y la parada vacía sale del recorrido', async () => {
    const temprano = await enUnaParada(43, '2026-09-23')
    await temprano.entregar(instanteBA('2026-09-23', 6 * 60 + 40))
    expect(await temprano.fila()).toMatchObject({ estado: 'entregado', paradaId: null })
    expect(await temprano.laParada()).toBeUndefined()

    const manana = await enUnaParada(44, '2026-09-25')
    await manana.entregar(instanteBA('2026-09-24', 15 * 60))
    expect(await manana.fila()).toMatchObject({ estado: 'entregado', paradaId: null })
    expect(await manana.laParada()).toBeUndefined()
  })
})

describe('remitos en una hoja de ruta de Odoo', () => {
  const renglon = (id: number, name: string): LineaHojaRutaOdoo => ({
    id,
    roadmap_id: 60,
    tms_stock_picking_id: null,
    partner_id: null,
    in_ruta: '1',
    direction: null,
    type_roadmap: 'delivery',
    bulk_defendant: 1,
    bulk_picking: 0,
    is_canceled: false,
    name,
  })

  it('uno en un renglón del TMS que el TMS ya soltó sigue pendiente; uno que puso una persona, planificado', async () => {
    const db = database.db
    // La citación 70 es de una jornada del TMS (se trajo con "Traer citaciones"): no por eso todo lo que tiene es del TMS.
    const [v] = await db.insert(vehiculos).values({ nombre: 'Camión de la citación 70' }).returning()
    const [p] = await db.insert(planes).values({ fecha: '2026-09-27' }).returning()
    await db.insert(jornadas).values({ planId: p.id, vehiculoId: v.id, color: '#00a8e2', odooCitacionId: 70, redondeo: { tipo: 'exacto' } })
    const cs = [contacto(4100, 'KIOSCO DEL TMS', 'Uriburu 900'), contacto(4101, 'KIOSCO A MANO', 'Uriburu 950')]
    const enHoja = (linea: number) => ({ tms_roadmap_line_id: linea, tms_roadmap_id: 60, tms_citation_id: 70 })
    const l = lectura([remito(60, 4100, 'Uriburu 900, CABA', enHoja(801)), remito(61, 4101, 'Uriburu 950, CABA', enHoja(802))], cs)
    l.lineasHojaRuta = [renglon(801, MARCA_RENGLON), renglon(802, 'New')]
    await aplicarLectura(db, l)
    const estado = async (odooId: number) => (await db.select().from(pedidos).where(eq(pedidos.odooId, odooId)))[0].estado
    expect(await estado(60)).toBe('pendiente')
    expect(await estado(61)).toBe('planificado')
  })
})
