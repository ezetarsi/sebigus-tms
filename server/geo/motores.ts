/**
 * Motores de ruteo:
 *  - MotorDistancia: línea recta × factor de rodeo a velocidad urbana. Siempre anda, sin red.
 *  - MotorOsrm: OSRM por HTTP (el propio del server, o el público de demostración en desarrollo).
 *    Si falla, cae al de distancia y lo avisa una vez.
 */
import type { Matriz } from '../../shared/optimizador/tipos'
import type { Logger } from '../log'
import type { LatLng, MotorRuteo } from './tipos'

const R = 6_371_000

export function metrosEntre(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(s))
}

/**
 * Lo que devolvió un motor de respaldo porque OSRM no respondió: es una estimación de un rato, no se
 * guarda en ninguna caché (la matriz y el dibujo lo vuelven a pedir cuando OSRM vuelve).
 */
const estimados = new WeakSet<object>()

export function esEstimado(resultado: object): boolean {
  return estimados.has(resultado)
}

function estimado<T extends object>(resultado: T): T {
  estimados.add(resultado)
  return resultado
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

type OsrmTabla = { code: string; durations?: (number | null)[][]; distances?: (number | null)[][]; message?: string }
type OsrmRuta = { code: string; routes?: { geometry: { coordinates: [number, number][] } }[]; message?: string }

export class MotorOsrm implements MotorRuteo {
  readonly nombre: string
  private respaldo = new MotorDistancia()
  private avisado = false

  constructor(
    private base: string,
    private log: Logger,
    private opciones: { demo?: boolean; fetch?: typeof fetch } = {},
  ) {
    this.nombre = opciones.demo ? 'osrm-demo' : 'osrm'
  }

  /** El público acepta tablas chicas; el propio, lo que le configuremos (max-table-size). */
  private get maxTabla(): number {
    return this.opciones.demo ? 90 : 1000
  }

  private async pedir<T>(url: string): Promise<T> {
    const f = this.opciones.fetch ?? fetch
    const r = await f(url, { signal: AbortSignal.timeout(this.opciones.demo ? 20_000 : 60_000), headers: { 'User-Agent': 'TMS-Sebigus/0.1' } })
    if (!r.ok) throw new Error(`OSRM respondió ${r.status}`)
    return (await r.json()) as T
  }

  private coords(ps: LatLng[]): string {
    return ps.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';')
  }

  private avisar(err: unknown) {
    if (this.avisado) return
    this.avisado = true
    this.log.warn(`OSRM (${this.base}) no respondió; estimo por distancia mientras tanto.`, (err as Error)?.message ?? err)
  }

  async matriz(puntos: LatLng[]): Promise<Matriz> {
    const n = puntos.length
    if (n < 2) return this.respaldo.matriz(puntos)
    try {
      const duracion: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
      const distancia: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
      // Por bloques: orígenes × destinos de a `paso` para no pasarse del tamaño máximo de la tabla.
      const paso = Math.max(1, Math.floor(this.maxTabla / 2))
      const estimada = await this.respaldo.matriz(puntos)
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
          if (t.code !== 'Ok' || !t.durations) throw new Error(t.message ?? t.code)
          origenes.forEach((g, a) =>
            destinos.forEach((h, b) => {
              duracion[g][h] = Math.round(t.durations![a][b] ?? estimada.duracion[g][h])
              distancia[g][h] = Math.round(t.distances?.[a]?.[b] ?? estimada.distancia[g][h])
            }),
          )
        }
      }
      return { duracion, distancia }
    } catch (err) {
      this.avisar(err)
      return estimado(await this.respaldo.matriz(puntos))
    }
  }

  async tabla(origenes: LatLng[], destinos: LatLng[]): Promise<Matriz> {
    if (!origenes.length || !destinos.length) return { duracion: origenes.map(() => []), distancia: origenes.map(() => []) }
    try {
      const duracion = origenes.map(() => new Array<number>(destinos.length).fill(0))
      const distancia = origenes.map(() => new Array<number>(destinos.length).fill(0))
      const estimada = await this.respaldo.tabla(origenes, destinos)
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
          if (t.code !== 'Ok' || !t.durations) throw new Error(t.message ?? t.code)
          os.forEach((_, a) =>
            ds.forEach((_, b) => {
              duracion[oi + a][di + b] = Math.round(t.durations![a][b] ?? estimada.duracion[oi + a][di + b])
              distancia[oi + a][di + b] = Math.round(t.distances?.[a]?.[b] ?? estimada.distancia[oi + a][di + b])
            }),
          )
        }
      }
      return { duracion, distancia }
    } catch (err) {
      this.avisar(err)
      return estimado(await this.respaldo.tabla(origenes, destinos))
    }
  }

  async geometria(puntos: LatLng[]): Promise<[number, number][]> {
    if (puntos.length < 2) return puntos.map((p) => [p.lng, p.lat])
    try {
      const salida: [number, number][] = []
      // El público acepta hasta ~100 puntos por ruta: se parte con solapamiento de 1.
      const paso = this.opciones.demo ? 90 : 400
      for (let i = 0; i < puntos.length - 1; i += paso - 1) {
        const tramo = puntos.slice(i, i + paso)
        if (tramo.length < 2) break
        const r = await this.pedir<OsrmRuta>(`${this.base}/route/v1/driving/${this.coords(tramo)}?overview=full&geometries=geojson&continue_straight=false`)
        if (r.code !== 'Ok' || !r.routes?.[0]) throw new Error(r.message ?? r.code)
        const c = r.routes[0].geometry.coordinates
        salida.push(...(salida.length ? c.slice(1) : c))
      }
      return salida
    } catch (err) {
      this.avisar(err)
      return estimado(await this.respaldo.geometria(puntos))
    }
  }
}

export const OSRM_DEMO = 'https://router.project-osrm.org'
