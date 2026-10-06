/**
 * El ciclo de vida de jornadas y remitos contra Odoo, de punta a punta: la API del planificador (PGlite en memoria),
 * la sincronización y la escritura por JSON-RPC contra el Odoo falso, con la escritura prendida.
 *
 *  - Un camión que ya tiene citación no se borra: se cancela, y al confirmar se cancela su citación en Odoo (si el plan
 *    se queda sin camiones, en el momento). Si se lo vuelve a sumar, vuelve con lo que tenía.
 *  - Lo que Odoo anula o entrega no vuelve a planificado ni entra en hojas de ruta; antes de que salga el camión sale
 *    de su parada (y la parada vacía, del recorrido); con el camión ya en la calle queda donde está (Costos lo cuenta).
 *  - La sincronización no esconde un remito que el TMS soltó y que sigue en un renglón que escribió el propio TMS; lo
 *    que puso una persona sigue planificado.
 *  - Si Odoo cambia la dirección de un remito planificado: en borrador se suelta; confirmado, sigue donde está.
 *  - Mientras se escribe en Odoo el plan no vuelve a borrador; una escritura que falla guarda la citación que creó.
 *
 * Las fechas son relativas a hoy (mañana, pasado…): las reglas de "el camión ya salió" dependen del día.
 */
