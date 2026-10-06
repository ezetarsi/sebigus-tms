/**
 * Apagar el servidor con una pestaña abierta en /api/vivo: el cierre tiene que terminar enseguida
 * (antes esperaba al stream para siempre y cada reinicio caía en el corte forzado de 20 s).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { crearUsuario } from './auth'
import { loadConfig } from './config'
import { silentLogger } from './log'
import { startServer } from './server'

const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-cierre-'))
afterAll(() => fs.rmSync(carpeta, { recursive: true, force: true }))

describe('cierre del servidor', () => {
  it('con un stream de /api/vivo abierto, close() termina en segundos y cierra la base', async () => {
    const config = loadConfig({ API_PORT: '0', HOST: '127.0.0.1', DATA_DIR: carpeta, ODOO_MODO: 'apagado', OSRM_DEMO: '0', ODOO_CADA_MIN: '0' })
    const running = await startServer({ config, log: silentLogger })
    expect(running.port).toBeGreaterThan(0)
    const base = `http://127.0.0.1:${running.port}`
    await crearUsuario(running.database.db, { usuario: 'mira', nombre: 'Mira', rol: 'monitor', contrasena: 'clave-de-prueba' })
    const r = await fetch(`${base}/api/auth/ingresar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'mira', contrasena: 'clave-de-prueba' }) })
    const cookie = r.headers.get('set-cookie')!.split(';')[0]
    const sse = await fetch(`${base}/api/vivo?canales=pedidos`, { headers: { cookie } })
    const lector = sse.body!.getReader()
    expect(new TextDecoder().decode((await lector.read()).value)).toContain('hola')

    const t0 = Date.now()
    let cerro = false
    const cierre = running.close().then(() => (cerro = true))
    await Promise.race([cierre, new Promise((ok) => setTimeout(ok, 8_000))])
    expect(cerro).toBe(true)
    expect(Date.now() - t0).toBeLessThan(3_000)
    // El stream terminó del lado del servidor (la pestaña reconecta sola cuando vuelve).
    expect((await lector.read()).done).toBe(true)
  })
})
