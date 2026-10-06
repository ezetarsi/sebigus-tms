/**
 * Motores de ruteo:
 *  - MotorDistancia: línea recta × factor de rodeo a velocidad urbana. Siempre anda, sin red.
 *  - MotorOsrm: OSRM por HTTP (el propio del server, o el público de demostración en desarrollo).
 *    Si no responde (red, timeout, 5xx, 429), cae al de distancia, lo avisa (una vez por caída) y
 *    marca el resultado como `estimada`: quien guarda (la matriz en memoria, el dibujo, el regreso)
 *    no lo guarda como si fuera de OSRM y lo vuelve a pedir. Después de una caída estima un rato sin
 *    esperar a OSRM.
 *    Si responde pero rechaza un pedido (400 o code ≠ Ok: NoRoute, NoSegment, TooBig…), OSRM anda:
 *    sólo ese pedido va estimado y, en el dibujo, sólo el tramo sin camino va en línea recta.
 */
import type { Matriz } from '../../shared/optimizador/tipos'
import type { Logger } from '../log'
import type { GeometriaMotor, LatLng, MatrizMotor, MotorRuteo } from './tipos'

/** ¿Es la estimación de cuando OSRM no respondió? */
export function esEstimada(r: { estimada?: boolean }): boolean {
  return r.estimada === true
}

const estimada = <T extends object>(r: T): T & { estimada: true } => Object.assign(r, { estimada: true as const })

const R = 6_371_000

/** La matriz salió del respaldo en línea recta porque OSRM no respondió (no es la del motor que se pidió). */
export const usoRespaldo = (m: Matriz): boolean => (m as Matriz & { respaldo?: boolean }).respaldo === true || esEstimada(m as Matriz & { estimada?: boolean })

export function metrosEntre(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(s))
}

/** Lo mismo que esEstimada (el nombre que usa el planificador): la estimación de cuando OSRM no respondió. */
export function esEstimado(resultado: object): boolean {
  return esEstimada(resultado as { estimada?: boolean })
}

export class MotorDistancia implements MotorRuteo {
  readonly nombre = 'distancia'
  constructor(
    /** Calles no son rectas: ~1,35 en AMBA. */
    private rodeo = 1.35,
    /** km/h promedio en calle libre (OSRM da ~30–40 en ciudad; el tráfico va aparte). */
    private kmh = 32,
  ) {}

  async matriz(puntos: LatLng[]): Promise<Matriz> {
    const n = puntos.length
    const duracion: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
    const distancia: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue
        const m = metrosEntre(puntos[i], puntos[j]) * this.rodeo
        distancia[i][j] = Math.round(m)
        duracion[i][j] = Math.round(m / ((this.kmh * 1000) / 3600))
      }
    }
    return { duracion, distancia }
  }

  async tabla(origenes: LatLng[], destinos: LatLng[]): Promise<Matriz> {
    const duracion = origenes.map(() => new Array<number>(destinos.length).fill(0))
    const distancia = origenes.map(() => new Array<number>(destinos.length).fill(0))
    origenes.forEach((o, i) =>
      destinos.forEach((d, j) => {
        if (o.lat === d.lat && o.lng === d.lng) return
        const m = metrosEntre(o, d) * this.rodeo
        distancia[i][j] = Math.round(m)
        duracion[i][j] = Math.round(m / ((this.kmh * 1000) / 3600))
      }),
    )
    return { duracion, distancia }
  }

  async geometria(puntos: LatLng[]): Promise<[number, number][]> {
    return puntos.map((p) => [p.lng, p.lat])
  }
}

/**
 * OSRM respondió, pero no a este pedido (NoRoute: un punto en un pedazo de calle aislado; NoSegment,
 * TooBig…). No es una caída: los demás pedidos siguen yendo a OSRM.
 */
class RechazoOsrm extends Error {}

type OsrmTabla = { code: string; durations?: (number | null)[][]; distances?: (number | null)[][]; message?: string }
type OsrmRuta = { code: string; routes?: { geometry: { coordinates: [number, number][] } }[]; message?: string }

export class MotorOsrm implements MotorRuteo {
  readonly nombre: string
  private respaldo = new MotorDistancia()
  private avisado = false
  /** Hasta cuándo se estima sin probar OSRM (después de una caída, para no esperar su timeout en cada pedido). */
  private caidoHasta = 0
  /** Lo que ya se avisó de pedidos rechazados y tramos sin camino (para no repetirlo en el log). */
  private yaAvisados = new Set<string>()

  constructor(
    private base: string,
    private log: Logger,
    /** pausaTrasFalloMs: cuánto se estima sin volver a probar después de una falla (30 s). */
    private opciones: { demo?: boolean; fetch?: typeof fetch; pausaTrasFalloMs?: number } = {},
  ) {
    this.nombre = opciones.demo ? 'osrm-demo' : 'osrm'
  }

