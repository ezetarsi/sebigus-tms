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
import { destinos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import { OdooApagado } from '../odoo/snapshot'

let database: Database
let app: Hono<AppEnv>
let cookie = ''

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  const ctx: Contexto = {
    database,
    config: loadConfig({ DATA_DIR: 'data/test-destinos', ODOO_MODO: 'apagado' }),
    log: silentLogger,
    bus: new Bus(),
    odoo: new OdooApagado(),
    geocodificador: { geocodificar: async () => null },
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
