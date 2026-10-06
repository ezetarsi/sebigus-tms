/**
 * El tema como estado: quien lo usa (el botón del riel, los avisos) se entera de cada cambio y lee
 * el tema que se ve, no el del sistema operativo ni lo que había al dibujarse la primera vez.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aplicarTema, aplicarTemaMapa, reflejarTemaMapa, suscribirTema, suscribirTemaMapa, temaActual, temaMapaActual, temaMapaGuardado } from './tema'

beforeEach(() => {
  const guardado = new Map<string, string>()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', { documentElement: { dataset: { theme: 'dark' } as Record<string, string> }, querySelector: () => null })
  vi.stubGlobal('localStorage', { getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => void guardado.set(k, v), removeItem: (k: string) => void guardado.delete(k) })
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

describe('tema del mapa', () => {
  it('por defecto sigue a la interfaz', () => {
    expect(temaMapaGuardado()).toBe('igual')
    expect(temaMapaActual()).toBe('dark')
    aplicarTema('light')
    expect(temaMapaActual()).toBe('light')
  })

  it('fijado, no cambia con la interfaz; "igual" lo vuelve a atar', () => {
    aplicarTemaMapa('light')
    expect(temaMapaActual()).toBe('light')
    aplicarTema('dark')
    expect(temaActual()).toBe('dark')
    expect(temaMapaActual()).toBe('light')
    aplicarTemaMapa('igual')
    expect(temaMapaGuardado()).toBe('igual')
    expect(temaMapaActual()).toBe('dark')
  })

  it('avisa al mapa tanto si cambia su tema como si cambia la interfaz', () => {
    const vistos: string[] = []
    const dejar = suscribirTemaMapa(() => vistos.push(temaMapaActual()))
    aplicarTemaMapa('light')
    aplicarTema('light')
    aplicarTemaMapa('dark')
    dejar()
    aplicarTemaMapa('igual')
    expect(vistos).toEqual(['light', 'light', 'dark'])
  })

  it('<html data-mapa> sigue al mapa (el vidrio se ajusta a lo que tiene abajo)', () => {
    const html = document.documentElement.dataset
    const dejar = reflejarTemaMapa()
    expect(html.mapa).toBe('dark')
    aplicarTemaMapa('light')
    expect(html.mapa).toBe('light')
    aplicarTemaMapa('igual')
    aplicarTema('light')
    expect(html.mapa).toBe('light')
    aplicarTema('dark')
    expect(html.mapa).toBe('dark')
    dejar()
  })
})
