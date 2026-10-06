import { describe, expect, it } from 'vitest'
import type { EstadoParadaChofer, ParadaChofer } from '@shared/chofer'
import { coloresEstado, estadoVisible, etiquetaNumeros, puntosDelMapa } from './puntos'

const parada = (id: number, lat: number | null, lng: number | null, estado: EstadoParadaChofer = 'pendiente'): ParadaChofer => ({
  id,
  vuelta: 1,
  orden: id,
  estado,
  etaLlegada: null,
  etaSalida: null,
  ventanas: [],
  destino: { id, nombre: `D${id}`, direccion: 'Calle 1', localidad: null, lat, lng, telefono: null, notas: null, esExpreso: false },
  remitos: [],
  bultos: 1,
  llegadaReal: null,
  salidaReal: null,
  receptor: null,
  motivo: null,
  nota: null,
  bultosEntregados: null,
  conFoto: false,
  fotos: [],
  fotosEsperadas: 0,
  sinFoto: null,
})

// Constitución 2510, 2523 y 2574 (CABA): la misma cuadra.
const C2510 = [-34.6283, -58.4002] as const
const C2523 = [-34.62835, -58.4004] as const
const C2574 = [-34.6285, -58.4009] as const

describe('las paradas en el mapa del chofer', () => {
  it('el estado no depende del color de la jornada: verde es sólo entregada', () => {
    const c = coloresEstado(false)
    expect(estadoVisible(parada(1, 0, 0, 'entregada'), 2)).toBe('entregada')
    expect(estadoVisible(parada(1, 0, 0, 'parcial'), 2)).toBe('entregada')
    expect(estadoVisible(parada(2, 0, 0, 'en_camino'), 2)).toBe('actual')
    expect(estadoVisible(parada(3, 0, 0, 'pendiente'), 2)).toBe('pendiente')
    expect(new Set(Object.values(c)).size).toBe(5)
    expect(c.pendiente).not.toBe(c.entregada)
  })

  it('las paradas de la misma cuadra van en un círculo con sus números; las lejanas, aparte', () => {
    const ps = [parada(1, ...C2510, 'entregada'), parada(2, ...C2523, 'entregada'), parada(3, ...C2574, 'en_camino'), parada(4, -34.7, -58.5), parada(5, ...C2523)]
    const g = puntosDelMapa(ps, 3)
    expect(g).toHaveLength(2)
    expect(g[0]).toMatchObject({ ids: [1, 2, 3, 5], etiqueta: '1-3·5', estado: 'actual', actual: true })
    // El círculo del grupo va donde está la que toca.
    expect([g[0].lat, g[0].lng]).toEqual([...C2574])
    expect(g[1]).toMatchObject({ ids: [4], etiqueta: '4', estado: 'pendiente', actual: false })
    expect(g[0].relevancia).toBeGreaterThan(g[1].relevancia)
  })

  it('una avenida con paradas cada 90 m no queda toda en un círculo', () => {
    // Cada ~90 m hacia el norte.
    const ps = [0, 1, 2, 3, 4].map((i) => parada(i + 1, -34.6 + i * 0.00081, -58.4))
    const g = puntosDelMapa(ps, null)
    expect(g.length).toBeGreaterThan(1)
    expect(g.every((x) => x.ids.length <= 3)).toBe(true)
  })

  it('el número es el de la parada en la jornada, aunque una no tenga punto', () => {
    const g = puntosDelMapa([parada(1, null, null), parada(2, -34.6, -58.4), parada(3, -34.7, -58.5)], 1)
    expect(g.map((x) => x.etiqueta)).toEqual(['2', '3'])
  })

  it('un grupo todo cerrado: verde si se entregó algo, rojo si no se entregó nada', () => {
    expect(puntosDelMapa([parada(1, ...C2510, 'entregada'), parada(2, ...C2523, 'no_entregada')], null)[0].estado).toBe('entregada')
    expect(puntosDelMapa([parada(1, ...C2510, 'no_entregada'), parada(2, ...C2523, 'no_entregada')], null)[0].estado).toBe('no_entregada')
  })

  it('los números seguidos se juntan', () => {
    expect(etiquetaNumeros([5, 1, 2, 3])).toBe('1-3·5')
    expect(etiquetaNumeros([4, 5])).toBe('4·5')
    expect(etiquetaNumeros([7])).toBe('7')
    expect(etiquetaNumeros([1, 3, 5])).toBe('1·3·5')
  })
})
