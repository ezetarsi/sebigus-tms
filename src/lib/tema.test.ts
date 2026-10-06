/**
 * El tema como estado: quien lo usa (el botón del riel, los avisos) se entera de cada cambio y lee
 * el tema que se ve, no el del sistema operativo ni lo que había al dibujarse la primera vez.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aplicarTema, suscribirTema, temaActual } from './tema'

beforeEach(() => {
  const guardado = new Map<string, string>()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', { documentElement: { dataset: { theme: 'dark' } as Record<string, string> }, querySelector: () => null })
  vi.stubGlobal('localStorage', { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => void guardado.set(k, v) })
  // El sistema operativo en claro (lo de fábrica en Windows).
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('light') }))
})
afterEach(() => vi.unstubAllGlobals())

describe('tema', () => {
  it('cada clic del botón avisa y el segundo vuelve al tema de antes', () => {
    const avisos: string[] = []
    const dejar = suscribirTema(() => avisos.push(temaActual()))
    // El botón calcula el próximo tema con lo que se ve AHORA (antes leía lo de la primera vez y se trababa).
    const clic = () => aplicarTema(temaActual() === 'dark' ? 'light' : 'dark')
    clic()
    clic()
    expect(avisos).toEqual(['light', 'dark'])
    dejar()
    clic()
    expect(avisos).toHaveLength(2)
  })

  it('el tema que se ve es el del TMS aunque el sistema operativo esté en claro', () => {
    expect(temaActual()).toBe('dark')
    aplicarTema('system')
    expect(temaActual()).toBe('light')
  })
})
