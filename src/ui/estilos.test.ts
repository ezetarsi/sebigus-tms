/**
 * Los colores del tema (styles.css): un pedazo con otro data-theme que el de <html> (el ingreso, siempre oscuro)
 * tiene que tomar sus propios colores, y cada tema tiene su sombra.
 */
import { describe, expect, it } from 'vitest'

// Leído del disco (los tests corren en Node; la configuración web no trae los tipos de Node).
const modulo: string = 'node:fs'
const { readFileSync } = (await import(/* @vite-ignore */ modulo)) as { readFileSync: (ruta: URL, cod: 'utf8') => string }
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')

const bloque = (selector: string) => {
  const i = css.indexOf(selector)
  return i < 0 ? '' : css.slice(i, css.indexOf('}', i))
}

describe('tokens del tema', () => {
  it('los colores que cambian con el tema son inline (se resuelven en cada elemento, no una vez en :root)', () => {
    const enLinea = bloque('@theme inline {')
    for (const t of ['fondo', 'superficie', 'superficie-2', 'borde', 'texto', 'suave', 'tenue', 'vidrio']) {
      expect(enLinea).toContain(`--color-${t}: var(--t-${t});`)
      expect(bloque('@theme {')).not.toContain(`--color-${t}:`)
    }
    expect(enLinea).toContain('--shadow-flota: var(--t-sombra-flota);')
  })

  it('el claro tiene una sombra propia, más suave que la del oscuro', () => {
    const claro = bloque("[data-theme='light'] {")
    const oscuro = bloque("[data-theme='dark'] {")
    expect(claro).toMatch(/--t-sombra-flota:/)
    expect(oscuro).toMatch(/--t-sombra-flota: 0 18px 50px -12px rgb\(0 0 0 \/ 0\.55\)/)
    const alfa = Number(/--t-sombra-flota: [^;]*?\/ ([\d.]+)\)/.exec(claro)?.[1])
    expect(alfa).toBeLessThan(0.3)
  })
})

describe('el mapa (MapLibre)', () => {
  it('su CSS va en una capa debajo de las utilidades: si va suelto, las clases de Tailwind no lo pueden pisar', () => {
    // Planificar corre los controles del mapa arriba de la línea de tiempo con [&_.maplibregl-ctrl-bottom-right]:bottom-…
    expect(css).toMatch(/@import 'maplibre-gl\/dist\/maplibre-gl\.css' layer\(components\);/)
    expect(css).not.toMatch(/@import 'maplibre-gl\/dist\/maplibre-gl\.css';/)
  })

  it('los créditos (texto y enlaces) van del color del tema del mapa, no del negro de MapLibre', () => {
    expect(bloque('.maplibregl-ctrl.maplibregl-ctrl-attrib,')).toContain('color: var(--t-sobre-mapa, var(--t-suave));')
  })

  it('lo que va directo sobre el mapa sigue al tema del mapa (puede no ser el de la interfaz)', () => {
    // Con el salto de línea adelante: "[data-theme='dark'][data-mapa='light'] {" (el vidrio) también lo contiene.
    expect(bloque("\n[data-mapa='light'] {")).toContain('--t-sobre-mapa: #5d5466;')
    expect(bloque("\n[data-mapa='dark'] {")).toContain('--t-sobre-mapa: #a9abb9;')
  })
})
