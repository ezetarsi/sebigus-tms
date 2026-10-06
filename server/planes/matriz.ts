/**
 * Matriz de tiempos y distancias del planificador, cacheada en memoria e incremental: los puntos que
 * ya se calcularon no se vuelven a pedir. Si aparece un destino nuevo (lo ubicó el geocodificador o
 * el analista lo marcó en el mapa) se piden sólo sus filas y columnas, si el motor sabe hacerlo.
 *
 * Lo que el motor estimó porque OSRM no respondió (línea recta, ver esEstimado) sirve para ese
 * pedido pero no se guarda, y la respuesta sale marcada (`estimada`): la web lo dice y la vuelve a
 * pedir en un rato. Cuando OSRM vuelve, queda el tiempo de verdad.
 *
 * Después de una falla, por un rato no se le pregunta a OSRM (SaludMotor): se estima directo y se lo
 * prueba de fondo. Así un OSRM colgado no frena cada guardado hasta su timeout (60 s por pedido).
 *
 * Una sola cola por motor: dos pedidos a la vez no calculan lo mismo dos veces.
 *
 * Si el motor no respondió (OSRM caído) lo que devuelve es una estimación: se usa, pero esos puntos
 * quedan anotados y se vuelven a pedir la próxima vez (y la matriz que los incluye sale `estimada`).
 */
import type { Matriz } from '../../shared/optimizador/tipos'
import { esEstimado, MotorDistancia } from '../geo/motores'
import type { LatLng, MotorRuteo } from '../geo/tipos'

