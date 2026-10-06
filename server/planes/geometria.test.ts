/**
 * El dibujo por calle de las vueltas guardadas: vale para sus PUNTOS. Si se corrige el pin de un
 * destino o se mueve el depósito, el dibujo viejo no se sirve más (tampoco después de reiniciar) y se
 * rehace; y la línea recta de cuando OSRM no respondía no queda guardada.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Hono } from 'hono'
import type { GeometriaVuelta, PlanDia, RespuestaAsignacion } from '../../shared/planes/tipos'
import { crearApp } from '../app'
import { crearUsuario } from '../auth'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { AppEnv, Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { depositos, destinos, jornadas, pedidos, vehiculos } from '../db/schema'
import { MotorOsrm } from '../geo/motores'
import type { LatLng, MotorRuteo } from '../geo/tipos'
import { silentLogger } from '../log'
import type { LecturaOdoo, OdooTms } from '../odoo/tipos'
import { PAUSA_MS, saludDe } from './matriz'

const FECHA = '2026-10-07'

const odoo: OdooTms = {
  modo: 'snapshot',
  escribe: false,
  leer: async (): Promise<LecturaOdoo> => ({ momento: '', remitos: [], contactos: [], transportistas: [], vehiculos: [], servicios: [], citaciones: [] }),
  escribirJornada: async () => {
    throw new Error('no escribe')
  },
  marcarEntrega: async () => {},
  cerrarCitacion: async () => {},
}

/** Un OSRM de mentira: el recorrido pasa por cada punto con un punto intermedio entre cada par. Se puede "caer". */
function osrmFalso() {
  const estado = { caido: false, rutas: 0, pedidos: 0 }
  const fetchFalso = (async (url: string | URL) => {
    estado.pedidos++
    if (estado.caido) throw new Error('ECONNREFUSED')
    const u = new URL(String(url))
    if (u.pathname.includes('/table/')) {
      // La tabla (la usa la prueba de si OSRM volvió): 60 s entre puntos distintos.
      const fuentes = (u.searchParams.get('sources') ?? '').split(';')
      const destinos = (u.searchParams.get('destinations') ?? '').split(';')
      const t = fuentes.map((a) => destinos.map((b) => (a === b ? 0 : 60)))
      return new Response(JSON.stringify({ code: 'Ok', durations: t, distances: t }), { status: 200 })
    }
    estado.rutas++
    const ps = u.pathname
      .split('/')
      .pop()!
      .split(';')
      .map((c) => c.split(',').map(Number) as [number, number])
    const coords: [number, number][] = []
    ps.forEach((c, i) => {
      if (i > 0) coords.push([(ps[i - 1][0] + c[0]) / 2, (ps[i - 1][1] + c[1]) / 2 + 0.001])
      coords.push(c)
    })
    return new Response(JSON.stringify({ code: 'Ok', routes: [{ geometry: { coordinates: coords } }] }), { status: 200 })
  }) as typeof fetch
  return { estado, motor: new MotorOsrm('http://osrm.test', silentLogger, { fetch: fetchFalso }) }
}

let database: Database
/** El servidor que dibujó primero (con la caché en memoria de los puntos viejos). */
let app0: Hono<AppEnv>
const { estado: osrm, motor } = osrmFalso()
let cookie = ''
const ids = { d: [] as number[], deposito: 0, jornada: 0 }

/** Un servidor sobre la misma base (crear otro = reiniciar: la caché en memoria arranca vacía). */
function servidor(m: MotorRuteo = motor, bus = new Bus()): Hono<AppEnv> {
  const ctx: Contexto = {
    database,
    config: loadConfig({ DATA_DIR: 'data/test-geometria' }),
    log: silentLogger,
    bus,
    odoo,
    geocodificador: { geocodificar: async () => null },
    motor: m,
  }
  return crearApp(ctx)
}

async function api<T>(app: Hono<AppEnv>, metodo: string, ruta: string, body?: unknown): Promise<T> {
  const r = await app.request(ruta, {
    method: metodo,
    headers: { cookie, 'content-type': 'application/json', 'x-pestana': 'prueba' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  expect(r.status).toBeLessThan(300)
  return (await r.json()) as T
}

/** Lo que devuelve GET /geometria, esperando a que termine de dibujarse en segundo plano. */
async function geometria(app: Hono<AppEnv>, hasta: (gs: GeometriaVuelta[]) => boolean): Promise<GeometriaVuelta[]> {
  let gs: GeometriaVuelta[] = []
  for (let i = 0; i < 50; i++) {
    gs = await api<GeometriaVuelta[]>(app, 'GET', `/api/planes/${FECHA}/geometria`)
    if (hasta(gs)) return gs
    await new Promise((r) => setTimeout(r, 20))
  }
  return gs
}

const ultimo = (g: GeometriaVuelta | undefined) => g?.coords[g.coords.length - 1]
const enLng = (p: LatLng): [number, number] => [Number(p.lng.toFixed(6)), Number(p.lat.toFixed(6))]

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  const db = database.db
  await crearUsuario(db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba' })
  const app = servidor()
  app0 = app
  const r = await app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'ana', contrasena: 'clave-de-prueba' }) })
  cookie = r.headers.get('set-cookie')!.split(';')[0]

  const [dep] = await db.insert(depositos).values({ nombre: 'PLS', lat: -34.67, lng: -58.42, principal: true }).returning()
  ids.deposito = dep.id
  const [v] = await db.insert(vehiculos).values({ nombre: 'Camión 1' }).returning()
  for (const [i, [lat, lng]] of [
    [-34.645, -58.41],
    [-34.65, -58.4],
  ].entries()) {
    const [d] = await db.insert(destinos).values({ clave: `dir:${i}`, nombre: `Destino ${i + 1}`, direccion: `Calle ${i + 1}`, lat, lng }).returning()
    ids.d.push(d.id)
    await db.insert(pedidos).values({ nombre: `R/${i}`, destinoId: d.id, bultos: 10 })
  }
  const dia = await api<PlanDia>(app, 'POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: v.id })
  ids.jornada = dia.jornadas[0].id
  // Una vuelta: depósito → destino 1 → destino 2 (se libera en la última, no vuelve).
  await api<RespuestaAsignacion>(app, 'PUT', `/api/planes/${FECHA}/asignacion`, {
    version: dia.plan.version,
    jornadas: [{ jornadaId: ids.jornada, vueltas: [[{ destinoId: ids.d[0] }, { destinoId: ids.d[1] }]] }],
  })
  // Queda dibujado y guardado en la jornada.
  await geometria(app, (gs) => gs.length === 1)
  for (let i = 0; i < 50; i++) {
    const [j] = await db.select().from(jornadas).where(eq(jornadas.id, ids.jornada))
    if (j.geometriaPuntos?.length) break
    await new Promise((r) => setTimeout(r, 20))
  }
})

