import { describe, expect, it } from 'vitest'
import { bultosEnteros } from './bultos'

describe('bultos enteros', () => {
  it('una caja empezada es una caja', () => {
    expect(bultosEnteros(14.791666666666668)).toBe(15)
    expect(bultosEnteros(0.12)).toBe(1)
    expect(bultosEnteros(19.5)).toBe(20)
    expect(bultosEnteros(30)).toBe(30)
  })

  it('el ruido de Odoo no suma una caja, y lo que no hay es 0', () => {
    expect(bultosEnteros(30.0000001)).toBe(30)
    expect(bultosEnteros(29.99999999)).toBe(30)
    expect(bultosEnteros(0)).toBe(0)
    expect(bultosEnteros(null)).toBe(0)
    expect(bultosEnteros(undefined)).toBe(0)
    expect(bultosEnteros(-2)).toBe(0)
    expect(bultosEnteros(Number.NaN)).toBe(0)
  })

  it('redondear cada remito y después sumar da enteros que cierran (199, no 198,8)', () => {
    const remitos = [14.79, 2.375, 10.33, 0.75, 1.5]
    const total = remitos.reduce((s, b) => s + bultosEnteros(b), 0)
    expect(Number.isInteger(total)).toBe(true)
    expect(total).toBe(15 + 3 + 11 + 1 + 2)
  })
})
