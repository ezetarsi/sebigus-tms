/**
 * Cuando OSRM no responde, el motor estima por distancia para no frenar a nadie; pero esa estimación
 * no se guarda como si fuera de OSRM (ni la matriz en memoria, ni el dibujo, ni el regreso): cuando
 * OSRM vuelve, se usa lo de OSRM.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { Contexto } from '../contexto'
import type { Database } from '../db/client'
import { depositos, destinos, jornadas, paradas, planes, vehiculos } from '../db/schema'
import { importarHistoria } from '../costos'
import { baseDePrueba, lecturaChica } from '../costos/prueba-base'
import { estimarRegresos } from '../costos/regreso'
import type { Logger } from '../log'
import { silentLogger } from '../log'
import { aplicarLectura, ultimaLectura } from '../odoo/sincronizar'
import { OdooApagado } from '../odoo/snapshot'
import { dibujarPlan, dibujarSecuencia, geometriaDelPlan } from '../planes/geometria'
import { CacheMatriz } from '../planes/matriz'
import { MotorDistancia, MotorOsrm } from './motores'
import type { Geocodificador, LatLng } from './tipos'

/**
 * Un OSRM de mentira que se puede apagar: tiempos de 999 s y un recorrido de 5 puntos por tramo.
 * `aislados`: puntos sin camino por calle ("lng,lat" como van en la URL): la ruta que los toca da 400
 * NoRoute, como OSRM. `tabla`: 'NoSegment' la rechaza (400), 503 es una caída.
 */
function osrmFalso() {
  const estado = { arriba: false, pedidos: 0, rutas: 0, aislados: new Set<string>(), tabla: 'ok' as 'ok' | 'NoSegment' | 503 }
  const fetch: typeof globalThis.fetch = async (entrada) => {
    estado.pedidos++
    if (!estado.arriba) throw new TypeError('fetch failed (ECONNREFUSED)')
    const url = new URL(String(entrada))
    const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } })
    if (url.pathname.startsWith('/table/')) {
      if (estado.tabla === 503) return new Response('Service Unavailable', { status: 503 })
      if (estado.tabla === 'NoSegment') return json({ code: 'NoSegment', message: 'Could not find a matching segment for coordinate 1' }, 400)
      const fuentes = (url.searchParams.get('sources') ?? '').split(';')
      const destinosT = (url.searchParams.get('destinations') ?? '').split(';')
      const m = fuentes.map((a) => destinosT.map((b) => (a === b ? 0 : 999)))
      return json({ code: 'Ok', durations: m, distances: m.map((f) => f.map((x) => x * 10)) })
    }
    if (url.pathname.startsWith('/route/')) {
      estado.rutas++
      const textos = url.pathname.split('/').at(-1)!.split(';')
      if (textos.some((t) => estado.aislados.has(t))) return json({ code: 'NoRoute', message: 'Impossible route between points' }, 400)
      const ps = textos.map((t) => t.split(',').map(Number) as [number, number])
      const c: [number, number][] = [[ps[0][0] + 0.0001, ps[0][1]]]
      for (let i = 0; i < ps.length - 1; i++) {
        const [a, b] = [ps[i], ps[i + 1]]
        for (const t of [0.25, 0.5, 0.75, 1]) c.push([a[0] + (b[0] - a[0]) * t + 0.0001, a[1] + (b[1] - a[1]) * t])
      }
      return json({ code: 'Ok', routes: [{ geometry: { coordinates: c } }] })
    }
    return new Response('no', { status: 404 })
  }
  return { estado, fetch }
}

/** Cómo va un punto en la URL de OSRM. */
const enUrl = (x: LatLng) => `${x.lng.toFixed(6)},${x.lat.toFixed(6)}`

/** Un logger que anota lo que avisa. */
function loggerAnotado() {
  const lineas: string[] = []
  const log: Logger = { ...silentLogger, warn: (m: string) => void lineas.push(`warn ${m}`), info: (m: string) => void lineas.push(`info ${m}`) }
  return { log, lineas }
}

const p = (i: number): LatLng => ({ lat: -34.6 - i * 0.01, lng: -58.4 + i * 0.013 })