  /** El público acepta tablas chicas; el propio, lo que le configuremos (max-table-size). */
  private get maxTabla(): number {
    return this.opciones.demo ? 90 : 1000
  }

  /**
   * Un pedido a OSRM. Red, timeout, 5xx, 429 o una respuesta que no es de OSRM: Error (está caído).
   * Un 400 o un code ≠ Ok: RechazoOsrm (anda, pero ese pedido no tiene respuesta).
   */
  private async pedir<T extends { code: string; message?: string }>(url: string): Promise<T> {
    const f = this.opciones.fetch ?? fetch
    const r = await f(url, { signal: AbortSignal.timeout(this.opciones.demo ? 20_000 : 60_000), headers: { 'User-Agent': 'TMS-Sebigus/0.1' } })
    if (r.status === 400) {
      const j = (await r.json().catch(() => null)) as { code?: string; message?: string } | null
      throw new RechazoOsrm(j?.code ? `${j.code}${j.message ? `: ${j.message}` : ''}` : 'OSRM respondió 400')
    }
    if (!r.ok) throw new Error(`OSRM respondió ${r.status}`)
    const j = (await r.json()) as T
    if (typeof j?.code !== 'string') throw new Error('La respuesta no es de OSRM')
    if (j.code !== 'Ok') throw new RechazoOsrm(`${j.code}${j.message ? `: ${j.message}` : ''}`)
    return j
  }