afterAll(async () => {
  await database?.close()
})

describe('dibujo guardado de las vueltas', () => {
  it('se guarda con los puntos con los que se dibujó', async () => {
    const [j] = await database.db.select().from(jornadas).where(eq(jornadas.id, ids.jornada))
    expect(j.geometria).toHaveLength(1)
    expect(j.geometriaPuntos).toEqual(['-34.670000,-58.420000;-34.645000,-58.410000;-34.650000,-58.400000'])
  })

  it('después de reiniciar sirve lo guardado si los puntos son los mismos (sin volver a pedirlo)', async () => {
    const rutas = osrm.rutas
    const gs = await api<GeometriaVuelta[]>(servidor(), 'GET', `/api/planes/${FECHA}/geometria`)
    expect(gs).toHaveLength(1)
    expect(ultimo(gs[0])).toEqual([-58.4, -34.65])
    expect(osrm.rutas).toBe(rutas)
  })

  it('al corregir el pin de un destino asignado no se sirve más el recorrido viejo: se rehace', async () => {
    const nuevo = { lat: -34.66, lng: -58.43 }
    await database.db.update(destinos).set(nuevo).where(eq(destinos.id, ids.d[1]))
    // Con el mismo servidor y con uno reiniciado (sólo con lo guardado en la base).
    for (const app of [app0, servidor()]) {
      const inmediato = await api<GeometriaVuelta[]>(app, 'GET', `/api/planes/${FECHA}/geometria`)
      for (const g of inmediato) expect(ultimo(g)).toEqual(enLng(nuevo))
      const gs = await geometria(app, (x) => x.length === 1)
      expect(ultimo(gs[0])).toEqual(enLng(nuevo))
    }
    // Y queda guardado el dibujo nuevo con sus puntos.
    for (let i = 0; i < 50; i++) {
      const [j] = await database.db.select().from(jornadas).where(eq(jornadas.id, ids.jornada))
      if (j.geometriaPuntos?.[0]?.endsWith('-34.660000,-58.430000')) return
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error('no se guardó el dibujo con el punto nuevo')
  })

  it('al mover el depósito, se avisa a Planificar abierto y las vueltas no salen más desde el punto viejo', async () => {
    const nuevo = { lat: -34.7, lng: -58.45 }
    // Desde Configuración: Planificar abierto se entera por el canal 'pedidos' (y rehace matriz y dibujo).
    const bus = new Bus()
    const avisos: string[] = []
    bus.escuchar(['pedidos'], (e) => avisos.push(e.tipo))
    await api(servidor(motor, bus), 'PATCH', `/api/depositos/${ids.deposito}`, nuevo)
    expect(avisos).toContain('deposito-editado')
    const app = servidor()
    const inmediato = await api<GeometriaVuelta[]>(app, 'GET', `/api/planes/${FECHA}/geometria`)
    for (const g of inmediato) expect(g.coords[0]).toEqual(enLng(nuevo))
    const gs = await geometria(app, (x) => x.length === 1)
    expect(gs[0].coords[0]).toEqual(enLng(nuevo))
  })

  it('la línea recta de cuando OSRM no respondía no queda guardada: al volver, se dibuja por calle', async () => {
    const app = servidor()
    osrm.caido = true
    const pedido = { destinoIds: [ids.d[0]], vuelve: true }
    // Sin OSRM no hay dibujo por calle (la web muestra la línea recta y lo vuelve a pedir después).
    expect(await api<GeometriaVuelta | null>(app, 'POST', `/api/planes/${FECHA}/geometria`, pedido)).toBeNull()

    // Durante la pausa no se le pregunta (si estuviera colgado, nadie espera su timeout).
    const pedidos = osrm.pedidos
    expect(await api<GeometriaVuelta | null>(app, 'POST', `/api/planes/${FECHA}/geometria`, { destinoIds: [ids.d[1]], vuelve: true })).toBeNull()
    expect(osrm.pedidos).toBe(pedidos)

    // Volvió y pasó la pausa: se lo prueba y se dibuja por calle.
    osrm.caido = false
    const ahora = Date.now() + PAUSA_MS + 1
    const reloj = vi.spyOn(Date, 'now').mockImplementation(() => ahora)
    try {
      const g = await api<GeometriaVuelta | null>(app, 'POST', `/api/planes/${FECHA}/geometria`, pedido)
      // Depósito → destino → depósito, con un punto intermedio entre cada par: por calle.
      expect(g?.coords).toHaveLength(5)
    } finally {
      reloj.mockRestore()
      await saludDe(motor).esperarPrueba()
    }
  })
})
