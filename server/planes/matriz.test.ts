/**
 * La caché de la matriz con OSRM que se corta un rato: lo que se estimó en línea recta mientras no
 * respondía sirve para ese pedido (marcado como estimado), pero no queda guardado para siempre; y
 * mientras está en pausa no se lo espera (un OSRM colgado no frena cada guardado).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MotorDistancia, MotorOsrm } from '../geo/motores'
import { PAUSA_MS } from '../geo/salud'
import type { LatLng } from '../geo/tipos'
import { silentLogger } from '../log'
import { CacheMatriz } from './matriz'

/** Tiempo que da el OSRM de mentira entre dos puntos distintos (la estimación por distancia da otra cosa). */
const SEG = 999
const METROS = 5000

/** Un OSRM de mentira que se puede "caer" (responde error al toque) o "colgar" (no responde hasta que se lo suelta). */
function osrmFalso(opciones: { esperaPruebaMs?: number } = {}) {
  const estado = { caido: false, colgado: false, pedidos: 0 }
  const colgados: (() => void)[] = []
  const fetchFalso = (async (url: string | URL) => {
    estado.pedidos++
    if (estado.caido) throw new Error('ECONNREFUSED')
    if (estado.colgado) await new Promise<void>((_, fallar) => colgados.push(() => fallar(new Error('The operation was aborted due to timeout'))))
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
  /** Lo que estaba colgado termina por el timeout. */
  const vencer = () => colgados.splice(0).forEach((f) => f())
  return { estado, vencer, motor: new MotorOsrm('http://osrm.test', silentLogger, { fetch: fetchFalso, ...opciones }) }
}

const p = (i: number): LatLng => ({ lat: -34.6 - i * 0.01, lng: -58.4 + i * 0.013 })
const fueraDeLaDiagonal = (m: number[][]) => m.flatMap((f, i) => f.filter((_, j) => i !== j))

/** El reloj de la pausa (Date.now), que se adelanta a mano. */
let ahora = 1_000_000
const pasaLaPausa = () => (ahora += PAUSA_MS + 1)
beforeEach(() => {
  vi.spyOn(Date, 'now').mockImplementation(() => ahora)
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('matriz con OSRM que se corta un rato', () => {
  it('lo estimado mientras OSRM no respondía sale marcado y no queda en la caché: cuando vuelve, se pide de nuevo', async () => {
    const { estado, motor } = osrmFalso()
    const cache = new CacheMatriz(motor)
    estado.caido = true
    const caida = await cache.matriz([p(0), p(1), p(2)])
    // Sirve igual para este pedido: la estimación por distancia, marcada.
    expect(caida.estimada).toBe(true)
    expect({ duracion: caida.duracion, distancia: caida.distancia }).toEqual(await new MotorDistancia().matriz([p(0), p(1), p(2)]))
    expect(cache.tamano).toBe(0)

    estado.caido = false
    pasaLaPausa()
    const vuelta = await cache.matriz([p(0), p(1), p(2)])
    expect(vuelta.estimada).toBeUndefined()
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
    const pedidos = estado.pedidos
    const mezcla = await cache.matriz([p(0), p(1), p(2)])
    // Lo viejo sigue de OSRM; lo del punto nuevo, estimado.
    expect(mezcla.estimada).toBe(true)
    expect(mezcla.duracion[0][1]).toBe(SEG)
    expect(mezcla.duracion[0][2]).not.toBe(SEG)
    expect(cache.tamano).toBe(2)
    // Falló en las filas: las columnas ya no se le preguntan (no se espera dos veces el timeout).
    expect(estado.pedidos).toBe(pedidos + 1)

    estado.caido = false
    pasaLaPausa()
    const despues = await cache.matriz([p(0), p(1), p(2)])
    expect(new Set(fueraDeLaDiagonal(despues.duracion))).toEqual(new Set([SEG]))
    expect(cache.tamano).toBe(3)
    // Y ya no se vuelve a pedir.
    const antes = estado.pedidos
    await cache.matriz([p(2), p(0)])
    expect(estado.pedidos).toBe(antes)
  })

  it('con OSRM colgado no se espera su timeout en cada pedido: se estima al toque y se lo prueba de fondo', async () => {
    const { estado, vencer, motor } = osrmFalso({ esperaPruebaMs: 20 })
    const cache = new CacheMatriz(motor)
    estado.caido = true
    expect((await cache.matriz([p(0), p(1)])).estimada).toBe(true)
    estado.caido = false
    estado.colgado = true

    // Durante la pausa no se le pregunta nada: los pedidos salen enseguida con la estimación.
    const pedidos = estado.pedidos
    for (const i of [2, 3, 4]) expect((await cache.matriz([p(0), p(i)])).estimada).toBe(true)
    expect(estado.pedidos).toBe(pedidos)

    // Pasada la pausa, un pedido lo prueba; como no contesta, sale igual con la estimación (sin esperar el timeout)…
    pasaLaPausa()
    expect((await cache.matriz([p(0), p(5)])).estimada).toBe(true)
    expect(estado.pedidos).toBe(pedidos + 1)
    // …y mientras la prueba sigue colgada, nadie más la espera ni lanza otra.
    expect((await cache.matriz([p(0), p(6)])).estimada).toBe(true)
    expect(estado.pedidos).toBe(pedidos + 1)

    // La prueba vence: otra pausa. Cuando OSRM vuelve y pasa la pausa, se usa de nuevo.
    vencer()
    await motor.salud.esperarPrueba()
    estado.colgado = false
    expect((await cache.matriz([p(0), p(7)])).estimada).toBe(true)
    pasaLaPausa()
    const vuelta = await cache.matriz([p(0), p(7)])
    expect(vuelta.estimada).toBeUndefined()
    expect(vuelta.duracion[0][1]).toBe(SEG)
  })

  it('el dibujo y la matriz comparten la pausa del mismo motor', async () => {
    const { estado, motor } = osrmFalso()
    estado.caido = true
    expect((await new CacheMatriz(motor).matriz([p(0), p(1)])).estimada).toBe(true)
    // OSRM volvió, pero todavía no pasó la pausa: el dibujo tampoco le pregunta (sale en línea recta, marcado).
    estado.caido = false
    const pedidos = estado.pedidos
    expect((await motor.geometria([p(0), p(1)])).estimada).toBe(true)
    expect(estado.pedidos).toBe(pedidos)
  })
})
