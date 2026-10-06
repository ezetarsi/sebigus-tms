/**
 * Apagar el servidor (deploy, `systemctl restart`, cambiar una variable):
 * - con una pestaña abierta en /api/vivo, el cierre termina enseguida (antes esperaba al stream para
 *   siempre y cada reinicio caía en el corte forzado de 20 s);
 * - un pedido en curso termina con la base abierta aunque tarde más de 5 s (confirmar un plan escribe
 *   en Odoo y después guarda los ids: si la base se cerraba en el medio, el id se perdía y al
 *   confirmar de nuevo se duplicaba la citación);
 * - los trabajos en segundo plano (y los que esos lancen) también se esperan;
 * - todo con tope: lo que no termina no frena el cierre para siempre.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { crearUsuario } from './auth'
import { loadConfig } from './config'
import { openDatabase } from './db/client'
import { destinos, eventos } from './db/schema'
import type { ResultadoGeo } from './geo/tipos'
import { silentLogger } from './log'
import { PLAZOS_CIERRE, startServer, type RunningServer } from './server'
import { enSegundoPlano } from './trabajos'

const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-cierre-'))
afterAll(() => fs.rmSync(carpeta, { recursive: true, force: true }))
const plazos = { ...PLAZOS_CIERRE }
afterEach(() => Object.assign(PLAZOS_CIERRE, plazos))

const dormir = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
let n = 0

async function arrancar() {
  const dir = path.join(carpeta, `s${++n}`)
  const config = loadConfig({ API_PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, ODOO_MODO: 'apagado', OSRM_DEMO: '0', ODOO_CADA_MIN: '0' })
  const running = await startServer({ config, log: silentLogger })
  const base = `http://127.0.0.1:${running.port}`
  await crearUsuario(running.database.db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba' })
  const r = await fetch(`${base}/api/auth/ingresar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'ana', contrasena: 'clave-de-prueba' }) })
  const cookie = r.headers.get('set-cookie')!.split(';')[0]
  return { running, base, cookie, pglite: path.join(dir, 'pglite') }
}

/** Mide cuánto tarda close() (y si terminó dentro de `tope`). */
async function cerrar(running: RunningServer, tope: number) {
  const t0 = Date.now()
  let cerro = false
  const cierre = running.close().then(() => (cerro = true))
  await Promise.race([cierre, dormir(tope)])
  return { cerro, ms: Date.now() - t0, cierre }
}

/** Un destino para volver a geocodificar, con un geocodificador que tarda `ms` (como Nominatim o Odoo lentos). */
async function destinoLento(running: RunningServer, ms: number | null) {
  const [d] = await running.database.db.insert(destinos).values({ clave: 'dir:prueba 123', nombre: 'Prueba', direccion: 'Prueba 123' }).returning()
  const punto: ResultadoGeo = { lat: -34.61, lng: -58.43, fuente: 'georef', precision: 'exacta', dudosa: false }
  running.ctx.geocodificador = { geocodificar: () => (ms == null ? new Promise<never>(() => {}) : dormir(ms).then(() => punto)) }
  return d.id
}

/** Abre la base que quedó en disco después del cierre (para ver qué se llegó a guardar). */
async function leerDespues(pglite: string) {
  const db = await openDatabase({ pgliteDir: pglite })
  try {
    return {
      destinos: await db.db.select().from(destinos),
      eventos: await db.db.select().from(eventos),
    }
  } finally {
    await db.close()
  }
}

