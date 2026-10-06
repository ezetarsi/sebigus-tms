/**
 * La pantalla de control encuadra TODOS los camiones: con los detalles que van llegando de a uno,
 * con dónde está cada camión aunque se haya ido de su recorrido, y se reencuadra sola mientras nadie
 * la toque.
 */
import { describe, expect, it } from 'vitest'
import type { DetalleJornada } from '@shared/chofer'
import { claveListas, encuadraSolo, puntosDelDia, RESPETO_TOQUE_MS } from './encuadre'

const detalle = (id: number, geometria: [number, number][][], paradas: [number, number][] = []) =>
  ({ id, geometria, paradas: paradas.map(([lng, lat], i) => ({ id: id * 100 + i, lng, lat })) }) as unknown as DetalleJornada

describe('el encuadre de En vivo', () => {
  const detalles = new Map([
    [1, detalle(1, [[[-58.4, -34.6], [-58.41, -34.61]]], [[-58.42, -34.62]])],
    [2, detalle(2, [[[-58.6, -34.7]]])],
  ])

  it('entran los recorridos, las paradas y dónde está cada camión (también uno fuera de su recorrido)', () => {
    const pts = puntosDelDia(detalles, [1, 2, 3], new Map([[3, { lat: -34.9, lng: -58.9 }]]), { lat: -34.65, lng: -58.35 })
    expect(pts).toEqual(
      expect.arrayContaining([
        [-58.4, -34.6],
        [-58.42, -34.62],
        [-58.6, -34.7],
        [-58.9, -34.9],
        [-58.35, -34.65],
      ]),
    )
  })

  it('sólo los camiones visibles (los filtrados no cuentan); y sin camiones, nada (no un zoom al depósito solo)', () => {
    expect(puntosDelDia(detalles, [2], new Map(), null)).toEqual([[-58.6, -34.7]])
    expect(puntosDelDia(new Map(), [1], new Map(), { lat: -34.65, lng: -58.35 })).toEqual([])
  })

  it('cada detalle que llega cambia la clave (y se vuelve a encuadrar con todos los que hay)', () => {
    const uno = claveListas(new Map([[2, detalles.get(2)!]]), [1, 2])
    const dos = claveListas(detalles, [2, 1])
    expect(uno).toBe('2')
    expect(dos).toBe('1,2')
    expect(claveListas(detalles, [1])).toBe('1')
  })

  it('se encuadra solo mientras nadie toca; en la pantalla de control vuelve a hacerlo pasado un rato', () => {
    const ahora = 1_000_000
    expect(encuadraSolo({ control: false, seleccion: null, tocado: null, ahora })).toBe(true)
    expect(encuadraSolo({ control: false, seleccion: null, tocado: ahora - 10 * RESPETO_TOQUE_MS, ahora })).toBe(false)
    expect(encuadraSolo({ control: true, seleccion: null, tocado: ahora - 1000, ahora })).toBe(false)
    expect(encuadraSolo({ control: true, seleccion: null, tocado: ahora - RESPETO_TOQUE_MS, ahora })).toBe(true)
    // Con un camión elegido se encuadra ése, no todos.
    expect(encuadraSolo({ control: true, seleccion: 7, tocado: null, ahora })).toBe(false)
  })
})