import { and, eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { HojaJornada, PlanDia, RespuestaAsignacion, ResultadoConfirmar, Validacion } from '../../shared/planes/tipos'
import { fechaBA } from '../../shared/tiempo'
import { crearApp } from '../app'
import { crearUsuario } from '../auth'
import { Bus } from '../bus'
import { cargarMiJornada } from '../chofer/servicio'
import { loadConfig } from '../config'
import type { AppEnv, Contexto } from '../contexto'
import { filasDeCostos } from '../costos/consultas'
import { importarHistoriaOdoo } from '../costos/importar'
import { openDatabase, type Database } from '../db/client'
import { depositos, eventos, jornadas, paradas, pedidos, planes, vehiculos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import { escribiendoEnOdoo } from '../odoo/escribir'
import { MARCA_RENGLON } from '../odoo/escrituraRpc'
import { OdooJsonRpc } from '../odoo/jsonrpc'
import { iniciarOdooFalso, type OdooFalso } from '../odoo/odooFalso'
import { sincronizarOdoo } from '../odoo/sincronizar'
import { leerParametros } from '../parametros'
import type { ResultadoCitaciones } from './jornadas'

/** El día de Buenos Aires a `n` días de hoy (-1 = ayer). */
const dia = (n: number) => fechaBA(new Date(Date.now() + n * 86_400_000))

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
  // Los de los casos de más abajo (sus remitos se cargan en cada caso).
  [323, 'DISTRIBUIDORA OESTE', 'Gaona 3000', -34.615, -58.47],
  [324, 'KIOSCO PALERMO', 'Santa Fe 3500', -34.585, -58.41],
  [325, 'MAXIKIOSCO FLORES', 'Rivadavia 7000', -34.628, -58.46],
  [326, 'COTILLON CABALLITO', 'Acoyte 300', -34.615, -58.44],
  [327, 'LIBRERIA BELGRANO', 'Cabildo 2500', -34.56, -58.457],
  [328, 'JUGUETERIA NUNEZ', 'Cabildo 4000', -34.545, -58.465],
  [329, 'BAZAR SAAVEDRA', 'Balbin 4500', -34.555, -58.48],
  [330, 'REGALERIA DEVOTO', 'Fernandez de Enciso 4000', -34.6, -58.51],
  [331, 'TIENDA URQUIZA', 'Triunvirato 4500', -34.575, -58.485],
  [332, 'KIOSCO COGHLAN', 'Monroe 3500', -34.56, -58.47],
  [333, 'MERCERIA AGRONOMIA', 'San Martin 4500', -34.595, -58.49],
  [334, 'ALMACEN PARQUE CHAS', 'Triunvirato 3000', -34.585, -58.475],
  [335, 'KIOSCO VILLA DEL PARQUE', 'Cuenca 3000', -34.6, -58.49],
  [336, 'LIBRERIA PUEYRREDON', 'Mosconi 2500', -34.58, -58.5],
]
const calle = new Map(CLIENTES.map(([id, , street]) => [id, street]))
/** Un remito de Odoo del reparto propio, pendiente. */
const remitoOdoo = ([id, partner, bultos]: [number, number, number]) => ({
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
})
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

/** Remitos nuevos en Odoo (id, cliente, bultos), y se lee Odoo. */
async function nuevosRemitos(lista: [number, number, number][]) {
  odoo.sembrar('tms.stock.picking', lista.map(remitoOdoo))
  await sincronizar()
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
  odoo.sembrar('tms.stock.picking', REMITOS.map(remitoOdoo))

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
  const FECHA = dia(1)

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
    const FECHA2 = dia(2)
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
  const FECHA = dia(3)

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
  const FECHA = dia(4)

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
  const FECHA = dia(5)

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

const rpc = () => ctx.odoo as OdooJsonRpc
const destinosDeLaHoja = (h: HojaJornada) => h.vueltas.flatMap((x) => x.paradas.map((p) => p.destino.id)).sort()

describe('un camión que ya salió (aunque el chofer no use la app)', () => {
  it('lo que Odoo entrega después sigue en su parada: Costos lo cuenta y volver a confirmar no le borra el renglón', async () => {
    const AYER = dia(-1)
    await nuevosRemitos([
      [7021, 323, 12],
      [7022, 324, 8],
      [7023, 324, 3],
      [7024, 325, 4],
    ])
    const [d1, d2, d3] = [await destino(7021), await destino(7022), await destino(7024)]
    expect((await api('POST', `/api/planes/${AYER}/jornadas`, { vehiculoId: v.a })).status).toBe(200)
    await asignar(AYER, [[v.a, [d1, d2, d3]]])
    expect((await confirmar(AYER)).odoo.escrito).toBe(true)
    const ja = jornadaDe(await plan(AYER), v.a)
    const citacion = (await jornada(ja.id)).odooCitacionId!
    expect(renglonesDe(citacion)).toEqual([7021, 7022, 7023, 7024])
    const parada = new Map<number, number | null>()
    for (const id of [7021, 7022, 7023, 7024]) parada.set(id, (await pedido(id)).paradaId)

    // El chofer no usó la app (la jornada sigue "confirmada") y en Odoo alguien carga las entregas.
    for (const id of [7021, 7022, 7023]) odoo.registro('tms.stock.picking', id)!.delivery_state = 'delivered'
    await sincronizar()
    for (const id of [7021, 7022, 7023]) expect(await pedido(id)).toMatchObject({ estado: 'entregado', paradaId: parada.get(id) })
    const costo = async () => (await filasDeCostos(database.db, { desde: AYER, hasta: AYER, jornadaId: ja.id }))[0]
    expect(await costo()).toMatchObject({ remitos: 4, bultos: 27, paradas: 3 })

    // Uno que se anula con el camión ya en la calle también queda (viajó), pero la hoja no manda al chofer a un
    // destino que sólo tiene anulados.
    odoo.registro('tms.stock.picking', 7024)!.estado_despacho = 'void'
    await sincronizar()
    expect(await pedido(7024)).toMatchObject({ estado: 'anulado', paradaId: parada.get(7024) })
    const hoja = (await api<HojaJornada>('GET', `/api/planes/${AYER}/jornadas/${ja.id}/hoja?tipo=ruta`)).json
    expect(destinosDeLaHoja(hoja)).toEqual([d1, d2].sort())

    // Volver a borrador para corregir algo y confirmar de nuevo no suelta lo entregado ni le borra el renglón en Odoo.
    expect((await api('POST', `/api/planes/${AYER}/borrador`, {})).status).toBe(200)
    expect((await confirmar(AYER)).odoo.escrito).toBe(true)
    for (const id of [7021, 7022, 7023]) expect(await pedido(id)).toMatchObject({ estado: 'entregado', paradaId: parada.get(id) })
    expect(renglonesDe(citacion)).toEqual(expect.arrayContaining([7021, 7022, 7023]))
    expect(await costo()).toMatchObject({ remitos: 3, bultos: 23, paradas: 2 })
  })
})

describe('una parada que se queda sin nada antes de que salga el camión', () => {
  it('sale del recorrido: no está en las hojas ni en la app del chofer, y Costos no la cuenta', async () => {
    const F = dia(6)
    await nuevosRemitos([
      [7026, 326, 5],
      [7027, 327, 6],
      [7028, 327, 2],
    ])
    const [d26, d27] = [await destino(7026), await destino(7027)]
    expect((await api('POST', `/api/planes/${F}/jornadas`, { vehiculoId: v.b })).status).toBe(200)
    await asignar(F, [[v.b, [d26, d27]]])
    await confirmar(F)
    const jb = jornadaDe(await plan(F), v.b)

    odoo.registro('tms.stock.picking', 7026)!.estado_despacho = 'void'
    await sincronizar()
    expect(await pedido(7026)).toMatchObject({ estado: 'anulado', paradaId: null })
    const suyas = await database.db.select().from(paradas).where(eq(paradas.jornadaId, jb.id))
    expect(suyas.map((p) => p.destinoId)).toEqual([d27])
    for (const tipo of ['ruta', 'carga']) {
      const h = (await api<HojaJornada>('GET', `/api/planes/${F}/jornadas/${jb.id}/hoja?tipo=${tipo}`)).json
      expect(destinosDeLaHoja(h)).toEqual([d27])
    }
    const app = await cargarMiJornada(database.db, jb.id)
    expect(app.vueltas.flatMap((x) => x.paradas.map((p) => p.destino.id))).toEqual([d27])
    expect(await database.db.select().from(eventos).where(and(eq(eventos.jornadaId, jb.id), eq(eventos.tipo, 'parada.sin_remitos')))).toHaveLength(1)
    expect((await filasDeCostos(database.db, { desde: F, hasta: F, jornadaId: jb.id }))[0]).toMatchObject({ paradas: 1, remitos: 2, bultos: 8 })
  })
})

describe('un camión sacado cuya citación igual se despacha en Odoo', () => {
  it('pasa a la historia del día: Costos lo muestra (el camión salió y se paga)', async () => {
    const F = dia(7)
    await nuevosRemitos([
      [7029, 328, 5],
      [7030, 329, 7],
    ])
    for (const vehiculoId of [v.a, v.b]) expect((await api('POST', `/api/planes/${F}/jornadas`, { vehiculoId })).status).toBe(200)
    await asignar(F, [
      [v.a, [await destino(7029)]],
      [v.b, [await destino(7030)]],
    ])
    await confirmar(F)
    const jb = jornadaDe(await plan(F), v.b)
    const citacion = (await jornada(jb.id)).odooCitacionId!
    expect((await api('POST', `/api/planes/${F}/borrador`, {})).status).toBe(200)
    expect((await api('DELETE', `/api/planes/${F}/jornadas/${jb.id}`)).status).toBe(200)
    // Queda otro camión: la citación se cancela al confirmar, y la validación lo avisa.
    expect(odoo.registro('tms.citation', citacion)!.state).toBe('pending')
    const v1 = (await api<Validacion>('GET', `/api/planes/${F}/validar`)).json
    expect(v1.avisos.some((a) => /Sacaste Camion Bento 122 del plan: al confirmar se cancela en Odoo/.test(a))).toBe(true)

    // Pero nadie confirma, y una persona la despacha en Odoo: el camión salió (y se paga).
    await rpc().ejecutar('tms.citation', 'write', [
      [citacion],
      { hour_arrival: 15, extra_hours: 0, amount_service: 650_000, amount_extra_hours: 0, tolls_quantity: 0, tolls_amount: 0, amount_total: 650_000 },
    ])
    await rpc().ejecutar('tms.citation', 'action_completed', [[citacion]])
    const r = await importarHistoriaOdoo(database.db, await ctx.odoo.leer(), await leerParametros(database.db))
    expect(r.delTms).toBe(0)
    expect(await jornada(jb.id)).toMatchObject({ origen: 'odoo', estado: 'terminada', odooCitacionId: citacion })
    expect((await filasDeCostos(database.db, { desde: F, hasta: F })).map((f) => f.id)).toContain(jb.id)
    // Ya no hay nada que cancelar, y el camión se puede volver a sumar al plan (es otro viaje).
    expect((await api<Validacion>('GET', `/api/planes/${F}/validar`)).json.avisos.some((a) => a.includes('Sacaste'))).toBe(false)
    expect((await api('POST', `/api/planes/${F}/jornadas`, { vehiculoId: v.b })).status).toBe(200)
  })
})

describe('sacar todos los camiones de un plan ya escrito en Odoo', () => {
  it('cancela la citación en el momento (un plan sin camiones no se confirma); si se lo vuelve a sumar, vuelve con su hora', async () => {
    const F = dia(8)
    await nuevosRemitos([[7031, 330, 4]])
    expect((await api('POST', `/api/planes/${F}/jornadas`, { vehiculoId: v.a })).status).toBe(200)
    const ja = jornadaDe(await plan(F), v.a)
    expect((await api('PATCH', `/api/planes/${F}/jornadas/${ja.id}`, { inicioMin: 480, costoServicio: 500_000 })).status).toBe(200)
    await asignar(F, [[v.a, [await destino(7031)]]])
    await confirmar(F)
    const citacion = (await jornada(ja.id)).odooCitacionId!
    expect(odoo.registro('tms.citation', citacion)).toMatchObject({ state: 'pending', hour_citation: 8 })

    expect((await api('POST', `/api/planes/${F}/borrador`, {})).status).toBe(200)
    expect((await api('DELETE', `/api/planes/${F}/jornadas/${ja.id}`)).status).toBe(200)
    expect(odoo.registro('tms.citation', citacion)!.state).toBe('canceled')
    expect(renglonesDe(citacion)).toEqual([])
    expect(await jornada(ja.id)).toMatchObject({ estado: 'cancelada', odooCitacionId: citacion })
    const val = (await api<Validacion>('GET', `/api/planes/${F}/validar`)).json
    expect(val.errores).toEqual(['No hay camiones en el plan.'])
    expect(val.avisos.some((a) => a.includes('Sacaste'))).toBe(false)

    // Vuelve la misma jornada con lo que tenía (no con lo de Configuración) y, al confirmar, se cita de nuevo a las 8.
    expect((await api('POST', `/api/planes/${F}/jornadas`, { vehiculoId: v.a })).status).toBe(200)
    expect(await jornada(ja.id)).toMatchObject({ estado: 'borrador', inicioMin: 480, costoServicio: 500_000 })
    await asignar(F, [[v.a, [await destino(7031)]]])
    expect((await confirmar(F)).odoo.escrito).toBe(true)
    const nueva = (await jornada(ja.id)).odooCitacionId!
    expect(nueva).not.toBe(citacion)
    expect(odoo.registro('tms.citation', nueva)).toMatchObject({ state: 'pending', hour_citation: 8 })
    expect(odoo.tabla('tms.citation').filter((c) => c.date === F && c.transport_id === 592 && c.state !== 'canceled')).toHaveLength(1)
  })
})

describe('lo que una persona puso en una hoja de ruta', () => {
  it('sigue planificado aunque la citación esté en el plan del TMS; lo que puso el TMS y soltó vuelve a Pendientes', async () => {
    const F = dia(9)
    await nuevosRemitos([
      [7032, 331, 3],
      [7033, 332, 5],
      [7034, 333, 2],
    ])
    const [d32, d33, d34] = [await destino(7032), await destino(7033), await destino(7034)]
    // Una persona cita el camión en Odoo y le pone el 7032 en la hoja de ruta.
    const cit = await rpc().ejecutar<number>('tms.citation', 'create', [{ date: F, empresa_id: 209, transport_id: 594, service_id: 10, area: 'pg', hour_citation: 6.5 }])
    const hoja = await rpc().ejecutar<number>('tms.roadmap', 'create', [{ date: F, area: 'pg', citation_id: cit, transport_id: 594 }])
    await rpc().ejecutar('tms.roadmap.line', 'create', [{ roadmap_id: hoja, tms_stock_picking_id: 7032, type_roadmap: 'delivery' }])
    await rpc().ejecutar('tms.citation', 'action_post', [[cit]])
    // El analista la trae al plan.
    expect((await api<{ resultado: ResultadoCitaciones }>('POST', `/api/planes/${F}/citaciones`, {})).json.resultado.creadas).toBe(1)
    expect(jornadaDe(await plan(F), v.b).odooCitacionId).toBe(cit)
    await sincronizar()
    expect(await pedido(7032)).toMatchObject({ estado: 'planificado', paradaId: null })
    expect((await plan(F)).destinos.some((d) => d.id === d32)).toBe(false)

    // El TMS escribe lo suyo en esa citación y después suelta un remito: ése vuelve a Pendientes; el de la persona, no.
    await asignar(F, [[v.b, [d33, d34]]])
    await confirmar(F)
    expect(renglonesDe(cit)).toEqual([7033, 7034])
    expect((await api('POST', `/api/planes/${F}/borrador`, {})).status).toBe(200)
    await asignar(F, [[v.b, [d33]]])
    await sincronizar()
    expect(await pedido(7034)).toMatchObject({ estado: 'pendiente', paradaId: null })
    expect(await pedido(7032)).toMatchObject({ estado: 'planificado', paradaId: null })
    await confirmar(F)
    expect(renglonesDe(cit)).toEqual([7033])
    expect(odoo.registro('tms.stock.picking', 7032)!.tms_citation_id).toBe(cit)
  })
})

describe('una escritura en Odoo que falla a mitad de camino', () => {
  it('guarda la citación que llegó a crear: si después se saca el camión, se cancela en vez de quedar huérfana', async () => {
    const F = dia(10)
    await nuevosRemitos([
      [7035, 334, 6],
      [7036, 335, 4],
    ])
    const [d35, d36] = [await destino(7035), await destino(7036)]
    for (const vehiculoId of [v.a, v.b]) expect((await api('POST', `/api/planes/${F}/jornadas`, { vehiculoId })).status).toBe(200)
    await asignar(F, [
      [v.a, [d35]],
      [v.b, [d36]],
    ])
    odoo.fallarProxima('action_post', 'Odoo no respondió')
    expect((await confirmar(F)).odoo.escrito).toBe(false)
    const ja = jornadaDe(await plan(F), v.a)
    const citacion = (await jornada(ja.id)).odooCitacionId
    expect(citacion).not.toBeNull()
    expect(renglonesDe(citacion!)).toEqual([7035])

    expect((await api('POST', `/api/planes/${F}/borrador`, {})).status).toBe(200)
    expect((await api('DELETE', `/api/planes/${F}/jornadas/${ja.id}`)).status).toBe(200)
    expect(await jornada(ja.id)).toMatchObject({ estado: 'cancelada', odooCitacionId: citacion })
    // Sus remitos no se esconden: están en un renglón que escribió el TMS.
    await sincronizar()
    expect(await pedido(7035)).toMatchObject({ estado: 'pendiente', paradaId: null })
    await asignar(F, [[v.b, [d35, d36]]])
    const conf = await confirmar(F)
    expect(conf.odoo.escrito).toBe(true)
    expect(odoo.registro('tms.citation', citacion!)!.state).toBe('canceled')
    expect(odoo.tabla('tms.citation').filter((c) => c.date === F && c.transport_id === 592 && c.state !== 'canceled')).toHaveLength(0)
    const avisos = (conf.odoo.detalle as { jornadas: { avisos: string[] }[] }).jornadas.flatMap((j) => j.avisos)
    expect(avisos.some((a) => a.includes('también está'))).toBe(false)
  })
})

describe('el plan en la base', () => {
  it('un plan que vuelve a borrador no se escribe en Odoo aunque alguien lo pida', async () => {
    const [p] = await database.db.select().from(planes).where(eq(planes.fecha, dia(5)))
    expect(p.estado).toBe('borrador')
    const { escribirPlanEnOdoo } = await import('../odoo/escribir')
    const r = await escribirPlanEnOdoo(ctx, p.id)
    expect(r).toMatchObject({ escrito: false, motivo: expect.stringMatching(/borrador/) })
  })
})
