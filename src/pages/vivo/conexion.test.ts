/**
 * El tiempo real de En vivo: avisa cuándo está conectado y cuándo no, y una conexión que queda
 * colgada sin avisar (sin latido del servidor) se reabre sola.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { conectarVivo, CONEXION_COLGADA_MS } from '@/lib/vivo'

class FuenteFalsa {
  static todas: FuenteFalsa[] = []
  oyentes = new Map<string, ((m: { data: string }) => void)[]>()
  onerror: (() => void) | null = null
  cerrada = false
  constructor(readonly url: string) {
    FuenteFalsa.todas.push(this)
  }
  addEventListener(tipo: string, fn: (m: { data: string }) => void) {
    this.oyentes.set(tipo, [...(this.oyentes.get(tipo) ?? []), fn])
  }
  emitir(tipo: string, data = '{}') {
    for (const fn of this.oyentes.get(tipo) ?? []) fn({ data })
  }
  close() {
    this.cerrada = true
  }
}

const original = { es: globalThis.EventSource, fetch: globalThis.fetch }
beforeEach(() => {
  vi.useFakeTimers()
  FuenteFalsa.todas = []
  globalThis.EventSource = FuenteFalsa as unknown as typeof EventSource
  globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch
})
afterEach(() => {
  vi.useRealTimers()
  globalThis.EventSource = original.es
  globalThis.fetch = original.fetch
})

describe('conexión en tiempo real de En vivo', () => {
  it('avisa que está conectado con el saludo, los eventos y el latido; y cuando se corta', () => {
    const estados: boolean[] = []
    const recibidos: unknown[] = []
    const cerrar = conectarVivo('vivo', { recibir: (e) => recibidos.push(e), conexion: (a) => estados.push(a) })
    const es = FuenteFalsa.todas[0]
    es.emitir('hola')
    es.emitir('evento', JSON.stringify({ canal: 'vivo', tipo: 'posicion', datos: {} }))
    es.emitir('latido', '1')
    expect(estados).toEqual([true, true, true])
    expect(recibidos).toHaveLength(1)
    es.onerror?.()
    expect(estados.at(-1)).toBe(false)
    cerrar()
  })

  it('si deja de llegar el latido (la conexión quedó colgada sin error), la reabre sola', () => {
    const estados: boolean[] = []
    const cerrar = conectarVivo('vivo', { recibir: () => {}, conexion: (a) => estados.push(a) })
    FuenteFalsa.todas[0].emitir('hola')
    vi.advanceTimersByTime(CONEXION_COLGADA_MS + 10_000)
    expect(FuenteFalsa.todas[0].cerrada).toBe(true)
    expect(FuenteFalsa.todas).toHaveLength(2)
    expect(estados).toEqual([true, false])
    FuenteFalsa.todas[1].emitir('hola')
    expect(estados.at(-1)).toBe(true)
    cerrar()
  })

  it('con el latido llegando no se reabre', () => {
    const cerrar = conectarVivo('vivo', { recibir: () => {} })
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(25_000)
      FuenteFalsa.todas[0].emitir('latido', '1')
    }
    expect(FuenteFalsa.todas).toHaveLength(1)
    cerrar()
  })
})
