/**
 * CSRF: con la cookie de sesión, un pedido que escribe tiene que salir de la misma página del TMS.
 * Otro subdominio de sebigus.com.ar es "el mismo sitio" para SameSite=Lax: eso solo no alcanza.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { crearApp } from './app'
import { crearUsuario } from './auth'
import { Bus } from './bus'
import { loadConfig } from './config'
import type { AppEnv } from './contexto'
import { openDatabase, type Database } from './db/client'
import { usuarios } from './db/schema'
import { MotorDistancia } from './geo/motores'
import { silentLogger } from './log'
import { OdooApagado } from './odoo/snapshot'

const TMS = 'https://tms.sebigus.com.ar'
let database: Database
let app: Hono<AppEnv>
let cookie = ''

// Lo que arma un <form enctype="text/plain"> con un campo llamado `{"usuario":"…","a":"` y valor `"}`.
const cuerpoForm = (usuario: string) => `{"usuario":"${usuario}","nombre":"X","rol":"admin","a":"="}`
const crearAdmin = (usuario: string, headers: Record<string, string>) =>
  app.request(`${TMS}/api/usuarios`, { method: 'POST', headers: { cookie, host: 'tms.sebigus.com.ar', ...headers }, body: cuerpoForm(usuario) })
const existe = async (usuario: string) => (await database.db.select().from(usuarios).where(eq(usuarios.usuario, usuario))).length > 0

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  app = crearApp({
    database,
    config: loadConfig({ NODE_ENV: 'production', DATA_DIR: 'data/test-app', ODOO_MODO: 'apagado', STATIC_DIR: 'data/test-app/sin-web' }),
    log: silentLogger,
    bus: new Bus(),
    odoo: new OdooApagado(),
    geocodificador: { geocodificar: async () => null },
    motor: new MotorDistancia(),
  })
  await crearUsuario(database.db, { usuario: 'jefa', nombre: 'Jefa', rol: 'admin', contrasena: 'clave-de-prueba' })
  const r = await app.request(`${TMS}/api/auth/ingresar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'jefa', contrasena: 'clave-de-prueba' }) })
  cookie = r.headers.get('set-cookie')!.split(';')[0]
})

afterAll(async () => {
  await database.close()
})

describe('CSRF', () => {
  it('un formulario text/plain desde otro subdominio no crea un admin', async () => {
    const r = await crearAdmin('intruso', { 'content-type': 'text/plain', origin: 'https://otra.sebigus.com.ar', 'sec-fetch-site': 'same-site' })
    expect(r.status).toBe(403)
    expect(await existe('intruso')).toBe(false)
  })

  it('tampoco sin Sec-Fetch-Site (navegadores viejos): manda el Origin', async () => {
    const r = await crearAdmin('intruso2', { 'content-type': 'text/plain', origin: 'https://otra.sebigus.com.ar' })
    expect(r.status).toBe(403)
    expect(await existe('intruso2')).toBe(false)
  })

  it('ni un formulario sin Origin', async () => {
    const r = await crearAdmin('intruso3', { 'content-type': 'application/x-www-form-urlencoded' })
    expect(r.status).toBe(403)
  })

  it('desde la misma página sí (Sec-Fetch-Site u Origin propio)', async () => {
    expect((await crearAdmin('ana', { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' })).status).toBe(201)
    expect((await crearAdmin('beto', { 'content-type': 'application/json', origin: TMS })).status).toBe(201)
  })

  it('sin cookie no se mira (la app del chofer desde https://localhost, el WMS)', async () => {
    const r = await app.request(`${TMS}/api/chofer/ingresar`, {
      method: 'POST',
      headers: { origin: 'https://localhost', 'sec-fetch-site': 'cross-site', 'content-type': 'text/plain' },
      body: JSON.stringify({ codigo: '999999' }),
    })
    expect(r.status).toBe(404)
  })
})
