/**
 * Destinos por la API: lo que guarda el analista queda como lo usan los demás módulos.
 */
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { crearApp } from '../app'
import { crearUsuario } from '../auth'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { AppEnv, Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { destinos, pedidos } from '../db/schema'
import type { DireccionGeo } from '../geo/tipos'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import { OdooApagado } from '../odoo/snapshot'

let database: Database
let app: Hono<AppEnv>
let cookie = ''
/** Lo que el geocodificador de prueba encuentra (por texto) y a quién le preguntaron, con qué opciones. */
const encontrables = new Map<string, { lat: number; lng: number }>()
const preguntas: { texto: string; sinCache: boolean }[] = []

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  const ctx: Contexto = {
    database,
    config: loadConfig({ DATA_DIR: 'data/test-destinos', ODOO_MODO: 'apagado' }),
    log: silentLogger,
    bus: new Bus(),
    odoo: new OdooApagado(),
    geocodificador: {
      geocodificar: async (d: DireccionGeo, o?: { sinCache?: boolean }) => {
        preguntas.push({ texto: d.texto, sinCache: o?.sinCache === true })
        const p = encontrables.get(d.texto)
        return p ? { ...p, fuente: 'georef' as const, precision: 'exacta' as const, dudosa: false, normalizada: d.texto } : null
      },
    },
    motor: new MotorDistancia(),
  }
  app = crearApp(ctx)
  await crearUsuario(database.db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba' })
  const r = await app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'ana', contrasena: 'clave-de-prueba' }) })
  cookie = r.headers.get('set-cookie')!.split(';')[0]
})
afterAll(async () => database?.close())

describe('PATCH /api/destinos/:id', () => {
  it('guarda los requisitos en su código, como las habilidades de Flota (aunque los mande otro cliente)', async () => {
    const [d] = await database.db.insert(destinos).values({ clave: 'dir:once', nombre: 'Mercería de Once', direccion: 'Larrea 400, CABA' }).returning()
    const r = await app.request(`/api/destinos/${d.id}`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ requiere: ['Entra a Once', 'entra_a_once', 'Hidrogrúa', ' '] }),
    })
    expect(r.status).toBe(200)
    // "Entra a Once" es la habilidad 'once' de Flota (no una 'entra_once' aparte que ningún vehículo tiene).
    expect(((await r.json()) as { requiere: string[] }).requiere).toEqual(['once', 'hidrogrua'])
  })
})

const pedir = (ruta: string, init: RequestInit = {}) => app.request(ruta, { ...init, headers: { cookie, 'content-type': 'application/json', ...init.headers } })

describe('GET /api/destinos', () => {
  it('bultosPorPlanificar: lo que Planificar ofrece para un camión (pendientes sin parada y no entregados, sin retiros)', async () => {
    const [d] = await database.db.insert(destinos).values({ clave: 'dir:roma', nombre: 'NUEVA ROMA SRL', direccion: 'Pasteur 142, CABA' }).returning()
    await database.db.insert(pedidos).values([
      { nombre: 'RI/1', destinoId: d.id, bultos: 25, estado: 'pendiente', tipoEntrega: 'reparto_propio' },
      { nombre: 'RI/2', destinoId: d.id, bultos: 59, estado: 'pendiente', tipoEntrega: 'reparto_propio' },
      // Planificado en una hoja de ruta de Odoo: no lo ofrece Planificar.
      { nombre: 'RI/3', destinoId: d.id, bultos: 31, estado: 'planificado', tipoEntrega: 'reparto_propio' },
      // Un retiro no va en camión.
      { nombre: 'RI/4', destinoId: d.id, bultos: 7, estado: 'pendiente', tipoEntrega: 'retiro' },
      // Lo que no se entregó vuelve a ofrecerse.
      { nombre: 'RI/5', destinoId: d.id, bultos: 4, estado: 'no_entregado', tipoEntrega: 'reparto_propio' },
      { nombre: 'RI/6', destinoId: d.id, bultos: 100, estado: 'entregado', tipoEntrega: 'reparto_propio' },
    ])
    const filas = (await (await pedir('/api/destinos')).json()) as { destino: { id: number }; bultosPendientes: number; bultosPorPlanificar: number }[]
    const f = filas.find((x) => x.destino.id === d.id)!
    expect(f.bultosPendientes).toBe(25 + 59 + 31 + 7)
    expect(f.bultosPorPlanificar).toBe(25 + 59 + 4)
  })
})

describe('POST /api/destinos/ubicar ("Ubicar N" de la pantalla)', () => {
  it('vuelve a buscar TODOS los que no tienen punto (tengan o no remitos), sin el caché, y dice cuántos intentó', async () => {
    const [conRemitos] = await database.db.insert(destinos).values({ clave: 'dir:a', nombre: 'Con remitos', direccion: 'Pergamino 3751, CABA' }).returning()
    const [sinRemitos] = await database.db.insert(destinos).values({ clave: 'dir:b', nombre: 'Sin remitos', direccion: 'Larrea 410, CABA' }).returning()
    const [perdido] = await database.db
      .insert(destinos)
      .values({ clave: 'dir:c', nombre: 'Perdido', direccion: 'Calle 844 2439, San Francisco Solano', geoRevisar: true, geoMotivo: 'No se encontró la dirección' })
      .returning()
    await database.db.insert(pedidos).values({ nombre: 'RI/9', destinoId: conRemitos.id, bultos: 3, estado: 'pendiente', tipoEntrega: 'reparto_propio' })
    encontrables.set('Pergamino 3751, CABA', { lat: -34.66, lng: -58.43 })
    encontrables.set('Larrea 410, CABA', { lat: -34.6, lng: -58.4 })
    const sinPunto = (await database.db.select().from(destinos)).filter((d) => d.lat == null).length
    preguntas.length = 0
    const r = await pedir('/api/destinos/ubicar', { method: 'POST', body: '{}' })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ ubicados: 2, intentados: sinPunto })
    expect(preguntas.map((p) => p.texto)).toEqual(expect.arrayContaining(['Pergamino 3751, CABA', 'Larrea 410, CABA', 'Calle 844 2439, San Francisco Solano']))
    expect(preguntas.every((p) => p.sinCache)).toBe(true)
    const ahora = await database.db.select().from(destinos)
    expect(ahora.find((d) => d.id === sinRemitos.id)).toMatchObject({ lat: -34.6, geoFuente: 'georef' })
    // El que no aparece queda sin punto, con el motivo (y la ficha dice que se buscó).
    expect(ahora.find((d) => d.id === perdido.id)).toMatchObject({ lat: null, geoRevisar: true })
  })
})
