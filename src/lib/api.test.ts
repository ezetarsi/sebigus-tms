/**
 * Sesión cerrada desde otro lado: un 401 de la API avisa (tms:sin-sesion) para volver a la pantalla
 * de ingreso. No avisa por una contraseña mal puesta al ingresar ni por el chofer (usa su token).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ErrorApi, EVENTO_SIN_SESION } from './api'
import { esperaReintento } from './vivo'

let avisos = 0
beforeEach(() => {
  avisos = 0
  const w = new EventTarget()
  w.addEventListener(EVENTO_SIN_SESION, () => avisos++)
  vi.stubGlobal('window', w)
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Tenés que ingresar.' }), { status: 401 }))
})
afterEach(() => vi.unstubAllGlobals())

describe('sesión cerrada desde otro lado', () => {
  it('un 401 en cualquier pantalla avisa para volver al ingreso', async () => {
    await expect(api('/api/costos?desde=2026-10-01')).rejects.toBeInstanceOf(ErrorApi)
    expect(avisos).toBe(1)
  })

  it('una contraseña mal puesta al ingresar no es una sesión caída', async () => {
    await expect(api('/api/auth/ingresar', { method: 'POST', body: { usuario: 'ana', contrasena: 'mal' } })).rejects.toThrow('Tenés que ingresar.')
    expect(avisos).toBe(0)
  })

  it('el chofer (con su token) tampoco', async () => {
    await expect(api('/api/chofer/jornada', { chofer: 'token' })).rejects.toBeInstanceOf(ErrorApi)
    expect(avisos).toBe(0)
  })

  it('En vivo espacia los reintentos en vez de insistir cada 3 s para siempre', () => {
    expect([0, 1, 2, 3, 4, 5, 10].map(esperaReintento)).toEqual([3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000])
  })
})
