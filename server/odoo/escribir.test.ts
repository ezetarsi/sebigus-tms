/**
 * escribirPlanEnOdoo / registrarParadaEnOdoo / cerrarJornadaEnOdoo de punta a punta: base del TMS
 * (PGlite en memoria) → Odoo falso.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { destinos, eventos, gastos, jornadas, paradas, pedidos, planes, transportistas, vehiculos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import { cerrarJornadaEnOdoo, escribirPlanEnOdoo, registrarParadaEnOdoo } from './escribir'
import { OdooJsonRpc } from './jsonrpc'
import { iniciarOdooFalso, type OdooFalso } from './odooFalso'

let odoo: OdooFalso
let database: Database
let ctx: Contexto
const ids = { plan: 0, jornada: 0, jornada2: 0, paradas: [] as number[], pedidos: [] as number[] }

function contexto(escritura: boolean): Contexto {
  const config = loadConfig({ ODOO_URL: odoo.url, ODOO_DB: odoo.db, ODOO_USUARIO: odoo.usuario, ODOO_CLAVE: odoo.clave, ODOO_ESCRITURA: escritura ? '1' : '0' })
  return {
    database,
    config,
    log: silentLogger,
    bus: new Bus(),
    odoo: new OdooJsonRpc(config, silentLogger),
    geocodificador: { geocodificar: async () => null },
    motor: new MotorDistancia(),
  }
}

beforeAll(async () => {
  odoo = await iniciarOdooFalso()
  odoo.sembrar('res.partner', [{ id: 312, name: 'LA BRUJITA' }, { id: 4962, name: 'BENTO' }])
  odoo.sembrar('tms.transportista', [{ id: 209, partner_id: 4962, name: 'BENTO' }])
  odoo.sembrar('tms.transport', [
    { id: 592, name: 'Camion Bento 121', patente_trc: 'LGG 987', patente_semi: 'LGG 987', transport_type_id: 368, transportista_id: 209 },
    { id: 594, name: 'Camion Bento 122', patente_trc: 'OSA 798', patente_semi: 'OSA 798', transport_type_id: 368, transportista_id: 209 },
  ])
  odoo.sembrar('tms.stock.picking', [1, 2, 3, 4].map((n) => ({ id: 13000 + n, name: `RI/0000${n}`, partner_id: 312, delivery_state: 'no', tms_roadmap_line_id: false })))

  database = await openDatabase({ pgliteDir: null })
  ctx = contexto(true)
  const db = database.db
  const [t] = await db.insert(transportistas).values({ odooId: 209, nombre: 'BENTO', reparte: true }).returning()
  const [v1] = await db.insert(vehiculos).values({ odooId: 592, nombre: 'Camion Bento 121', transportistaId: t.id }).returning()
  const [v2] = await db.insert(vehiculos).values({ odooId: 594, nombre: 'Camion Bento 122', transportistaId: t.id }).returning()
  const [d1] = await db.insert(destinos).values({ clave: 'dir:a', nombre: 'La Brujita', direccion: 'Paracas 253, CABA', lat: -34.6, lng: -58.4 }).returning()
  const [d2] = await db.insert(destinos).values({ clave: 'dir:b', nombre: 'Expreso Sur', direccion: 'Av. San Pedrito 3434, CABA', lat: -34.66, lng: -58.43, esExpreso: true }).returning()
  const [plan] = await db.insert(planes).values({ fecha: '2026-10-06', estado: 'confirmado' }).returning()
  const redondeo = { tipo: 'hora_cercana' as const, toleranciaMin: 10 }
  const [j1] = await db.insert(jornadas).values({ planId: plan.id, vehiculoId: v1.id, color: '#df1484', redondeo, acompanantes: 1 }).returning()
  const [j2] = await db.insert(jornadas).values({ planId: plan.id, vehiculoId: v2.id, color: '#00a8e2', redondeo }).returning()
  const [p1] = await db.insert(paradas).values({ jornadaId: j1.id, destinoId: d1.id, vuelta: 1, orden: 1 }).returning()
  const [p2] = await db.insert(paradas).values({ jornadaId: j1.id, destinoId: d2.id, vuelta: 2, orden: 1 }).returning()
  const [p3] = await db.insert(paradas).values({ jornadaId: j2.id, destinoId: d1.id, vuelta: 1, orden: 1 }).returning()
  const ped = await db
    .insert(pedidos)
    .values([
      { odooId: 13001, nombre: 'RI/00001', clienteOdooId: 312, destinoId: d1.id, bultos: 8, paradaId: p1.id, estado: 'planificado' },
      { odooId: 13002, nombre: 'RI/00002', clienteOdooId: 312, destinoId: d1.id, bultos: 4, paradaId: p1.id, estado: 'planificado' },
      { odooId: 13003, nombre: 'RI/00003', clienteOdooId: 312, destinoId: d2.id, bultos: 30, paradaId: p2.id, estado: 'planificado' },
      { odooId: 13004, nombre: 'RI/00004', clienteOdooId: 312, destinoId: d1.id, bultos: 2, paradaId: p3.id, estado: 'planificado' },
      { odooId: null, nombre: 'MANUAL-1', destinoId: d1.id, bultos: 1, paradaId: p3.id, estado: 'planificado' },
    ])
    .returning()
  Object.assign(ids, { plan: plan.id, jornada: j1.id, jornada2: j2.id, paradas: [p1.id, p2.id, p3.id], pedidos: ped.map((p) => p.id) })
})

afterAll(async () => {
  await database?.close()
  await odoo?.cerrar()
})

describe('escribirPlanEnOdoo', () => {
  it('con la escritura apagada no hace nada y lo dice', async () => {
    const r = await escribirPlanEnOdoo(contexto(false), ids.plan)
    expect(r).toEqual({ escrito: false, motivo: expect.stringMatching(/apagada/) })
    expect(odoo.llamadas).toHaveLength(0)
  })

  it('escribe una citación por jornada y guarda los ids de Odoo en el TMS', async () => {
    const r = await escribirPlanEnOdoo(ctx, ids.plan)
    expect(r.escrito).toBe(true)
    const db = database.db
    const [j1] = await db.select().from(jornadas).where(eq(jornadas.id, ids.jornada))
    const [j2] = await db.select().from(jornadas).where(eq(jornadas.id, ids.jornada2))
    expect(j1.odooCitacionId).toBeTruthy()
    expect(j2.odooCitacionId).toBeTruthy()
    expect(odoo.tabla('tms.citation')).toHaveLength(2)
    const cit = odoo.registro('tms.citation', j1.odooCitacionId!)!
    expect(cit).toMatchObject({ date: '2026-10-06', empresa_id: 209, transport_id: 592, hour_citation: 7, state: 'pending' })
    const lineas = odoo.tabla('tms.roadmap.line')
    expect(lineas.map((l) => [l.tms_stock_picking_id, l.in_ruta]).sort()).toEqual([
      [13001, '1'],
      [13002, '1'],
      [13003, '2'],
      [13004, '1'],
    ])
    const [ped] = await db.select().from(pedidos).where(eq(pedidos.id, ids.pedidos[2]))
    expect(ped.odooHojaRutaId).toBe(odoo.registro('tms.stock.picking', 13003)!.tms_roadmap_id)
    const detalle = r.detalle as { jornadas: { avisos: string[] }[] }
    expect(detalle.jornadas[1].avisos.join(' ')).toMatch(/MANUAL-1/)
    const [ev] = await db.select().from(eventos).where(eq(eventos.tipo, 'odoo.plan_escrito'))
    expect(ev).toBeTruthy()
  })

  it('dos confirmaciones a la vez no duplican las citaciones; volver a escribir no cambia nada', async () => {
    const antes = odoo.escrituras().length
    const [a, b] = await Promise.all([escribirPlanEnOdoo(ctx, ids.plan), escribirPlanEnOdoo(ctx, ids.plan)])
    expect(a).toBe(b)
    expect(odoo.tabla('tms.citation')).toHaveLength(2)
    expect(odoo.escrituras().length).toBe(antes)
  })

  it('un remito que cambia de camión pasa de una citación a la otra sin avisos de más', async () => {
    const db = database.db
    await db.update(pedidos).set({ paradaId: ids.paradas[2] }).where(eq(pedidos.id, ids.pedidos[1]))
    const r = await escribirPlanEnOdoo(ctx, ids.plan)
    expect(r.escrito).toBe(true)
    const [j2] = await db.select().from(jornadas).where(eq(jornadas.id, ids.jornada2))
    expect(odoo.registro('tms.stock.picking', 13002)!.tms_citation_id).toBe(j2.odooCitacionId)
    expect(odoo.tabla('tms.roadmap.line').filter((l) => l.tms_stock_picking_id === 13002)).toHaveLength(1)
    const detalle = r.detalle as { jornadas: { avisos: string[] }[] }
    expect(detalle.jornadas.flatMap((j) => j.avisos).some((a) => a.includes('también está'))).toBe(false)
  })

  it('un vehículo que no está en Odoo da un error claro para esa jornada y las demás se escriben', async () => {
    const db = database.db
    await db.update(vehiculos).set({ odooId: null }).where(eq(vehiculos.nombre, 'Camion Bento 122'))
    const r = await escribirPlanEnOdoo(ctx, ids.plan)
    expect(r.escrito).toBe(false)
    expect(r.motivo).toMatch(/Camion Bento 122.*no existe en Odoo/)
    await db.update(vehiculos).set({ odooId: 594 }).where(eq(vehiculos.nombre, 'Camion Bento 122'))
  })
})

describe('registrarParadaEnOdoo y cerrarJornadaEnOdoo', () => {
  it('pasa a Odoo lo que marcó el chofer en la parada', async () => {
    const db = database.db
    await db
      .update(paradas)
      .set({ estado: 'entregada', receptor: 'Marta', salidaReal: new Date('2026-10-06T13:10:00Z') })
      .where(eq(paradas.id, ids.paradas[0]))
    const r = await registrarParadaEnOdoo(ctx, ids.paradas[0])
    expect(r.escrito).toBe(true)
    expect(odoo.registro('tms.stock.picking', 13001)!.delivery_state).toBe('delivered')
    expect(odoo.mensajes.find((m) => m.id === 13001)!.cuerpo).toMatch(/10:10.*Marta/)

    await db.update(paradas).set({ estado: 'no_entregada', motivo: 'Cerrado' }).where(eq(paradas.id, ids.paradas[1]))
    await registrarParadaEnOdoo(ctx, ids.paradas[1])
    const remito = odoo.registro('tms.stock.picking', 13003)!
    expect(remito.delivery_state).toBe('returned')
    expect(odoo.registro('tms.roadmap.line', remito.tms_roadmap_line_id as number)!.is_canceled).toBe(true)
  })

  it('cierra la citación con la hora real de fin, la extra y los peajes cargados por el chofer', async () => {
    const db = database.db
    await db.update(jornadas).set({ finReal: new Date('2026-10-06T18:29:00Z') }).where(eq(jornadas.id, ids.jornada))
    await db.insert(gastos).values([
      { jornadaId: ids.jornada, tipo: 'peaje', importe: 1700, porChofer: true },
      { jornadaId: ids.jornada, tipo: 'peaje', importe: 1700, porChofer: true },
      { jornadaId: ids.jornada, tipo: 'combustible', importe: 50000 },
    ])
    const r = await cerrarJornadaEnOdoo(ctx, ids.jornada)
    expect(r.escrito).toBe(true)
    const [j] = await db.select().from(jornadas).where(eq(jornadas.id, ids.jornada))
    const cit = odoo.registro('tms.citation', j.odooCitacionId!)!
    expect(cit.hour_arrival).toBeCloseTo(15.4833, 3)
    expect(cit.extra_hours).toBeCloseTo(0.4833, 3)
    expect(cit).toMatchObject({ tolls_quantity: 2, tolls_amount: 3400, state: 'completed' })
  })

  it('sin citación avisa que primero hay que confirmar el plan', async () => {
    const db = database.db
    const [otro] = await db.insert(planes).values({ fecha: '2026-10-07' }).returning()
    const [v] = await db.select().from(vehiculos).limit(1)
    const [j] = await db.insert(jornadas).values({ planId: otro.id, vehiculoId: v.id, color: '#000', redondeo: { tipo: 'exacto' } }).returning()
    const r = await cerrarJornadaEnOdoo(ctx, j.id)
    expect(r).toMatchObject({ escrito: false, motivo: expect.stringMatching(/todavía no tiene citación/) })
  })
})