// Cada prueba levanta un servidor con su base (PGlite): con toda la suite en paralelo eso solo puede
// pasar los 30 s de vitest; lo que se mide (el cierre, el pedido lento) tiene sus propios topes.
describe('cierre del servidor', { timeout: 90_000 }, () => {
  it('con un stream de /api/vivo abierto, close() termina en segundos y cierra la base', async () => {
    const { running, base, cookie } = await arrancar()
    expect(running.port).toBeGreaterThan(0)
    const sse = await fetch(`${base}/api/vivo?canales=pedidos`, { headers: { cookie } })
    const lector = sse.body!.getReader()
    expect(new TextDecoder().decode((await lector.read()).value)).toContain('hola')

    const { cerro, ms } = await cerrar(running, 8_000)
    expect(cerro).toBe(true)
    expect(ms).toBeLessThan(3_000)
    // El stream terminó del lado del servidor (la pestaña reconecta sola cuando vuelve).
    expect((await lector.read()).done).toBe(true)
  })

  it('un pedido que tarda más de 5 s termina y guarda antes de que se cierre la base', async () => {
    const { running, base, cookie, pglite } = await arrancar()
    const id = await destinoLento(running, 6_000)
    const pedido = fetch(`${base}/api/destinos/${id}/geocodificar`, { method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json' }, body: '{}' })
    await dormir(300)

    const { cierre } = await cerrar(running, 0)
    const r = await pedido
    // Antes: a los 5 s se cortaba la conexión y la base se cerraba con el handler corriendo.
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ id, lat: -34.61, lng: -58.43 })
    await cierre
    const despues = await leerDespues(pglite)
    expect(despues.destinos.find((d) => d.id === id)).toMatchObject({ lat: -34.61, geoFuente: 'georef' })
    expect(despues.eventos.filter((e) => e.tipo === 'destino.geocodificado')).toHaveLength(1)
  })

  it('si el que pidió ya se fue, el handler igual termina con la base abierta', async () => {
    const { running, base, cookie, pglite } = await arrancar()
    const id = await destinoLento(running, 1_000)
    const corte = new AbortController()
    const pedido = fetch(`${base}/api/destinos/${id}/geocodificar`, { method: 'POST', headers: { cookie, origin: base }, body: '{}', signal: corte.signal }).catch(() => null)
    await dormir(200)
    corte.abort()
    await pedido

    const { cerro } = await cerrar(running, 8_000)
    expect(cerro).toBe(true)
    const despues = await leerDespues(pglite)
    expect(despues.destinos.find((d) => d.id === id)?.lat).toBe(-34.61)
    expect(despues.eventos.filter((e) => e.tipo === 'destino.geocodificado')).toHaveLength(1)
  })

  it('espera los trabajos en segundo plano, también los que esos lanzan mientras tanto', async () => {
    const { running, pglite } = await arrancar()
    const { ctx, database } = running
    const errores: unknown[] = []
    enSegundoPlano(
      ctx,
      'prueba',
      (async () => {
        await dormir(800)
        await database.db.insert(eventos).values({ tipo: 'prueba.primero' })
        // Como sincronizarYUbicar → ubicarPendientes: un trabajo que lanza otro.
        enSegundoPlano(
          ctx,
          'prueba hija',
          dormir(500)
            .then(() => database.db.insert(eventos).values({ tipo: 'prueba.hijo' }))
            .catch((err) => errores.push(err)),
        )
      })().catch((err) => errores.push(err)),
    )
    const { cerro } = await cerrar(running, 8_000)
    expect(cerro).toBe(true)
    expect(errores).toEqual([])
    const tipos = (await leerDespues(pglite)).eventos.map((e) => e.tipo)
    expect(tipos).toEqual(expect.arrayContaining(['prueba.primero', 'prueba.hijo']))
  })

  it('lo que no termina no frena el cierre: corta al vencer el plazo', async () => {
    Object.assign(PLAZOS_CIERRE, { pedidosMs: 400, totalMs: 800 })
    const { running, base, cookie } = await arrancar()
    const id = await destinoLento(running, null)
    const pedido = fetch(`${base}/api/destinos/${id}/geocodificar`, { method: 'POST', headers: { cookie, origin: base }, body: '{}' }).then(
      (r) => r.status,
      () => 'cortado',
    )
    enSegundoPlano(running.ctx, 'nunca termina', new Promise(() => {}))
    await dormir(200)

    const { cerro, ms } = await cerrar(running, 5_000)
    expect(cerro).toBe(true)
    expect(ms).toBeGreaterThanOrEqual(700)
    expect(ms).toBeLessThan(3_000)
    expect(await pedido).toBe('cortado')
  })

  it('lo que llega cuando ya se está apagando no empieza: 503', async () => {
    const { running, base, cookie } = await arrancar()
    running.ctx.trabajos!.cerrar()
    const r = await fetch(`${base}/api/sistema/estado`, { headers: { cookie } })
    expect(r.status).toBe(503)
    expect(((await r.json()) as { error: string }).error).toMatch(/reiniciando/)
    await running.close()
  })
})