describe('MotorOsrm cuando OSRM no responde', () => {
  it('estima por distancia y lo dice; cuando vuelve, responde OSRM', async () => {
    const o = osrmFalso()
    const motor = new MotorOsrm('http://osrm.falso', silentLogger, { fetch: o.fetch, pausaTrasFalloMs: 0 })
    const caido = await motor.matriz([p(0), p(1)])
    expect(caido.estimada).toBe(true)
    expect(caido.duracion).toEqual((await new MotorDistancia().matriz([p(0), p(1)])).duracion)
    expect((await motor.geometria([p(0), p(1)])).estimada).toBe(true)
    expect((await motor.tabla([p(0)], [p(1)])).estimada).toBe(true)

    o.estado.arriba = true
    const vuelto = await motor.matriz([p(0), p(1)])
    expect(vuelto.estimada).toBeFalsy()
    expect(vuelto.duracion[0][1]).toBe(999)
    expect((await motor.geometria([p(0), p(1)])).estimada).toBeFalsy()
  })

  it('avisa cada caída (no sólo la primera) y cuando vuelve', async () => {
    const o = osrmFalso()
    const { log, lineas } = loggerAnotado()
    const motor = new MotorOsrm('http://osrm.falso', log, { fetch: o.fetch, pausaTrasFalloMs: 0 })
    await motor.matriz([p(0), p(1)])
    await motor.matriz([p(0), p(1)])
    o.estado.arriba = true
    await motor.matriz([p(0), p(1)])
    o.estado.arriba = false
    await motor.matriz([p(0), p(1)])
    expect(lineas.map((l) => l.split(' ')[0])).toEqual(['warn', 'info', 'warn'])
  })

  it('después de una falla, por un rato estima sin volver a esperar a OSRM', async () => {
    const o = osrmFalso()
    const motor = new MotorOsrm('http://osrm.falso', silentLogger, { fetch: o.fetch, pausaTrasFalloMs: 60_000 })
    await motor.matriz([p(0), p(1)])
    const pedidos = o.estado.pedidos
    o.estado.arriba = true
    expect((await motor.matriz([p(0), p(1)])).estimada).toBe(true)
    expect(o.estado.pedidos).toBe(pedidos)
  })
})

describe('MotorOsrm cuando OSRM anda pero rechaza un pedido', () => {
  it('un NoRoute no deja a OSRM como caído: sólo el tramo sin camino va en línea recta', async () => {
    const o = osrmFalso()
    o.estado.arriba = true
    const { log, lineas } = loggerAnotado()
    // Con 60 s de pausa: si el rechazo se tomara como caída, la matriz de después saldría estimada sin preguntar.
    const motor = new MotorOsrm('http://osrm.falso', log, { fetch: o.fetch, pausaTrasFalloMs: 60_000 })
    const aislado = p(3)
    o.estado.aislados.add(enUrl(aislado))
    const g = await motor.geometria([p(0), p(1), aislado])
    expect(g.estimada).toBeFalsy()
    // p0 → p1 por calle (5 puntos) y p1 → aislado derecho (1 más).
    expect(g).toHaveLength(6)
    expect(g[1][0]).not.toBe(p(0).lng)
    expect(g.at(-1)).toEqual([aislado.lng, aislado.lat])

    const antes = o.estado.pedidos
    const m = await motor.matriz([p(0), p(1)])
    expect(m.estimada).toBeFalsy()
    expect(m.duracion[0][1]).toBe(999)
    expect(o.estado.pedidos).toBe(antes + 1)
    expect(lineas.some((l) => l.includes('no respondió'))).toBe(false)

    // El tramo sin camino se avisa una vez, no en cada dibujo.
    await motor.geometria([p(0), p(1), aislado])
    expect(lineas.filter((l) => l.includes('no encuentra camino'))).toHaveLength(1)
  })

  it('una tabla rechazada (NoSegment) sale estimada, pero el pedido siguiente vuelve a ir a OSRM', async () => {
    const o = osrmFalso()
    o.estado.arriba = true
    o.estado.tabla = 'NoSegment'
    const { log, lineas } = loggerAnotado()
    const motor = new MotorOsrm('http://osrm.falso', log, { fetch: o.fetch, pausaTrasFalloMs: 60_000 })
    expect((await motor.matriz([p(0), p(1)])).estimada).toBe(true)
    expect(lineas.some((l) => l.includes('no respondió'))).toBe(false)
    o.estado.tabla = 'ok'
    const m = await motor.matriz([p(0), p(1)])
    expect(m.estimada).toBeFalsy()
    expect(m.duracion[0][1]).toBe(999)
  })

  it('un 503 sí es una caída: estima un rato sin volver a preguntar', async () => {
    const o = osrmFalso()
    o.estado.arriba = true
    o.estado.tabla = 503
    const { log, lineas } = loggerAnotado()
    const motor = new MotorOsrm('http://osrm.falso', log, { fetch: o.fetch, pausaTrasFalloMs: 60_000 })
    expect((await motor.matriz([p(0), p(1)])).estimada).toBe(true)
    o.estado.tabla = 'ok'
    const pedidos = o.estado.pedidos
    expect((await motor.matriz([p(0), p(1)])).estimada).toBe(true)
    expect(o.estado.pedidos).toBe(pedidos)
    expect(lineas.filter((l) => l.includes('no respondió'))).toHaveLength(1)
  })
})

