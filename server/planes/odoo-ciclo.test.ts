/**
 * El ciclo de vida de jornadas y remitos contra Odoo, de punta a punta: la API del planificador (PGlite en memoria),
 * la sincronización y la escritura por JSON-RPC contra el Odoo falso, con la escritura prendida.
 *
 *  - Un camión que ya tiene citación no se borra: se cancela, y al confirmar se cancela su citación en Odoo.
 *  - Lo que Odoo anula o entrega no vuelve a planificado ni entra en hojas de ruta.
 *  - La sincronización no esconde un remito que el TMS soltó y que sigue en una hoja que escribió el propio TMS.
 *  - Si Odoo cambia la dirección de un remito planificado: en borrador se suelta; confirmado, sigue donde está.
 *  - Mientras se escribe en Odoo el plan no vuelve a borrador.
 */
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { HojaJornada, PlanDia, RespuestaAsignacion, ResultadoConfirmar } from '../../shared/planes/tipos'
import { crearApp } from '../app'
import { crearUsuario } from '../auth'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { AppEnv, Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { depositos, jornadas, pedidos, planes, vehiculos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import { escribiendoEnOdoo } from '../odoo/escribir'
import { MARCA_RENGLON } from '../odoo/escrituraRpc'
import { OdooJsonRpc } from '../odoo/jsonrpc'
import { iniciarOdooFalso, type OdooFalso } from '../odoo/odooFalso'
import { sincronizarOdoo } from '../odoo/sincronizar'

let odoo: OdooFalso
let database: Database
let app: Hono<AppEnv>
let cookie = ''
/** Demora de cada llamada a Odoo (para ver qué pasa mientras se escribe). */
let demora = 0
const v = { a: 0, b: 0 }

const ahora = () => new Date().toISOString().slice(0, 19).replace('T', ' ')

/** Los clientes (con su punto) y sus remitos, todos por el reparto propio. */
const CLIENTES: [number, string, string, number, number][] = [
  [312, 'LA BRUJITA', 'Paracas 253', -34.62, -58.39],
  [313, 'KIOSCO SOL', 'Uriburu 531', -34.6, -58.4],
  [314, 'ALMACEN NORTE', 'Cabildo 1200', -34.56, -58.45],
  [315, 'FERRETERIA SUR', 'Montes de Oca 900', -34.64, -58.38],
  [316, 'LIBRERIA OESTE', 'Rivadavia 6000', -34.62, -58.44],
  [317, 'JUGUETES JURAMENTO', 'Juramento 2000', -34.56, -58.46],
  [318, 'BAZAR CORRIENTES', 'Corrientes 3000', -34.6, -58.41],
  [319, 'CASA LAVALLE', 'Lavalle 1500', -34.6, -58.39],
  [320, 'TIENDA FLORIDA', 'Florida 100', -34.61, -58.375],
  [321, 'MERCERIA BOEDO', 'Boedo 800', -34.62, -58.415],
  [322, 'REGALOS ALMAGRO', 'Medrano 500', -34.6, -58.42],
]
/** Remito → cliente (y bultos). */
const REMITOS: [number, number, number][] = [
  [7001, 312, 10],
  [7002, 313, 5],
  [7003, 314, 8],
  [7004, 315, 6],
  [7005, 315, 4],
  [7006, 316, 3],
  [7007, 317, 20],
  [7008, 317, 7],
  [7009, 318, 9],
  [7010, 319, 4],
  [7011, 320, 6],
  [7012, 321, 5],
  [7013, 322, 5],
]

async function api<T>(metodo: string, ruta: string, body?: unknown): Promise<{ status: number; json: T }> {
  const r = await app.request(ruta, {
    method: metodo,
    headers: { cookie, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, json: (await r.json()) as T }
}

let ctx: Contexto
const sincronizar = () => sincronizarOdoo(database.db, ctx.odoo, silentLogger)
const plan = async (fecha: string) => (await api<PlanDia>('GET', `/api/planes/${fecha}`)).json
const pedido = async (odooId: number) => (await database.db.select().from(pedidos).where(eq(pedidos.odooId, odooId)))[0]
const destino = async (odooId: number) => (await pedido(odooId)).destinoId!
const jornada = async (id: number) => (await database.db.select().from(jornadas).where(eq(jornadas.id, id)))[0]
const jornadaDe = (d: PlanDia, vehiculoId: number) => d.jornadas.find((j) => j.vehiculo.id === vehiculoId)!

async function asignar(fecha: string, vueltas: [number, number[]][]) {
  const d = await plan(fecha)
  const r = await api<RespuestaAsignacion>('PUT', `/api/planes/${fecha}/asignacion`, {
    version: d.plan.version,
    jornadas: vueltas.map(([vehiculoId, destinoIds]) => ({ jornadaId: jornadaDe(d, vehiculoId).id, vueltas: [destinoIds.map((destinoId) => ({ destinoId }))] })),
  })
  expect(r.status).toBe(200)
  return r.json
}

async function confirmar(fecha: string) {
  const d = await plan(fecha)
  const r = await api<ResultadoConfirmar>('POST', `/api/planes/${fecha}/confirmar`, { version: d.plan.version })
  expect(r.status).toBe(200)
  return r.json
}

/** Renglones del TMS que tiene una citación de Odoo, por remito. */
function renglonesDe(citacionId: number): number[] {
  const hojas = odoo.tabla('tms.roadmap').filter((h) => h.citation_id === citacionId).map((h) => h.id)
  return odoo
    .tabla('tms.roadmap.line')
    .filter((l) => hojas.includes(l.roadmap_id as number) && l.name === MARCA_RENGLON)
    .map((l) => l.tms_stock_picking_id as number)
    .sort()
}

beforeAll(async () => {
  odoo = await iniciarOdooFalso()
  odoo.sembrar('res.partner', [
    ...CLIENTES.map(([id, name, street, lat, lng]) => ({ id, name, complete_name: name, street, city: 'CABA', zip: '1000', partner_latitude: lat, partner_longitude: lng })),
    { id: 4962, name: 'BENTO' },
    { id: 5000, name: 'Reparto Propio' },
  ])
  odoo.sembrar('tms.transportista', [
    { id: 209, partner_id: 4962, name: 'BENTO' },
    { id: 293, partner_id: 5000, name: 'Reparto Propio' },
  ])
  odoo.sembrar('tms.transport', [
    { id: 592, name: 'Camion Bento 121', patente_trc: 'LGG 987', transport_type_id: 368, transportista_id: 209, active: true },
    { id: 594, name: 'Camion Bento 122', patente_trc: 'OSA 798', transport_type_id: 368, transportista_id: 209, active: true },
  ])
  const calle = new Map(CLIENTES.map(([id, , street]) => [id, street]))
  odoo.sembrar(
    'tms.stock.picking',
    REMITOS.map(([id, partner, bultos]) => ({
      id,
      name: `RI/${id}`,
      create_date: ahora(),
      fecha_entrega: ahora(),
      partner_id: partner,
      carrier_id: 293,
      cantidad_bultos: bultos,
      cantidad_lineas: 1,
      amount_totals: 1000,
      estado_despacho: 'pending',
      delivery_state: 'no',
      direccion_entrega: `${calle.get(partner)}, CABA`,
      tms_roadmap_line_id: false,
    })),
  )

  database = await openDatabase({ pgliteDir: null })
  const config = loadConfig({ ODOO_URL: odoo.url, ODOO_DB: odoo.db, ODOO_USUARIO: odoo.usuario, ODOO_CLAVE: odoo.clave, ODOO_ESCRITURA: '1', DATA_DIR: 'data/test-odoo-ciclo' })
  const lento: typeof fetch = async (url, init) => {
    if (demora) await new Promise((ok) => setTimeout(ok, demora))
    return fetch(url, init)
  }
  ctx = {
    database,
    config,
    log: silentLogger,
    bus: new Bus(),
    odoo: new OdooJsonRpc(config, silentLogger, lento),
    geocodificador: { geocodificar: async () => null },
    motor: new MotorDistancia(),
  }
  app = crearApp(ctx)
  const db = database.db
  await crearUsuario(db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba' })
  const r = await app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'ana', contrasena: 'clave-de-prueba' }) })
  cookie = r.headers.get('set-cookie')!.split(';')[0]
  await db.insert(depositos).values({ nombre: 'PLS', lat: -34.67, lng: -58.42, principal: true })

  await sincronizar()
  const vs = await db.select().from(vehiculos)
  v.a = vs.find((x) => x.odooId === 592)!.id
  v.b = vs.find((x) => x.odooId === 594)!.id
})

afterAll(async () => {
  await database?.close()
  await odoo?.cerrar()
})

describe('sacar un camión que ya tiene citación en Odoo', () => {
  const FECHA = '2026-10-06'

  it('no se borra: queda cancelado, sus remitos se siguen ofreciendo y al confirmar se cancela su citación en Odoo', async () => {
    for (const vehiculoId of [v.a, v.b]) expect((await api('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId })).status).toBe(200)
    const [dA, dB, dC] = [await destino(7001), await destino(7002), await destino(7003)]
    await asignar(FECHA, [
      [v.a, [dA, dB]],
      [v.b, [dC]],
    ])
    expect((await confirmar(FECHA)).odoo.escrito).toBe(true)
    const jb = jornadaDe(await plan(FECHA), v.b)
    const citacionB = (await jornada(jb.id)).odooCitacionId!
    expect(odoo.registro('tms.citation', citacionB)!.state).toBe('pending')
    expect(renglonesDe(citacionB)).toEqual([7003])

    expect((await api('POST', `/api/planes/${FECHA}/borrador`, {})).status).toBe(200)
    const r = await api<PlanDia>('DELETE', `/api/planes/${FECHA}/jornadas/${jb.id}`)
    expect(r.status).toBe(200)
    // El plan ya no lo tiene, pero la jornada sigue (cancelada) con su citación: hay que cancelarla en Odoo.
    expect(r.json.jornadas.map((j) => j.vehiculo.id)).toEqual([v.a])
    expect(await jornada(jb.id)).toMatchObject({ estado: 'cancelada', odooCitacionId: citacionB })
    expect(await pedido(7003)).toMatchObject({ estado: 'pendiente', paradaId: null })

    // La lectura de Odoo ve el remito todavía en la hoja de esa citación: no por eso desaparece de Pendientes.
    await sincronizar()
    expect(await pedido(7003)).toMatchObject({ estado: 'pendiente', paradaId: null })
    expect((await plan(FECHA)).destinos.some((d) => d.id === dC)).toBe(true)

    // Se lo pasa al otro camión y se confirma: la citación del camión que salió se cancela y suelta el remito.
    await asignar(FECHA, [[v.a, [dA, dB, dC]]])
    const conf = await confirmar(FECHA)
    expect(conf.odoo.escrito).toBe(true)
    expect(odoo.registro('tms.citation', citacionB)!.state).toBe('canceled')
    expect(renglonesDe(citacionB)).toEqual([])
    const citacionA = (await jornada(jornadaDe(await plan(FECHA), v.a).id)).odooCitacionId!
    expect(renglonesDe(citacionA)).toEqual([7001, 7002, 7003])
    expect(odoo.registro('tms.stock.picking', 7003)!.tms_citation_id).toBe(citacionA)
    const avisos = (conf.odoo.detalle as { jornadas: { avisos: string[] }[] }).jornadas.flatMap((j) => j.avisos)
    expect(avisos.some((a) => a.includes('también está'))).toBe(false)
    // Queda cancelada en el TMS (el plan no la muestra) y volver a confirmar no cambia nada en Odoo.
    expect(await jornada(jb.id)).toMatchObject({ estado: 'cancelada', odooCitacionId: citacionB })
    expect((await plan(FECHA)).jornadas.map((j) => j.vehiculo.id)).toEqual([v.a])
    expect((await api('POST', `/api/planes/${FECHA}/borrador`, {})).status).toBe(200)
    const antes = odoo.escrituras().length
    expect((await confirmar(FECHA)).odoo.escrito).toBe(true)
    expect(odoo.escrituras().length).toBe(antes)
  })

  it('un remito que se saca de un plan ya escrito en Odoo sigue pendiente después de leer Odoo', async () => {
    expect((await api('POST', `/api/planes/${FECHA}/borrador`, {})).status).toBe(200)
    const [dA, dB] = [await destino(7001), await destino(7002)]
    await asignar(FECHA, [[v.a, [dA, dB]]])
    expect(await pedido(7003)).toMatchObject({ estado: 'pendiente', paradaId: null })
    await sincronizar()
    expect(await pedido(7003)).toMatchObject({ estado: 'pendiente', paradaId: null })
    const d = await plan(FECHA)
    expect(d.pedidos.some((p) => p.nombre === 'RI/7003' && p.estado === 'pendiente')).toBe(true)
    await confirmar(FECHA)
  })

  it('sumar de nuevo el camión que se sacó lo trae con su misma citación (no se cita dos veces)', async () => {
    const FECHA2 = '2026-10-07'
    for (const vehiculoId of [v.a, v.b]) expect((await api('POST', `/api/planes/${FECHA2}/jornadas`, { vehiculoId })).status).toBe(200)
    const [dD, dE] = [await destino(7004), await destino(7006)]
    await asignar(FECHA2, [
      [v.a, [dD]],
      [v.b, [dE]],
    ])
    await confirmar(FECHA2)
    const jb = jornadaDe(await plan(FECHA2), v.b)
    const citacion = (await jornada(jb.id)).odooCitacionId!
    await api('POST', `/api/planes/${FECHA2}/borrador`, {})
    expect((await api('DELETE', `/api/planes/${FECHA2}/jornadas/${jb.id}`)).status).toBe(200)
    expect((await api('POST', `/api/planes/${FECHA2}/jornadas`, { vehiculoId: v.b })).status).toBe(200)
    const vuelta = jornadaDe(await plan(FECHA2), v.b)
    expect(vuelta.id).toBe(jb.id)
    expect(await jornada(jb.id)).toMatchObject({ estado: 'borrador', odooCitacionId: citacion })
    await asignar(FECHA2, [
      [v.a, [dD]],
      [v.b, [dE]],
    ])
    await confirmar(FECHA2)
    expect(odoo.tabla('tms.citation').filter((c) => c.date === FECHA2 && c.transport_id === 594)).toHaveLength(1)
    expect(odoo.registro('tms.citation', citacion)!.state).toBe('pending')
  })
})

describe('lo que Odoo anula o entrega', () => {
  const FECHA = '2026-10-08'

  it('sale de la parada, no vuelve a planificado y no va a la hoja de carga ni a la de ruta de Odoo', async () => {
    expect((await api('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: v.a })).status).toBe(200)
    const [dG, dH] = [await destino(7007), await destino(7009)]
    const { paradas: ps } = await asignar(FECHA, [[v.a, [dG, dH]]])
    const paradaG = ps.find((p) => p.destinoId === dG)!.id
    expect(await pedido(7007)).toMatchObject({ estado: 'planificado', paradaId: paradaG })

    odoo.registro('tms.stock.picking', 7007)!.estado_despacho = 'void'
    await sincronizar()
    expect(await pedido(7007)).toMatchObject({ estado: 'anulado', paradaId: null })
    expect((await plan(FECHA)).destinos.find((d) => d.id === dG)).toMatchObject({ remitos: 1, bultos: 7 })

    // Guardar de nuevo no lo revive.
    await asignar(FECHA, [[v.a, [dG, dH]]])
    expect((await pedido(7007)).estado).toBe('anulado')

    // Si quedó colgado de la parada (de antes de este arreglo), no cuenta, no se imprime y al guardar se suelta.
    await database.db.update(pedidos).set({ paradaId: paradaG }).where(eq(pedidos.odooId, 7007))
    expect((await plan(FECHA)).destinos.find((d) => d.id === dG)).toMatchObject({ remitos: 1, bultos: 7 })
    const ja = jornadaDe(await plan(FECHA), v.a)
    const carga = (await api<HojaJornada>('GET', `/api/planes/${FECHA}/jornadas/${ja.id}/hoja?tipo=carga`)).json
    expect(carga.vueltas.flatMap((x) => x.paradas.flatMap((p) => p.remitos.map((r) => r.nombre)))).not.toContain('RI/7007')
    await asignar(FECHA, [[v.a, [dG, dH]]])
    expect(await pedido(7007)).toMatchObject({ estado: 'anulado', paradaId: null })

    // Uno que se entregó por otro lado antes de salir, tampoco.
    odoo.registro('tms.stock.picking', 7009)!.delivery_state = 'delivered'
    await sincronizar()
    expect(await pedido(7009)).toMatchObject({ estado: 'entregado', paradaId: null })

    const conf = await confirmar(FECHA)
    expect(conf.odoo.escrito).toBe(true)
    const citacion = (await jornada(ja.id)).odooCitacionId!
    expect(renglonesDe(citacion)).toEqual([7008])
    expect((await pedido(7007)).estado).toBe('anulado')
    expect((await pedido(7009)).estado).toBe('entregado')
  })
})

describe('Odoo cambia la dirección de un remito planificado', () => {
  const FECHA = '2026-10-09'

  it('en borrador lo suelta (se ofrece en el destino nuevo); confirmado, sigue en su parada y con su destino', async () => {
    expect((await api('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: v.b })).status).toBe(200)
    const [dJ, dK] = [await destino(7010), await destino(7011)]
    await asignar(FECHA, [[v.b, [dJ, dK]]])

    odoo.registro('tms.stock.picking', 7010)!.direccion_entrega = 'Lavalle 1600, CABA'
    await sincronizar()
    const p10 = await pedido(7010)
    expect(p10.paradaId).toBeNull()
    expect(p10.estado).toBe('pendiente')
    expect(p10.destinoId).not.toBe(dJ)
    const d = await plan(FECHA)
    expect(d.destinos.find((x) => x.id === p10.destinoId)).toMatchObject({ remitos: 1 })

    await asignar(FECHA, [[v.b, [dK]]])
    await confirmar(FECHA)
    const antes = await pedido(7011)
    odoo.registro('tms.stock.picking', 7011)!.direccion_entrega = 'Florida 200, CABA'
    await sincronizar()
    expect(await pedido(7011)).toMatchObject({ paradaId: antes.paradaId, destinoId: dK, estado: 'planificado' })
  })
})

describe('mientras se escribe el plan en Odoo', () => {
  const FECHA = '2026-10-10'

  it('no vuelve a borrador hasta que termine (lo que se cambie en el medio no llegaría a Odoo)', async () => {
    expect((await api('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: v.a })).status).toBe(200)
    await asignar(FECHA, [[v.a, [await destino(7012)]]])
    const d = await plan(FECHA)
    demora = 40
    try {
      const confirmando = api<ResultadoConfirmar>('POST', `/api/planes/${FECHA}/confirmar`, { version: d.plan.version })
      for (let i = 0; i < 200 && !escribiendoEnOdoo(d.plan.id); i++) await new Promise((ok) => setTimeout(ok, 5))
      expect(escribiendoEnOdoo(d.plan.id)).toBe(true)
      const r = await api<{ error: string }>('POST', `/api/planes/${FECHA}/borrador`, {})
      expect(r.status).toBe(409)
      expect(r.json.error).toMatch(/escribiendo/)
      expect((await confirmando).json.odoo.escrito).toBe(true)
    } finally {
      demora = 0
    }
    expect((await api('POST', `/api/planes/${FECHA}/borrador`, {})).status).toBe(200)
  })
})

describe('remitos viejos', () => {
  it('uno que el TMS tiene abierto se relee aunque tenga más de 45 días', async () => {
    odoo.sembrar('tms.stock.picking', [
      { id: 7099, name: 'RI/7099', create_date: '2026-01-10 12:00:00', partner_id: 322, carrier_id: 293, cantidad_bultos: 2, cantidad_lineas: 1, amount_totals: 500, estado_despacho: 'void', delivery_state: 'no', direccion_entrega: 'Medrano 500, CABA', tms_roadmap_line_id: false },
      { id: 7098, name: 'RI/7098', create_date: '2026-01-10 12:00:00', partner_id: 322, carrier_id: 293, cantidad_bultos: 2, cantidad_lineas: 1, amount_totals: 500, estado_despacho: 'pending', delivery_state: 'no', direccion_entrega: 'Medrano 500, CABA', tms_roadmap_line_id: false },
    ])
    await database.db.insert(pedidos).values({ odooId: 7099, nombre: 'RI/7099', destinoId: await destino(7013), bultos: 2, estado: 'pendiente' })
    await sincronizar()
    expect((await pedido(7099)).estado).toBe('anulado')
    // Uno viejo que el TMS no tiene no se trae.
    expect(await database.db.select().from(pedidos).where(eq(pedidos.odooId, 7098))).toEqual([])
  })
})

describe('el plan en la base', () => {
  it('un plan que vuelve a borrador no se escribe en Odoo aunque alguien lo pida', async () => {
    const [p] = await database.db.select().from(planes).where(eq(planes.fecha, '2026-10-10'))
    expect(p.estado).toBe('borrador')
    const { escribirPlanEnOdoo } = await import('../odoo/escribir')
    const r = await escribirPlanEnOdoo(ctx, p.id)
    expect(r).toMatchObject({ escrito: false, motivo: expect.stringMatching(/borrador/) })
  })
})
