/**
 * El azar de la demo, con semilla (los tests lo fijan; la demo de verdad usa la hora). Envuelve el del optimizador.
 */
import { barajar, crearAzar as azarBase, entero } from '../../shared/optimizador/azar'

export type Azar = {
  /** [0, 1) */
  (): number
  /** Entero entre `desde` y `hasta`, los dos incluidos. */
  entre(desde: number, hasta: number): number
  /** Real entre `desde` y `hasta`. */
  real(desde: number, hasta: number): number
  elegir<T>(xs: readonly T[]): T
  /** Elige con pesos: [[valor, peso], …]. */
  pesado<T>(xs: readonly (readonly [T, number])[]): T
  /** true con probabilidad p. */
  chance(p: number): boolean
  mezclar<T>(xs: T[]): T[]
  /** Normal aproximada (suma de uniformes). */
  normal(media: number, desvio: number): number
}

export function crearAzar(semilla: number = Date.now()): Azar {
  const r = azarBase(semilla)
  const a = (() => r()) as Azar
  a.entre = (desde, hasta) => desde + entero(r, hasta - desde + 1)
  a.real = (desde, hasta) => desde + r() * (hasta - desde)
  a.elegir = (xs) => xs[entero(r, xs.length)]
  a.pesado = (xs) => {
    const total = xs.reduce((s, [, p]) => s + p, 0)
    let x = r() * total
    for (const [v, p] of xs) {
      x -= p
      if (x <= 0) return v
    }
    return xs[xs.length - 1][0]
  }
  a.chance = (p) => r() < p
  a.mezclar = (xs) => barajar(r, xs)
  a.normal = (media, desvio) => media + desvio * (r() + r() + r() + r() + r() + r() - 3) / Math.sqrt(0.5)
  return a
}
