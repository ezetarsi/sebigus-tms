/**
 * Matriz de tiempos y distancias del planificador, cacheada en memoria e incremental: los puntos que
 * ya se calcularon no se vuelven a pedir. Si aparece un destino nuevo (lo ubicó el geocodificador o
 * el analista lo marcó en el mapa) se piden sólo sus filas y columnas, si el motor sabe hacerlo.
 *
 * Lo que el motor estimó porque OSRM no respondió (línea recta, ver esEstimado) sirve para ese
 * pedido pero no se guarda: el próximo pedido lo vuelve a preguntar y, cuando OSRM vuelve, queda el
 * tiempo de verdad.
 *
 * Una sola cola por motor: dos pedidos a la vez no calculan lo mismo dos veces.
 */
import type { Matriz } from '../../shared/optimizador/tipos'
import { esEstimado } from '../geo/motores'
import type { LatLng, MotorRuteo } from '../geo/tipos'

const clave = (p: LatLng) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`

/** Tope de puntos guardados: si se pasa (muchos pines movidos), se arranca de cero. */
const MAX_PUNTOS = 3000

/** Tiempo y distancia entre dos puntos, por su índice en la lista de todos los puntos. */
type Tabla = { dur: (i: number, j: number) => number; dist: (i: number, j: number) => number }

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
    const tarea = this.cola.then(() => this.calcular(puntos))
    this.cola = tarea.catch(() => {})
    return tarea
  }

  private async calcular(pedidos: LatLng[]): Promise<Matriz> {
    const nuevos: LatLng[] = []
    const vistos = new Set<string>()
    for (const p of pedidos) {
      const k = clave(p)
      if (this.indice.has(k) || vistos.has(k)) continue
      vistos.add(k)
      nuevos.push({ lat: p.lat, lng: p.lng })
    }
    if (!nuevos.length) return this.recortar(pedidos, this.tabla(), this.indice)

    // Si se pasa del tope, se arma de cero con lo que se pide ahora (la caché vieja sigue sirviendo
    // hasta que esto salga bien).
    const reinicio = this.puntos.length + nuevos.length > MAX_PUNTOS
    const viejos = reinicio ? [] : this.puntos
    const agregados = reinicio ? [...new Map(pedidos.map((p) => [clave(p), { lat: p.lat, lng: p.lng }])).values()] : nuevos
    const todos = [...viejos, ...agregados]
    const indice = new Map(todos.map((p, i) => [clave(p), i]))
    const nv = viejos.length

    if (nv && this.motor.tabla) {
      // Filas nuevas (nuevos → todos) y columnas nuevas (viejos → nuevos).
      const filas = await this.motor.tabla(agregados, todos)
      const columnas = await this.motor.tabla(viejos, agregados)
      this.pedidos += 2
      // Estimado: sirve para esta respuesta, pero no entra a la caché.
      if (esEstimado(filas) || esEstimado(columnas)) {
        // Viejos × viejos de la caché; las filas y columnas nuevas, de lo que acaba de llegar.
        const celda = (f: number[][], c: number[][], g: number[][]) => (i: number, j: number) => (i >= nv ? f[i - nv][j] : j >= nv ? c[i][j - nv] : g[i][j])
        return this.recortar(pedidos, { dur: celda(filas.duracion, columnas.duracion, this.dur), dist: celda(filas.distancia, columnas.distancia, this.dist) }, indice)
      }
      viejos.forEach((_, i) => {
        this.dur[i].push(...columnas.duracion[i])
        this.dist[i].push(...columnas.distancia[i])
      })
      agregados.forEach((_, k) => {
        this.dur.push(filas.duracion[k].slice())
        this.dist.push(filas.distancia[k].slice())
      })
    } else {
      const m = await this.motor.matriz(todos)
      this.pedidos++
      if (esEstimado(m)) return this.recortar(pedidos, { dur: (i, j) => m.duracion[i][j], dist: (i, j) => m.distancia[i][j] }, indice)
      this.dur = m.duracion.map((f) => f.slice())
      this.dist = m.distancia.map((f) => f.slice())
    }
    this.puntos = todos
    this.indice = indice
    return this.recortar(pedidos, this.tabla(), this.indice)
  }

  /** Lo guardado en la caché. */
  private tabla(): Tabla {
    return { dur: (i, j) => this.dur[i][j], dist: (i, j) => this.dist[i][j] }
  }

  private recortar(puntos: LatLng[], t: Tabla, indice: Map<string, number>): Matriz {
    const idx = puntos.map((p) => indice.get(clave(p))!)
    return {
      duracion: idx.map((i) => idx.map((j) => (i === j ? 0 : t.dur(i, j)))),
      distancia: idx.map((i) => idx.map((j) => (i === j ? 0 : t.dist(i, j)))),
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
