import { describe, expect, it } from 'vitest'
import { leerImporte } from './importe'

describe('leerImporte', () => {
  it('entiende el importe como se ve en pantalla (con $ y punto de miles)', () => {
    expect(leerImporte('$ 680.000')).toBe(680_000)
    expect(leerImporte('$ 676.141')).toBe(676_141)
    expect(leerImporte('680.000,50')).toBe(680_000.5)
    expect(leerImporte('680000')).toBe(680_000)
    expect(leerImporte(' 67614 ')).toBe(67_614)
  })

  it('vacío es borrar lo cargado; lo que no se entiende no se guarda (no se manda como vacío)', () => {
    expect(leerImporte('')).toBeNull()
    expect(leerImporte('  ')).toBeNull()
    expect(leerImporte('680 mil')).toBeUndefined()
    expect(leerImporte('abc')).toBeUndefined()
    expect(leerImporte('-5000')).toBeUndefined()
    expect(leerImporte('68.00')).toBeUndefined()
  })
})