const clave = (p: LatLng) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`

/** Tope de puntos guardados: si se pasa (muchos pines movidos), se arranca de cero. */
const MAX_PUNTOS = 3000

/** Después de que el motor no respondió, cada cuánto se lo vuelve a probar. */
export const PAUSA_MS = 30_000

/** Cuánto espera un pedido la prueba que él mismo lanzó (si OSRM volvió, contesta enseguida). */
const ESPERA_PRUEBA_MS = 1500

/**
 * Si al motor se le puede preguntar. Cuando no responde queda "caído": nadie le pregunta (se estima
 * directo) y, pasada la pausa, el próximo pedido lo prueba con dos puntos. Ese pedido espera la
 * prueba un momento como mucho; si OSRM sigue colgado, la prueba sigue de fondo sin que nadie la
 * espere y el pedido sale con la estimación.
 */
export class SaludMotor {
  private caido = false
  private proxima = 0
  private prueba: Promise<void> | null = null

  constructor(
    private readonly motor: MotorRuteo,
    private readonly opciones: { pausaMs?: number; esperaPruebaMs?: number } = {},
  ) {}

  /** ¿Se le puede preguntar? Si está caído y ya pasó la pausa, lo prueba con estos puntos. */
  async disponible(puntos: LatLng[]): Promise<boolean> {
    if (!this.caido) return true
    if (this.prueba || Date.now() < this.proxima || puntos.length < 2) return false
    const prueba = this.probar(puntos.slice(0, 2))
    let espera: ReturnType<typeof setTimeout> | undefined
    await Promise.race([prueba, new Promise<void>((listo) => (espera = setTimeout(listo, this.opciones.esperaPruebaMs ?? ESPERA_PRUEBA_MS)))])
    clearTimeout(espera)
    return !this.caido
  }

  /** No respondió (devolvió una estimación): por un rato no se le pregunta. */
  fallo(): void {
    this.caido = true
    this.proxima = Date.now() + (this.opciones.pausaMs ?? PAUSA_MS)
  }

  /** La prueba de fondo en curso, si hay (para las pruebas). */
  esperarPrueba(): Promise<void> {
    return this.prueba ?? Promise.resolve()
  }

  private probar(puntos: LatLng[]): Promise<void> {
    const p = this.motor
      .matriz(puntos)
      .then(
        (m) => {
          if (esEstimado(m)) this.fallo()
          else this.caido = false
        },
        () => this.fallo(),
      )
      .finally(() => {
        if (this.prueba === p) this.prueba = null
      })
    this.prueba = p
    return p
  }
}

const saludes = new WeakMap<MotorRuteo, SaludMotor>()

/** La salud del motor de este servidor (una por proceso: la comparten la matriz y el dibujo). */
export function saludDe(motor: MotorRuteo): SaludMotor {
  let s = saludes.get(motor)
  if (!s) {
    s = new SaludMotor(motor)
    saludes.set(motor, s)
  }
  return s
}

/** La matriz que devuelve la caché: si algo salió estimado en línea recta, va marcada. */
export type MatrizCalculada = Matriz & { estimada?: true }

/** Tiempo y distancia entre dos puntos, por su índice en la lista de todos los puntos. */
type Tabla = { dur: (i: number, j: number) => number; dist: (i: number, j: number) => number }

export class CacheMatriz {
  private puntos: LatLng[] = []
  private indice = new Map<string, number>()
  private dur: number[][] = []
  private dist: number[][] = []
  private cola: Promise<unknown> = Promise.resolve()
  /** La estimación por distancia, para cuando el motor no responde (sin preguntarle). */
  private estimador = new MotorDistancia()
  /** Cuántos pedidos se le hicieron al motor (para las pruebas y el log). */
  pedidos = 0

  constructor(
    readonly motor: MotorRuteo,
    readonly salud: SaludMotor = saludDe(motor),
  ) {}

  get tamano(): number {
    return this.puntos.length
  }

  /** Matriz entre estos puntos, en este orden. */
  matriz(puntos: LatLng[]): Promise<MatrizCalculada> {
    const tarea = this.cola.then(() => this.calcular(puntos))
    this.cola = tarea.catch(() => {})
    return tarea
  }

  private async calcular(pedidos: LatLng[]): Promise<MatrizCalculada> {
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

    // Si OSRM no respondió hace poco, se estima directo (no se espera su timeout). Si falla ahora, lo
    // que falta también se estima: no se le vuelve a preguntar en este mismo pedido.
    let estimada = !(await this.salud.disponible(todos))
    const calcular = async (f: (m: MotorRuteo) => Promise<Matriz>): Promise<Matriz> => {
      if (estimada) return f(this.estimador)
      const m = await f(this.motor)
      this.pedidos++
      if (esEstimado(m)) {
        estimada = true
        this.salud.fallo()
      }
      return m
    }

    if (nv && this.motor.tabla) {
      // Filas nuevas (nuevos → todos) y columnas nuevas (viejos → nuevos).
      const filas = await calcular((m) => m.tabla!(agregados, todos))
      const columnas = await calcular((m) => m.tabla!(viejos, agregados))
      // Estimado: sirve para esta respuesta, pero no entra a la caché.
      if (estimada) {
        // Viejos × viejos de la caché; las filas y columnas nuevas, de lo que acaba de llegar.
        const celda = (f: number[][], c: number[][], g: number[][]) => (i: number, j: number) => (i >= nv ? f[i - nv][j] : j >= nv ? c[i][j - nv] : g[i][j])
        return this.recortar(pedidos, { dur: celda(filas.duracion, columnas.duracion, this.dur), dist: celda(filas.distancia, columnas.distancia, this.dist) }, indice, true)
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
      const m = await calcular((x) => x.matriz(todos))
      if (estimada) return this.recortar(pedidos, { dur: (i, j) => m.duracion[i][j], dist: (i, j) => m.distancia[i][j] }, indice, true)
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

  private recortar(puntos: LatLng[], t: Tabla, indice: Map<string, number>, estimada = false): MatrizCalculada {
    const idx = puntos.map((p) => indice.get(clave(p))!)
    return {
      duracion: idx.map((i) => idx.map((j) => (i === j ? 0 : t.dur(i, j)))),
      distancia: idx.map((i) => idx.map((j) => (i === j ? 0 : t.dist(i, j)))),
      ...(estimada ? { estimada: true as const } : {}),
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