describe('la matriz en memoria del planificador', () => {
  it('no se queda con la estimación: cuando OSRM vuelve, la pide de nuevo', async () => {
    const o = osrmFalso()
    const cache = new CacheMatriz(new MotorOsrm('http://osrm.falso', silentLogger, { fetch: o.fetch, pausaTrasFalloMs: 0 }))
    o.estado.arriba = true
    const conOsrm = await cache.matriz([p(0), p(1)])
    expect(conOsrm.duracion[0][1]).toBe(999)
    // Se cae y aparece un destino nuevo: lo nuevo es estimado (y así se marca).
    o.estado.arriba = false
    const mezclada = await cache.matriz([p(0), p(1), p(2)])
    expect(mezclada.estimada).toBe(true)
    expect(mezclada.duracion[0][1]).toBe(999)
    expect(mezclada.duracion[0][2]).not.toBe(999)
    // Vuelve: lo que era estimado se pide otra vez y queda todo de OSRM.
    o.estado.arriba = true
    const despues = await cache.matriz([p(0), p(1), p(2)])
    expect(despues.estimada).toBeFalsy()
    expect(despues.duracion).toEqual([
      [0, 999, 999],
      [999, 0, 999],
      [999, 999, 0],
    ])
  })
})

describe('el dibujo por calle y el regreso', () => {
  let database: Database
  let ctx: Contexto
  const o = osrmFalso()

  beforeAll(async () => {
    database = await baseDePrueba()
    const geocodificador: Geocodificador = {
      async geocodificar(d) {
        const n = Number(/CALLE (\d+)/.exec(d.texto)?.[1] ?? NaN)
        return Number.isFinite(n) ? { lat: -34.6037 - n * 0.01, lng: -58.3816, fuente: 'georef', precision: 'exacta', dudosa: false } : null
      },
    }
    const odoo = new OdooApagado()
    ctx = {
      database,
      config: loadConfig({ DATA_DIR: 'data/pruebas-osrm', ODOO_MODO: 'apagado' }),
      log: silentLogger,
      bus: new Bus(),
      odoo,
      geocodificador,
      motor: new MotorOsrm('http://osrm.falso', silentLogger, { fetch: o.fetch, pausaTrasFalloMs: 0 }),
    }
    await database.db.insert(depositos).values({ nombre: 'PLS', direccion: '', lat: -34.6037, lng: -58.3816, principal: true })
    const l = lecturaChica()
    await aplicarLectura(database.db, l)
    ultimaLectura.set(odoo, l)
    await importarHistoria(ctx)
    // importarHistoria ya larga el cálculo de los regresos (con OSRM caído): que termine.
    await estimarRegresos(ctx)
  })
  afterAll(async () => database?.close())

  it('la línea recta de cuando OSRM no responde no se guarda como dibujo por calle', async () => {
    const [a, b] = await database.db
      .insert(destinos)
      .values([
        { clave: 'dir:a', nombre: 'A', direccion: 'A 1', lat: -34.62, lng: -58.4 },
        { clave: 'dir:b', nombre: 'B', direccion: 'B 2', lat: -34.64, lng: -58.42 },
      ])
      .returning()
    const pedido = { destinoIds: [a.id, b.id], vuelve: false }
    o.estado.arriba = false
    // Sin OSRM no hay dibujo por calle: la web dibuja la recta punteada.
    expect(await dibujarSecuencia(ctx, '2026-10-06', pedido)).toBeNull()
    o.estado.arriba = true
    const g = await dibujarSecuencia(ctx, '2026-10-06', pedido)
    expect(g?.coords.length).toBeGreaterThan(3)
  })

  it('una vuelta con un tramo sin camino (NoRoute) se dibuja una vez y no se vuelve a pedir en cada consulta', async () => {
    const [a, b] = await database.db
      .insert(destinos)
      .values([
        { clave: 'dir:iso-a', nombre: 'Iso A', direccion: 'A 10', lat: -34.66, lng: -58.43 },
        { clave: 'dir:iso-b', nombre: 'Iso B (aislado)', direccion: 'B 20', lat: -34.68, lng: -58.47 },
      ])
      .returning()
    o.estado.arriba = true
    o.estado.aislados.add(enUrl({ lat: b.lat!, lng: b.lng! }))
    try {
      const pedido = { destinoIds: [a.id, b.id], vuelve: false }
      const g = await dibujarSecuencia(ctx, '2026-10-07', pedido)
      expect(g?.coords.length).toBeGreaterThan(3)
      expect(g?.coords.at(-1)).toEqual([b.lng, b.lat])
      const rutas = o.estado.rutas
      expect(await dibujarSecuencia(ctx, '2026-10-07', pedido)).toEqual(g)
      expect(o.estado.rutas).toBe(rutas)
    } finally {
      o.estado.aislados.clear()
    }
  })

  it('una recta que quedó guardada como dibujo de una jornada (de antes) se vuelve a pedir a OSRM', async () => {
    const db = database.db
    const [dep] = await db.select().from(depositos)
    const [plan] = await db.insert(planes).values({ fecha: '2026-10-08', depositoId: dep.id }).returning()
    const [v] = await db.insert(vehiculos).values({ nombre: 'Camión recto' }).returning()
    const [c] = await db.insert(destinos).values({ clave: 'dir:c', nombre: 'C', direccion: 'C 3', lat: -34.63, lng: -58.45 }).returning()
    const recta: [number, number][] = [
      [dep.lng, dep.lat],
      [c.lng!, c.lat!],
    ]
    const [j] = await db.insert(jornadas).values({ planId: plan.id, vehiculoId: v.id, color: '#df1484', redondeo: { tipo: 'exacto' }, geometria: [recta] }).returning()
    await db.insert(paradas).values({ jornadaId: j.id, destinoId: c.id, vuelta: 1, orden: 1 })
    o.estado.arriba = true
    // La primera vez no se sirve la recta: se encola el dibujo por calle, que queda guardado.
    expect(await geometriaDelPlan(ctx, plan.id)).toEqual([])
    await dibujarPlan(ctx, plan.id)
    const g = await geometriaDelPlan(ctx, plan.id)
    expect(g).toHaveLength(1)
    expect(g[0].coords.length).toBeGreaterThan(2)
    const [guardada] = await db.select().from(jornadas).where(eq(jornadas.id, j.id))
    expect(guardada.geometria?.[0].length).toBeGreaterThan(2)
  })

  it('el regreso estimado sin OSRM queda como "distancia" y se recalcula cuando OSRM vuelve', async () => {
    o.estado.arriba = false
    const regreso = async () => (await database.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 101)))[0].odoo?.regreso as { motor?: string; medioMin?: number; firma?: string }
    expect(await regreso()).toMatchObject({ motor: 'distancia', firma: expect.stringMatching(/^distancia;/) })
    o.estado.arriba = true
    expect(await estimarRegresos(ctx)).toBeGreaterThan(0)
    expect(await regreso()).toMatchObject({ motor: 'osrm', firma: expect.stringMatching(/^osrm;/) })
    // Ya está al día: no se vuelve a calcular.
    expect(await estimarRegresos(ctx)).toBe(0)
  })
})

