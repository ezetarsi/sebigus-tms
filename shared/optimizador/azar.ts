/** Azar con semilla (mulberry32): misma semilla, misma secuencia, en el servidor y en la web. */
export function crearAzar(semilla: number): () => number {
  let a = semilla >>> 0 || 0x9e3779b9
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Entero en [0, n). */
export function entero(azar: () => number, n: number): number {
  return Math.min(n - 1, Math.floor(azar() * n))
}

export function barajar<T>(azar: () => number, xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const k = entero(azar, i + 1)
    const t = xs[i]
    xs[i] = xs[k]
    xs[k] = t
  }
  return xs
}