  private coords(ps: LatLng[]): string {
    return ps.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';')
  }

  private get caido(): boolean {
    return Date.now() < this.caidoHasta
  }

  /**
   * Una falla. Si OSRM no respondió: se avisa una vez por caída y se estima un rato sin volver a
   * probar. Si respondió y rechazó sólo ese pedido, no está caído: se avisa una vez por motivo.
   */
  private avisar(err: unknown) {
    if (err instanceof RechazoOsrm) {
      this.respondio()
      this.avisarUnaVez(`rechazo:${err.message}`, `OSRM (${this.base}) no pudo con un pedido (${err.message}); ese pedido va estimado por distancia.`)
      return
    }
    this.caidoHasta = Date.now() + (this.opciones.pausaTrasFalloMs ?? 30_000)
    if (this.avisado) return
    this.avisado = true
    this.log.warn(`OSRM (${this.base}) no respondió; estimo por distancia mientras tanto.`, (err as Error)?.message ?? err)
  }

  private avisarUnaVez(clave: string, mensaje: string) {
    if (this.yaAvisados.has(clave)) return
    if (this.yaAvisados.size > 500) this.yaAvisados.clear()
    this.yaAvisados.add(clave)
    this.log.warn(mensaje)
  }

  /** Respondió bien: si venía caído, se avisa que volvió (y la próxima caída se vuelve a avisar). */
  private respondio() {
    if (!this.avisado) return
    this.avisado = false
    this.log.info(`OSRM (${this.base}) volvió a responder.`)
  }

  async matriz(puntos: LatLng[]): Promise<MatrizMotor> {
    const n = puntos.length
    if (n < 2) return this.respaldo.matriz(puntos)
    if (this.caido) return estimada(await this.respaldo.matriz(puntos))
    try {
      const duracion: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
      const distancia: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
      // Por bloques: orígenes × destinos de a `paso` para no pasarse del tamaño máximo de la tabla.
      const paso = Math.max(1, Math.floor(this.maxTabla / 2))
      const porDistancia = await this.respaldo.matriz(puntos)
      for (let oi = 0; oi < n; oi += paso) {
        for (let di = 0; di < n; di += paso) {
          const origenes = Array.from({ length: Math.min(paso, n - oi) }, (_, k) => oi + k)
          const destinos = Array.from({ length: Math.min(paso, n - di) }, (_, k) => di + k)
          const indices = [...new Set([...origenes, ...destinos])]
          const pos = new Map(indices.map((g, k) => [g, k]))
          const url =
            `${this.base}/table/v1/driving/${this.coords(indices.map((g) => puntos[g]))}` +
            `?sources=${origenes.map((g) => pos.get(g)).join(';')}&destinations=${destinos.map((g) => pos.get(g)).join(';')}` +
            `&annotations=duration,distance`
          const t = await this.pedir<OsrmTabla>(url)
          if (!t.durations) throw new RechazoOsrm('la tabla vino sin tiempos')
          origenes.forEach((g, a) =>
            destinos.forEach((h, b) => {
              duracion[g][h] = Math.round(t.durations![a][b] ?? porDistancia.duracion[g][h])
              distancia[g][h] = Math.round(t.distances?.[a]?.[b] ?? porDistancia.distancia[g][h])
            }),
          )
        }
      }
      this.respondio()
      return { duracion, distancia }
    } catch (err) {
      this.avisar(err)
      return estimada(await this.respaldo.matriz(puntos))
    }
  }

  async tabla(origenes: LatLng[], destinos: LatLng[]): Promise<MatrizMotor> {
    if (!origenes.length || !destinos.length) return { duracion: origenes.map(() => []), distancia: origenes.map(() => []) }
    if (this.caido) return estimada(await this.respaldo.tabla(origenes, destinos))
    try {
      const duracion = origenes.map(() => new Array<number>(destinos.length).fill(0))
      const distancia = origenes.map(() => new Array<number>(destinos.length).fill(0))
      const porDistancia = await this.respaldo.tabla(origenes, destinos)
      const paso = Math.max(1, Math.floor(this.maxTabla / 2))
      for (let oi = 0; oi < origenes.length; oi += paso) {
        for (let di = 0; di < destinos.length; di += paso) {
          const os = origenes.slice(oi, oi + paso)
          const ds = destinos.slice(di, di + paso)
          const url =
            `${this.base}/table/v1/driving/${this.coords([...os, ...ds])}` +
            `?sources=${os.map((_, k) => k).join(';')}&destinations=${ds.map((_, k) => os.length + k).join(';')}` +
            `&annotations=duration,distance`
          const t = await this.pedir<OsrmTabla>(url)
          if (!t.durations) throw new RechazoOsrm('la tabla vino sin tiempos')
          os.forEach((_, a) =>
            ds.forEach((_, b) => {
              duracion[oi + a][di + b] = Math.round(t.durations![a][b] ?? porDistancia.duracion[oi + a][di + b])
              distancia[oi + a][di + b] = Math.round(t.distances?.[a]?.[b] ?? porDistancia.distancia[oi + a][di + b])
            }),
          )
        }
      }
      this.respondio()
      return { duracion, distancia }
    } catch (err) {
      this.avisar(err)
      return estimada(await this.respaldo.tabla(origenes, destinos))
    }
  }

  async geometria(puntos: LatLng[]): Promise<GeometriaMotor> {
    if (puntos.length < 2) return puntos.map((p) => [p.lng, p.lat])
    if (this.caido) return estimada(await this.respaldo.geometria(puntos))
    try {
      const salida: [number, number][] = []
      // El público acepta hasta ~100 puntos por ruta: se parte con solapamiento de 1.
      const paso = this.opciones.demo ? 90 : 400
      for (let i = 0; i < puntos.length - 1; i += paso - 1) {
        const tramo = puntos.slice(i, i + paso)
        if (tramo.length < 2) break
        const c = await this.ruta(tramo)
        salida.push(...(salida.length ? c.slice(1) : c))
      }
      this.respondio()
      return salida
    } catch (err) {
      // Acá sólo llegan las caídas: un rechazo de OSRM se resuelve tramo por tramo en ruta().
      this.avisar(err)
      return estimada(await this.respaldo.geometria(puntos))
    }
  }

  /**
   * El recorrido por calle de un tramo. Si OSRM no encuentra camino (NoRoute: un punto en un pedazo
   * de calle aislado, por ejemplo cerca del borde del mapa vial), se pide de a pares y sólo el par
   * sin camino va en línea recta. Es la respuesta de OSRM, no una estimación: se guarda y no se
   * vuelve a pedir en cada consulta.
   */
  private async ruta(tramo: LatLng[]): Promise<[number, number][]> {
    try {
      const r = await this.pedir<OsrmRuta>(`${this.base}/route/v1/driving/${this.coords(tramo)}?overview=full&geometries=geojson&continue_straight=false`)
      if (!r.routes?.[0]) throw new RechazoOsrm('la ruta vino vacía')
      return r.routes[0].geometry.coordinates
    } catch (err) {
      if (!(err instanceof RechazoOsrm)) throw err
      if (tramo.length === 2) {
        const [a, b] = tramo.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`)
        this.avisarUnaVez(`sin-camino:${a};${b}`, `OSRM (${this.base}) no encuentra camino por calle de ${a} a ${b} (${err.message}): ese tramo va en línea recta. ¿Está bien puesto el punto?`)
        return tramo.map((p) => [p.lng, p.lat])
      }
      const salida: [number, number][] = []
      for (let i = 0; i < tramo.length - 1; i++) {
        const c = await this.ruta([tramo[i], tramo[i + 1]])
        salida.push(...(salida.length ? c.slice(1) : c))
      }
      return salida
    }
  }
}

export const OSRM_DEMO = 'https://router.project-osrm.org'
