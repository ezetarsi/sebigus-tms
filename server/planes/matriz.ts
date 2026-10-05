/**
 * Matriz de tiempos y distancias del planificador, cacheada en memoria e incremental: los puntos que
 * ya se calcularon no se vuelven a pedir. Si aparece un destino nuevo (lo ubicó el geocodificador o
 * el analista lo marcó en el mapa) se piden sólo sus filas y columnas, si el motor sabe hacerlo.
 *
 * Una sola cola por motor: dos pedidos a la vez no calculan lo mismo dos veces.
 */
import type { Matriz } from '../../shared/optimizador/tipos'
import type { LatLng, MotorRuteo } from '../geo/tipos'

const clave = (p: LatLng) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`

/** Tope de puntos guardados: si se pasa (muchos pines movidos), se arranca de cero. */
const MAX_PUNTOS = 3000

export class CacheMatriz {
  private puntos: LatLng[] = []
  private indice = new Map<string, number>()
  private dur: number[][] = []
  private dist: number[][] = []
  private cola: Promise<unknown> = Promise.resolve()
  /** Cuántos pedidos se le hicieron al motor (para las pruebas y el log). */
  pedidos = 0

  constructor(readonly motor: MotorRuteo) {}

  get tamano(): number {
    return this.puntos.length
  }

  /** Matriz entre estos puntos, en este orden. */
  matriz(puntos: LatLng[]): Promise<Matriz> {
    const tarea = this.cola.then(() => this.asegurar(puntos)).then(() => this.recortar(puntos))
    this.cola = tarea.catch(() => {})
    return tarea
  }

  private async asegurar(pedidos: LatLng[]): Promise<void> {
    const nuevos: LatLng[] = []
    const vistos = new Set<string>()
    for (const p of pedidos) {
      const k = clave(p)
      if (this.indice.has(k) || vistos.has(k)) continue
      vistos.add(k)
      nuevos.push({ lat: p.lat, lng: p.lng })
    }
    if (!nuevos.length) return
    if (this.puntos.length + nuevos.length > MAX_PUNTOS) {
      // Se queda sólo con lo que se pide ahora.
      this.puntos = []
      this.indice.clear()
      this.dur = []
      this.dist = []
      return this.asegurar(pedidos)
    }
    const viejos = this.puntos
    if (viejos.length && this.motor.tabla) {
      const todos = [...viejos, ...nuevos]
      // Filas nuevas (nuevos → todos) y columnas nuevas (viejos → nuevos).
      const filas = await this.motor.tabla(nuevos, todos)
      const columnas = await this.motor.tabla(viejos, nuevos)
      this.pedidos += 2
      viejos.forEach((_, i) => {
        this.dur[i].push(...columnas.duracion[i])
        this.dist[i].push(...columnas.distancia[i])
      })
      nuevos.forEach((_, k) => {
        this.dur.push(filas.duracion[k].slice())
        this.dist.push(filas.distancia[k].slice())
      })
      this.puntos = todos
    } else {
      const todos = [...viejos, ...nuevos]
      const m = await this.motor.matriz(todos)
      this.pedidos++
      this.dur = m.duracion.map((f) => f.slice())
      this.dist = m.distancia.map((f) => f.slice())
      this.puntos = todos
    }
    this.indice.clear()
    this.puntos.forEach((p, i) => this.indice.set(clave(p), i))
  }

  private recortar(puntos: LatLng[]): Matriz {
    const idx = puntos.map((p) => this.indice.get(clave(p))!)
    return {
      duracion: idx.map((i) => idx.map((j) => (i === j ? 0 : this.dur[i][j]))),
      distancia: idx.map((i) => idx.map((j) => (i === j ? 0 : this.dist[i][j]))),
    }
  }
}

const caches = new WeakMap<MotorRuteo, CacheMatriz>()

/** La caché del motor de este servidor (una por proceso). */
export function cacheDe(motor: MotorRuteo): CacheMatriz {
  let c = caches.get(motor)
  if (!c) {
    c = new CacheMatriz(motor)
    caches.set(motor, c)
  }
  return c
}
