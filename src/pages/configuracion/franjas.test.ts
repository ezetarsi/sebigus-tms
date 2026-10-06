import { describe, expect, it } from 'vitest'
import type { FranjaTrafico } from '@shared/optimizador/tipos'
import { agregarFranja, FACTOR_NUEVA } from './franjas'

/** Las de fábrica (server/parametros.ts): cubren el día entero. */
const FABRICA: FranjaTrafico[] = [
  { desde: 0, hasta: 420, factor: 1.1 },
  { desde: 420, hasta: 600, factor: 1.45 },
  { desde: 600, hasta: 960, factor: 1.3 },
  { desde: 960, hasta: 1170, factor: 1.5 },
  { desde: 1170, hasta: 1440, factor: 1.15 },
]

const sePisan = (fs: FranjaTrafico[]) => fs.some((f, i) => i > 0 && f.desde < fs[i - 1].hasta)

describe('agregarFranja (Configuración → Tráfico)', () => {
  it('con el día cubierto (las de fábrica) parte la última en dos, sin pisarse y sin cambiar el factor', () => {
    const r = agregarFranja(FABRICA)!
    expect(r.nueva).toEqual({ desde: 1305, hasta: 1440, factor: 1.15 })
    expect(r.partida).toEqual({ desde: 1170, hasta: 1305, factor: 1.15 })
    expect(r.franjas).toHaveLength(6)
    expect(sePisan(r.franjas)).toBe(false)
    expect(r.franjas[0].desde).toBe(0)
    expect(r.franjas.at(-1)!.hasta).toBe(1440)
  })

  it('con un hueco después de la última, va ahí (hasta una hora)', () => {
    const r = agregarFranja([
      { desde: 420, hasta: 600, factor: 1.45 },
      { desde: 600, hasta: 960, factor: 1.3 },
    ])!
    expect(r.nueva).toEqual({ desde: 960, hasta: 1020, factor: FACTOR_NUEVA })
    expect(r.partida).toBeNull()
    expect(sePisan(r.franjas)).toBe(false)
  })

  it('si el único hueco está en el medio, lo usa (aunque sea de menos de una hora)', () => {
    const r = agregarFranja([
      { desde: 0, hasta: 600, factor: 1.2 },
      { desde: 630, hasta: 1440, factor: 1.3 },
    ])!
    expect(r.nueva).toEqual({ desde: 600, hasta: 630, factor: FACTOR_NUEVA })
    expect(sePisan(r.franjas)).toBe(false)
  })

  it('sin franjas, la primera arranca a las 0', () => {
    expect(agregarFranja([])!.nueva).toEqual({ desde: 0, hasta: 60, factor: FACTOR_NUEVA })
  })

  it('un hueco de menos de un cuarto de hora no cuenta; si no se puede partir ninguna, no hay lugar', () => {
    const r = agregarFranja([
      { desde: 0, hasta: 1430, factor: 1.2 },
      { desde: 1430, hasta: 1440, factor: 1 },
    ])!
    // Parte la de 0 a 23:50 (la de 10 minutos no se puede partir).
    expect(r.partida).toEqual({ desde: 0, hasta: 720, factor: 1.2 })
    expect(sePisan(r.franjas)).toBe(false)
    expect(agregarFranja(Array.from({ length: 72 }, (_, i) => ({ desde: i * 20, hasta: i * 20 + 20, factor: 1 })))).toBeNull()
  })
})
