/**
 * El planificador de punta a punta contra PGlite en memoria: plan del día, jornadas, asignación con
 * control de versión, sugerido, confirmación, vuelta a borrador, hojas y citaciones de Odoo.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Hono } from 'hono'
import type { HojaJornada, PlanDia, Propuesta, RespuestaAsignacion, ResultadoConfirmar, Validacion } from '../../shared/planes/tipos'
import { crearApp } from '../app'
import { crearUsuario } from '../auth'
import { Bus, type EventoBus } from '../bus'
import { loadConfig } from '../config'
import type { AppEnv, Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { depositos, destinos, pedidos, transportistas, vehiculos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import type { CitacionOdoo, LecturaOdoo, OdooTms } from '../odoo/tipos'

const FECHA = '2026-10-06'

class OdooFalso implements OdooTms {
  readonly modo = 'snapshot' as const
  readonly escribe = false
  citaciones: CitacionOdoo[] = []
  async leer(): Promise<LecturaOdoo> {
    return { momento: '', remitos: [], contactos: [], transportistas: [], vehiculos: [], servicios: [], citaciones: this.citaciones }
  }
  async escribirJornada(): Promise<never> {
    throw new Error('no escribe')
  }
  async marcarEntrega() {}
  async cerrarCitacion() {}
}

let database: Database
let app: Hono<AppEnv>
let ctx: Contexto
const eventosBus: EventoBus[] = []
const odoo = new OdooFalso()
let cookieAnalista = ''
let cookieMonitor = ''
const ids = { v1: 0, v2: 0, retiro: 0, d: [] as number[], sinPunto: 0 }

async function ingresar(usuario: string): Promise<string> {
  const r = await app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario, contrasena: 'clave-de-prueba' }) })
  expect(r.status).toBe(200)
  return r.headers.get('set-cookie')!.split(';')[0]
}

async function api<T>(metodo: string, ruta: string, body?: unknown, cookie = cookieAnalista): Promise<{ status: number; json: T }> {
  const r = await app.request(ruta, {
    method: metodo,
    headers: { cookie, 'content-type': 'application/json', 'x-pestana': 'prueba' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, json: (await r.json()) as T }
}

const plan = async () => (await api<PlanDia>('GET', `/api/planes/${FECHA}`)).json

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  const bus = new Bus()
  bus.escuchar(['*'], (e) => eventosBus.push(e))
  ctx = {
    database,
    config: loadConfig({ DATA_DIR: 'data/test-planes' }),
    log: silentLogger,
    bus,
    odoo,
    geocodificador: { geocodificar: async () => null },
    motor: new MotorDistancia(),
  }
  app = crearApp(ctx)
  const db = database.db
  await crearUsuario(db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba' })
  await crearUsuario(db, { usuario: 'mira', nombre: 'Mira', rol: 'monitor', contrasena: 'clave-de-prueba' })
  cookieAnalista = await ingresar('ana')
  cookieMonitor = await ingresar('mira')

  await db.insert(depositos).values({ nombre: 'PLS', lat: -34.67, lng: -58.42, principal: true })
  const [t] = await db.insert(transportistas).values({ nombre: 'BENTO', reparte: true, odooId: 209 }).returning()
  const vs = await db
    .insert(vehiculos)
    .values([
      { nombre: 'Camión Bento 121', transportistaId: t.id, odooId: 592 },
      { nombre: 'Camión Bento 122', transportistaId: t.id, odooId: 594, capacidadBultos: 300 },
      { nombre: 'RETIRO CABIFY', transportistaId: t.id, odooId: 609, esRetiro: true },
    ])
    .returning()
  ids.v1 = vs[0].id
  ids.v2 = vs[1].id
  ids.retiro = vs[2].id
  // Cinco destinos por Pompeya/Barracas y uno sin ubicar.
  const puntos = [
    [-34.645, -58.41],
    [-34.65, -58.4],
    [-34.64, -58.39],
    [-34.62, -58.38],
    [-34.6, -58.42],
  ]
  for (const [i, [lat, lng]] of puntos.entries()) {
    const [d] = await db
      .insert(destinos)
      .values({ clave: `dir:destino ${i}`, nombre: `Destino ${i + 1}`, direccion: `Calle ${i + 1}`, lat, lng, esExpreso: i === 0 })
      .returning()
    ids.d.push(d.id)
    await db.insert(pedidos).values([
      { nombre: `R/${i}A`, destinoId: d.id, bultos: 20 + i, fechaCarga: new Date('2026-10-05T12:00:00Z') },
      { nombre: `R/${i}B`, destinoId: d.id, bultos: 5, fechaCarga: new Date('2026-09-28T12:00:00Z') },
    ])
  }
  const [sp] = await db.insert(destinos).values({ clave: 'dir:sin punto', nombre: 'Sin punto', direccion: 'Nadie sabe 123' }).returning()
  ids.sinPunto = sp.id
  await db.insert(pedidos).values({ nombre: 'R/X', destinoId: sp.id, bultos: 3 })
})

afterAll(async () => {
  await database?.close()
})

describe('plan del día', () => {
  it('se crea solo, con los pendientes agrupados por destino y los vehículos de reparto', async () => {
    const d = await plan()
    expect(d.plan.fecha).toBe(FECHA)
    expect(d.plan.estado).toBe('borrador')
    expect(d.jornadas).toEqual([])
    expect(d.destinos).toHaveLength(6)
    const d1 = d.destinos.find((x) => x.id === ids.d[0])!
    expect(d1.remitos).toBe(2)
    expect(d1.bultos).toBe(25)
    // Expreso: atención de expreso (25) + 0,25 por bulto.
    expect(d1.atencionMin).toBeCloseTo(31.3, 1)
    // Un remito cargado hace 8 días: urgente.
    expect(d1.prioridad).toBe(3)
    expect(d.vehiculos.map((v) => v.id).sort()).toEqual([ids.v1, ids.v2].sort())
    expect(d.parametros.trafico.length).toBeGreaterThan(0)
  })

  it('rechaza una fecha inválida', async () => {
    expect((await api('GET', '/api/planes/2026-13-45')).status).toBe(400)
  })

  it('la matriz tiene el depósito y los destinos con punto', async () => {
    const { json: m } = await api<{ nodos: number[]; duracion: number[][] }>('GET', `/api/planes/${FECHA}/matriz`)
    expect(m.nodos).toHaveLength(5)
    expect(m.duracion).toHaveLength(6)
    expect(m.duracion[0][1]).toBeGreaterThan(0)
  })
})

describe('jornadas', () => {
  it('suma camiones con los valores de Configuración y del vehículo', async () => {
    let r = await api<PlanDia>('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: ids.v1 })
    expect(r.status).toBe(200)
    r = await api<PlanDia>('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: ids.v2 })
    const [j1, j2] = r.json.jornadas
    expect(j1.inicioMin).toBe(420)
    expect(j1.capacidadBultos).toBe(400)
    expect(j1.costoServicio).toBe(676_141)
    expect(j1.costoHoraExtra).toBe(67_614)
    expect(j1.color).toBe('#df1484')
    expect(j2.color).toBe('#00a8e2')
    expect(j2.capacidadBultos).toBe(300)
    // Recién sumado y sin paradas no cuesta.
    expect(j1.opt.citada).toBe(false)
    expect(r.json.vehiculos.find((v) => v.id === ids.v1)!.enPlan).toBe(true)
  })

  it('no repite un vehículo ni acepta un retiro', async () => {
    expect((await api('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: ids.v1 })).status).toBe(409)
    expect((await api('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: ids.retiro })).status).toBe(422)
  })

  it('edita la hora de citación y el modo de fin; la hora extra sigue el % del servicio', async () => {
    const d = await plan()
    const j = d.jornadas[1]
    const r = await api<PlanDia>('PATCH', `/api/planes/${FECHA}/jornadas/${j.id}`, { inicioMin: 450, finModo: 'deposito', costoServicio: 500_000 })
    expect(r.status).toBe(200)
    const e = r.json.jornadas.find((x) => x.id === j.id)!
    expect(e.inicioMin).toBe(450)
    expect(e.finModo).toBe('deposito')
    expect(e.costoHoraExtra).toBe(50_000)
    expect(r.json.plan.version).toBeGreaterThan(d.plan.version)
  })

  it('el monitor mira pero no edita', async () => {
    expect((await api('GET', `/api/planes/${FECHA}`, undefined, cookieMonitor)).status).toBe(200)
    expect((await api('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: ids.v1 }, cookieMonitor)).status).toBe(403)
    expect((await api('PUT', `/api/planes/${FECHA}/asignacion`, { version: 1, jornadas: [] }, cookieMonitor)).status).toBe(403)
  })
})

describe('asignación', () => {
  it('guarda paradas, ETAs y remitos, y avisa por el bus', async () => {
    const d = await plan()
    const [j1, j2] = d.jornadas
    const [a, b, c] = ids.d
    eventosBus.length = 0
    const r = await api<RespuestaAsignacion>('PUT', `/api/planes/${FECHA}/asignacion`, {
      version: d.plan.version,
      jornadas: [
        { jornadaId: j1.id, vueltas: [[{ destinoId: a, fija: true }, { destinoId: b }], [{ destinoId: c, ordenFijo: true }]] },
        { jornadaId: j2.id, vueltas: [] },
      ],
    })
    expect(r.status).toBe(200)
    expect(r.json.version).toBe(d.plan.version + 1)
    expect(r.json.paradas).toHaveLength(3)
    const pa = r.json.paradas.find((p) => p.destinoId === a)!
    expect(pa.vuelta).toBe(1)
    expect(pa.orden).toBe(1)
    expect(pa.fija).toBe(true)
    expect(pa.etaLlegada).toBeGreaterThan(420 + 45)
    const pc = r.json.paradas.find((p) => p.destinoId === c)!
    expect(pc.vuelta).toBe(2)
    expect(pc.fija).toBe(true)
    expect(pc.ordenFijo).toBe(true)
    // La segunda vuelta sale después de volver y cargar.
    expect(pc.etaLlegada!).toBeGreaterThan(r.json.paradas.find((p) => p.destinoId === b)!.etaSalida!)

    const desp = await plan()
    expect(desp.plan.version).toBe(r.json.version)
    const remitosA = desp.pedidos.filter((p) => p.destinoId === a)
    expect(remitosA.every((p) => p.paradaId === pa.id)).toBe(true)
    const filas = await database.db.select().from(pedidos).where(eq(pedidos.destinoId, a))
    expect(filas.every((p) => p.estado === 'planificado')).toBe(true)
    const jp = desp.jornadas.find((x) => x.id === j1.id)!.plan!
    expect(jp.paradas).toBe(3)
    expect(jp.vueltas[0].paradas[0].id).toBe(String(pa.id))
    expect(jp.costo.servicio).toBe(676_141)
    expect(eventosBus.some((e) => e.canal === `plan:${FECHA}` && e.tipo === 'plan-actualizado' && e.origen === 'prueba')).toBe(true)
  })

  it('con una versión vieja devuelve 409 y la versión actual', async () => {
    const d = await plan()
    const r = await api<{ error: string; detalle: { version: number } }>('PUT', `/api/planes/${FECHA}/asignacion`, { version: d.plan.version - 1, jornadas: [] })
    expect(r.status).toBe(409)
    expect(r.json.detalle.version).toBe(d.plan.version)
    // No tocó nada.
    expect((await plan()).paradas).toHaveLength(3)
  })

  it('mover y sacar: conserva el id de la parada que queda y lo que sale vuelve a pendiente', async () => {
    const d = await plan()
    const [j1, j2] = d.jornadas
    const [a, b, c] = ids.d
    const idA = d.paradas.find((p) => p.destinoId === a)!.id
    const r = await api<RespuestaAsignacion>('PUT', `/api/planes/${FECHA}/asignacion`, {
      version: d.plan.version,
      jornadas: [
        { jornadaId: j1.id, vueltas: [[{ destinoId: a }, { destinoId: ids.sinPunto }]] },
        { jornadaId: j2.id, vueltas: [[{ destinoId: b }, { destinoId: a }]] },
      ],
    })
    expect(r.status).toBe(200)
    expect(r.json.descartados).toEqual([ids.sinPunto])
    // `a` está repetido: gana la primera aparición.
    expect(r.json.paradas.map((p) => p.destinoId).sort()).toEqual([a, b].sort())
    expect(r.json.paradas.find((p) => p.destinoId === a)!.id).toBe(idA)
    const filasC = await database.db.select().from(pedidos).where(eq(pedidos.destinoId, c))
    expect(filasC.every((p) => p.estado === 'pendiente' && p.paradaId == null)).toBe(true)
    const filasB = await database.db.select().from(pedidos).where(eq(pedidos.destinoId, b))
    expect(filasB.every((p) => p.estado === 'planificado' && p.paradaId === r.json.paradas.find((x) => x.destinoId === b)!.id)).toBe(true)
  })

  it('un camión que no es del plan se rechaza', async () => {
    const d = await plan()
    const r = await api('PUT', `/api/planes/${FECHA}/asignacion`, { version: d.plan.version, jornadas: [{ jornadaId: 99999, vueltas: [] }] })
    expect(r.status).toBe(422)
  })
})

describe('sugerido', () => {
  it('completar: deja lo asignado donde está, suma los pendientes y no guarda', async () => {
    const d = await plan()
    const antes = d.paradas.map((p) => p.id).sort()
    const r = await api<Propuesta>('POST', `/api/planes/${FECHA}/sugerir`, { modo: 'completar' })
    expect(r.status).toBe(200)
    const p = r.json
    const j1 = p.asignacion.find((a) => a.jornadaId === d.jornadas[0].id)!
    expect(j1.vueltas[0][0].destinoId).toBe(ids.d[0])
    const todos = p.asignacion.flatMap((a) => a.vueltas.flat().map((it) => it.destinoId))
    for (const id of ids.d) expect(todos).toContain(id)
    expect(p.despues.sinAsignar).toBe(0)
    expect(p.antes.sinAsignar).toBe(3)
    expect(p.despues.paradas).toBe(5)
    expect(p.despues.costo).toBeGreaterThan(0)
    expect((await plan()).paradas.map((x) => x.id).sort()).toEqual(antes)
  })

  it('usa la asignación de pantalla si se manda, y respeta los camiones elegidos', async () => {
    const d = await plan()
    const [j1, j2] = d.jornadas
    const r = await api<Propuesta>('POST', `/api/planes/${FECHA}/sugerir`, {
      modo: 'reoptimizar',
      jornadaIds: [j1.id],
      destinoIds: [ids.d[3]],
      asignacion: [
        { jornadaId: j1.id, vueltas: [[{ destinoId: ids.d[0], fija: true }]] },
        { jornadaId: j2.id, vueltas: [[{ destinoId: ids.d[1] }]] },
      ],
    })
    expect(r.status).toBe(200)
    const a2 = r.json.asignacion.find((a) => a.jornadaId === j2.id)!
    expect(a2.vueltas).toEqual([[{ destinoId: ids.d[1], fija: false, ordenFijo: false }]])
    const a1 = r.json.asignacion.find((a) => a.jornadaId === j1.id)!
    expect(a1.vueltas.flat().map((x) => x.destinoId).sort()).toEqual([ids.d[0], ids.d[3]].sort())
    expect(a1.vueltas.flat().find((x) => x.destinoId === ids.d[0])!.fija).toBe(true)
  })

  it('orden: mismas paradas, otro orden', async () => {
    const d = await plan()
    const j1 = d.jornadas[0]
    const r = await api<Propuesta>('POST', `/api/planes/${FECHA}/sugerir`, {
      modo: 'orden',
      jornadaIds: [j1.id],
      asignacion: [{ jornadaId: j1.id, vueltas: [[ids.d[3], ids.d[0], ids.d[4], ids.d[1]].map((destinoId) => ({ destinoId }))] }],
    })
    expect(r.status).toBe(200)
    const a1 = r.json.asignacion.find((a) => a.jornadaId === j1.id)!
    expect(a1.vueltas.flat().map((x) => x.destinoId).sort()).toEqual([ids.d[3], ids.d[0], ids.d[4], ids.d[1]].sort())
    expect(r.json.despues.metros).toBeLessThanOrEqual(r.json.antes.metros + 1)
  })
})

describe('confirmar', () => {
  it('no confirma con un camión vacío ni con una parada fuera de horario', async () => {
    let d = await plan()
    const [j1, j2] = d.jornadas
    await api('PUT', `/api/planes/${FECHA}/asignacion`, {
      version: d.plan.version,
      jornadas: [
        { jornadaId: j1.id, vueltas: [[{ destinoId: ids.d[0] }, { destinoId: ids.d[1] }]] },
        { jornadaId: j2.id, vueltas: [] },
      ],
    })
    let v = (await api<Validacion>('GET', `/api/planes/${FECHA}/validar`)).json
    expect(v.errores.some((e) => e.includes('no tiene paradas'))).toBe(true)
    // Un destino que recibe de 6 a 7: imposible.
    await database.db.update(destinos).set({ ventanas: [{ desde: 360, hasta: 420 }] }).where(eq(destinos.id, ids.d[2]))
    d = await plan()
    await api('PUT', `/api/planes/${FECHA}/asignacion`, {
      version: d.plan.version,
      jornadas: [
        { jornadaId: j1.id, vueltas: [[{ destinoId: ids.d[0] }, { destinoId: ids.d[1] }]] },
        { jornadaId: j2.id, vueltas: [[{ destinoId: ids.d[2] }]] },
      ],
    })
    v = (await api<Validacion>('GET', `/api/planes/${FECHA}/validar`)).json
    expect(v.errores.some((e) => e.includes('recibe 06:00–07:00'))).toBe(true)
    d = await plan()
    const r = await api<{ error: string }>('POST', `/api/planes/${FECHA}/confirmar`, { version: d.plan.version })
    expect(r.status).toBe(422)
    expect((await plan()).plan.estado).toBe('borrador')
    await database.db.update(destinos).set({ ventanas: [] }).where(eq(destinos.id, ids.d[2]))
  })

  it('confirma: códigos de 6 dígitos, remitos planificados y Odoo (apagado) informado', async () => {
    const d = await plan()
    const r = await api<ResultadoConfirmar>('POST', `/api/planes/${FECHA}/confirmar`, { version: d.plan.version })
    expect(r.status).toBe(200)
    expect(r.json.jornadas).toHaveLength(2)
    for (const j of r.json.jornadas) expect(j.codigo).toMatch(/^\d{6}$/)
    expect(r.json.jornadas[0].codigo).not.toBe(r.json.jornadas[1].codigo)
    expect(r.json.odoo.escrito).toBe(false)
    expect(r.json.odoo.motivo).toBeTruthy()
    const desp = await plan()
    expect(desp.plan.estado).toBe('confirmado')
    expect(desp.plan.confirmadoPor).toBe('Ana')
    expect(desp.jornadas.every((j) => j.estado === 'confirmada' && j.opt.citada)).toBe(true)
    const filas = await database.db.select().from(pedidos).where(eq(pedidos.destinoId, ids.d[2]))
    expect(filas.every((p) => p.estado === 'planificado')).toBe(true)
    // Confirmado: no se edita la ruta, sí el chofer.
    expect((await api('PUT', `/api/planes/${FECHA}/asignacion`, { version: desp.plan.version, jornadas: [] })).status).toBe(409)
    expect((await api('PATCH', `/api/planes/${FECHA}/jornadas/${desp.jornadas[0].id}`, { inicioMin: 400 })).status).toBe(409)
    expect((await api('PATCH', `/api/planes/${FECHA}/jornadas/${desp.jornadas[0].id}`, { choferNombre: 'Rubén' })).status).toBe(200)
  })

  it('hoja de ruta en orden y hoja de carga al revés', async () => {
    const d = await plan()
    const j1 = d.jornadas[0]
    const ruta = (await api<HojaJornada>('GET', `/api/planes/${FECHA}/jornadas/${j1.id}/hoja?tipo=ruta`)).json
    const carga = (await api<HojaJornada>('GET', `/api/planes/${FECHA}/jornadas/${j1.id}/hoja?tipo=carga`)).json
    expect(ruta.jornada.chofer).toBe('Rubén')
    expect(ruta.jornada.codigo).toMatch(/^\d{6}$/)
    expect(ruta.vueltas[0].paradas.map((p) => p.destino.id)).toEqual([ids.d[0], ids.d[1]])
    expect(carga.vueltas[0].paradas.map((p) => p.destino.id)).toEqual([ids.d[1], ids.d[0]])
    expect(ruta.vueltas[0].paradas[0].remitos).toHaveLength(2)
    expect(ruta.vueltas[0].bultos).toBe(25 + 26)
    expect(ruta.vueltas[0].paradas[0].eta).toBeGreaterThan(420)
  })

  it('vuelve a borrador conservando los códigos', async () => {
    const antes = await plan()
    const r = await api<PlanDia>('POST', `/api/planes/${FECHA}/borrador`, {})
    expect(r.status).toBe(200)
    expect(r.json.plan.estado).toBe('borrador')
    expect(r.json.jornadas.map((j) => j.codigo)).toEqual(antes.jornadas.map((j) => j.codigo))
    expect(r.json.jornadas.every((j) => j.estado === 'borrador')).toBe(true)
  })

  it('quitar un camión devuelve sus remitos a pendientes', async () => {
    const d = await plan()
    const j2 = d.jornadas[1]
    const r = await api<PlanDia>('DELETE', `/api/planes/${FECHA}/jornadas/${j2.id}`)
    expect(r.status).toBe(200)
    expect(r.json.jornadas).toHaveLength(1)
    const filas = await database.db.select().from(pedidos).where(eq(pedidos.destinoId, ids.d[2]))
    expect(filas.every((p) => p.estado === 'pendiente' && p.paradaId == null)).toBe(true)
  })
})

describe('citaciones de Odoo', () => {
  it('trae las de la fecha y, si no hay, dice cuál fue la última', async () => {
    odoo.citaciones = [
      { id: 900, name: 'CT/900', date: '2026-10-02', empresa_id: 209, transport_id: 594, service_id: 10, area: 'pg', hour_citation: 7, hour_arrival: null, extra_hours: null, tolls_quantity: null, amount_service: 600_000, amount_extra_hours: null, tolls_amount: null, amount_total: null, state: 'completed', observations: null },
      { id: 901, name: 'CT/901', date: '2026-10-07', empresa_id: 209, transport_id: 594, service_id: 10, area: 'pg', hour_citation: 6.5, hour_arrival: null, extra_hours: null, tolls_quantity: null, amount_service: 610_000, amount_extra_hours: null, tolls_amount: null, amount_total: null, state: 'draft', observations: null },
      { id: 902, name: 'CT/902', date: '2026-10-07', empresa_id: 216, transport_id: 609, service_id: 11, area: 'pg', hour_citation: 7, hour_arrival: null, extra_hours: null, tolls_quantity: null, amount_service: null, amount_extra_hours: null, tolls_amount: null, amount_total: null, state: 'draft', observations: null },
    ]
    let r = await api<{ resultado: { creadas: number; ultimaFecha: string | null; encontradas: number } }>('POST', `/api/planes/${FECHA}/citaciones`, {})
    expect(r.json.resultado.encontradas).toBe(0)
    expect(r.json.resultado.ultimaFecha).toBe('2026-10-02')
    r = await api('POST', `/api/planes/2026-10-07/citaciones`, {})
    expect(r.status).toBe(200)
    expect(r.json.resultado.creadas).toBe(1)
    const d = (await api<PlanDia>('GET', '/api/planes/2026-10-07')).json
    expect(d.jornadas).toHaveLength(1)
    expect(d.jornadas[0].odooCitacionId).toBe(901)
    expect(d.jornadas[0].inicioMin).toBe(390)
    expect(d.jornadas[0].costoServicio).toBe(610_000)
    // Ya citada: se paga aunque no lleve nada.
    expect(d.jornadas[0].opt.citada).toBe(true)
    // Copiar las de otro día no las vincula.
    const copia = await api<{ resultado: { creadas: number } }>('POST', `/api/planes/2026-10-08/citaciones`, { desdeFecha: '2026-10-02' })
    expect(copia.json.resultado.creadas).toBe(1)
    const d8 = (await api<PlanDia>('GET', '/api/planes/2026-10-08')).json
    expect(d8.jornadas[0].odooCitacionId).toBeNull()
  })
})
