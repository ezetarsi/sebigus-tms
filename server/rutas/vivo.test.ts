/**
 * /api/vivo (Server-Sent Events): el stream se corta cuando la sesión deja de valer y al apagar.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Hono } from 'hono'
import { crearApp } from '../app'
import { crearUsuario } from '../auth'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { AppEnv, Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import { OdooApagado } from '../odoo/snapshot'
import { AJUSTES_VIVO, cortarVivo } from './vivo'

let database: Database
let app: Hono<AppEnv>
let ctx: Contexto
const json = { 'content-type': 'application/json' }
const ajustes = { ...AJUSTES_VIVO }

async function ingresar(usuario: string) {
  const r = await app.request('/api/auth/ingresar', { method: 'POST', headers: json, body: JSON.stringify({ usuario, contrasena: 'clave-de-prueba' }) })
  expect(r.status).toBe(200)
  return r.headers.get('set-cookie')!.split(';')[0]
}

/** Abre el stream y devuelve una función que lee lo que llegue (o 'fin' si se cortó, o 'nada' si no llegó nada a tiempo). */
async function abrir(cookie: string, canales = 'pedidos') {
  const r = await app.request(`/api/vivo?canales=${canales}`, { headers: { cookie } })
  expect(r.status).toBe(200)
  const lector = r.body!.getReader()
  const texto = new TextDecoder()
  const leer = async (ms = 2000): Promise<string> => {
    let t: NodeJS.Timeout | undefined
    const nada = new Promise<'nada'>((ok) => (t = setTimeout(() => ok('nada'), ms)))
    const r = await Promise.race([lector.read(), nada])
    clearTimeout(t)
    if (r === 'nada') return 'nada'
    return r.done ? 'fin' : texto.decode(r.value)
  }
  expect(await leer()).toContain('event: hola')
  return { leer, cerrar: () => lector.cancel() }
}

const publicarDatoPrivado = () => ctx.bus.publicar({ canal: 'pedidos', tipo: 'destino-editado', datos: { direccion: 'Av. Siempreviva 742', telefono: '11-5555-5555' } })

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  ctx = {
    database,
    config: loadConfig({ DATA_DIR: 'data/test-vivo', ODOO_MODO: 'apagado' }),
    log: silentLogger,
    bus: new Bus(),
    odoo: new OdooApagado(),
    geocodificador: { geocodificar: async () => null },
    motor: new MotorDistancia(),
  }
  app = crearApp(ctx)
  await crearUsuario(database.db, { usuario: 'jefa', nombre: 'Jefa', rol: 'admin', contrasena: 'clave-de-prueba' })
  for (const u of ['ana', 'beto', 'caro']) await crearUsuario(database.db, { usuario: u, nombre: u, rol: 'analista', contrasena: 'clave-de-prueba' })
})

afterEach(() => Object.assign(AJUSTES_VIVO, ajustes))
afterAll(async () => {
  await database.close()
})

describe('/api/vivo', () => {
  it('con la sesión vigente llegan los eventos', async () => {
    const s = await abrir(await ingresar('ana'))
    publicarDatoPrivado()
    expect(await s.leer()).toContain('Siempreviva')
    await s.cerrar()
  })

  it('si el admin desactiva al usuario, el stream abierto se corta y no recibe más datos', async () => {
    AJUSTES_VIVO.revalidarMs = 0
    const admin = await ingresar('jefa')
    const s = await abrir(await ingresar('beto'))
    const lista = (await (await app.request('/api/usuarios', { headers: { cookie: admin } })).json()) as { id: number; usuario: string }[]
    const id = lista.find((u) => u.usuario === 'beto')!.id
    const r = await app.request(`/api/usuarios/${id}`, { method: 'PATCH', headers: { ...json, cookie: admin }, body: JSON.stringify({ activo: false }) })
    expect(r.status).toBe(200)
    publicarDatoPrivado()
    const llego = await s.leer()
    expect(llego).not.toContain('Siempreviva')
    expect(llego).toBe('fin')
  })

  it('si sale (desde otra pestaña), el latido lo nota y corta', async () => {
    AJUSTES_VIVO.latidoMs = 50
    const cookie = await ingresar('caro')
    const s = await abrir(cookie)
    await app.request('/api/auth/salir', { method: 'POST', headers: { ...json, cookie } })
    let ultimo = ''
    for (let i = 0; i < 10 && ultimo !== 'fin'; i++) ultimo = await s.leer(500)
    expect(ultimo).toBe('fin')
  })

  it('al apagar, cortarVivo termina los streams abiertos', async () => {
    const s = await abrir(await ingresar('jefa'))
    cortarVivo(ctx)
    expect(await s.leer()).toBe('fin')
  })
})
