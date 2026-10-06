/**
 * La caché de la matriz con OSRM que se corta un rato: lo que se estimó en línea recta mientras no
 * respondía sirve para ese pedido, pero no queda guardado para siempre.
 */
import { describe, expect, it } from 'vitest'
import { MotorDistancia, MotorOsrm } from '../geo/motores'
import type { LatLng } from '../geo/tipos'
import { silentLogger } from '../log'
import { CacheMatriz } from './matriz'

/** Tiempo que da el OSRM de mentira entre dos puntos distintos (la estimación por distancia da otra cosa). */
const SEG = 999
const METROS = 5000

/** Un OSRM de mentira que se puede "caer". */
function osrmFalso() {
  const estado = { caido: false, pedidos: 0 }
  const fetchFalso = (async (url: string | URL) => {
    estado.pedidos++
    if (estado.caido) throw new Error('ECONNREFUSED')
    const u = new URL(String(url))
    const coords = u.pathname.split('/').pop()!.split(';')
    const fuentes = (u.searchParams.get('sources') ?? '').split(';').map(Number)
    const destinos = (u.searchParams.get('destinations') ?? '').split(';').map(Number)
    const celda = (a: number, b: number, v: number) => (coords[a] === coords[b] ? 0 : v)
    const cuerpo = {
      code: 'Ok',
      durations: fuentes.map((a) => destinos.map((b) => celda(a, b, SEG))),
      distances: fuentes.map((a) => destinos.map((b) => celda(a, b, METROS))),
    }
    return new Response(JSON.stringify(cuerpo), { status: 200 })
  }) as typeof fetch
  return { estado, motor: new MotorOsrm('http://osrm.test', silentLogger, { fetch: fetchFalso }) }
}

const p = (i: number): LatLng => ({ lat: -34.6 - i * 0.01, lng: -58.4 + i * 0.013 })
const fueraDeLaDiagonal = (m: number[][]) => m.flatMap((f, i) => f.filter((_, j) => i !== j))

describe('matriz con OSRM que se corta un rato', () => {
  it('lo estimado mientras OSRM no respondía no queda en la caché: cuando vuelve, se pide de nuevo', async () => {
    const { estado, motor } = osrmFalso()
    const cache = new CacheMatriz(motor)
    estado.caido = true
    const caida = await cache.matriz([p(0), p(1), p(2)])
    // Sirve igual para este pedido: la estimación por distancia.
    expect(caida).toEqual(await new MotorDistancia().matriz([p(0), p(1), p(2)]))
    expect(cache.tamano).toBe(0)

    estado.caido = false
    const vuelta = await cache.matriz([p(0), p(1), p(2)])
    expect(new Set(fueraDeLaDiagonal(vuelta.duracion))).toEqual(new Set([SEG]))
    expect(new Set(fueraDeLaDiagonal(vuelta.distancia))).toEqual(new Set([METROS]))
    expect(cache.tamano).toBe(3)
  })

  it('un punto nuevo durante el corte no mezcla para siempre tiempos estimados con los de OSRM', async () => {
    const { estado, motor } = osrmFalso()
    const cache = new CacheMatriz(motor)
    await cache.matriz([p(0), p(1)])
    expect(cache.tamano).toBe(2)

    estado.caido = true
    const mezcla = await cache.matriz([p(0), p(1), p(2)])
    // Lo viejo sigue de OSRM; lo del punto nuevo, estimado.
    expect(mezcla.duracion[0][1]).toBe(SEG)
    expect(mezcla.duracion[0][2]).not.toBe(SEG)
    expect(cache.tamano).toBe(2)

    estado.caido = false
    const despues = await cache.matriz([p(0), p(1), p(2)])
    expect(new Set(fueraDeLaDiagonal(despues.duracion))).toEqual(new Set([SEG]))
    expect(cache.tamano).toBe(3)
    // Y ya no se vuelve a pedir.
    const pedidos = estado.pedidos
    await cache.matriz([p(2), p(0)])
    expect(estado.pedidos).toBe(pedidos)
  })
})
