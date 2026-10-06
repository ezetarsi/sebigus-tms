import { describe, expect, it } from 'vitest'
import { fuenteLegible } from './tipos'

describe('fuenteLegible', () => {
  it('distingue "no se buscó" de "se buscó y no se encontró"', () => {
    expect(fuenteLegible({ geoFuente: null, geoMotivo: null, geoRevisar: false, lat: null })).toBe('Todavía no se buscó')
    expect(fuenteLegible({ geoFuente: null, geoMotivo: 'No se encontró la dirección: marcá el punto a mano o buscá otra.', geoRevisar: true, lat: null })).toBe('Se buscó y no se encontró')
    expect(fuenteLegible({ geoFuente: 'manual', geoMotivo: null, geoRevisar: false, lat: -34.6 })).toBe('Marcado a mano')
  })
})
