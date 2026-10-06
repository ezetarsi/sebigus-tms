/**
 * Alcance del ruteo: qué entra al mapa de Planificar. Lo definió Ezequiel (5/10): "lo del mapa aplica para Reparto
 * Propio nomás, dentro de CABA y AMBA".
 *
 *  - Tipo de entrega de cada remito, según su transportista en Odoo (`tms.stock.picking.carrier_id`):
 *      reparto_propio      el transportista "Reparto Propio" (hay DOS en Odoo con ese nombre: se reconoce por el
 *                          nombre, no por el id)
 *      retiro              lo retira el cliente, un remis, Cabify o Mercado Libre: no va en nuestros camiones
 *      expreso             un expreso o transporte (CORMAR, OLIVA…): nuestros camiones lo llevan al depósito del
 *                          expreso ("si lo llevamos al transporte también cuenta", Ezequiel 5/10)
 *      sin_transportista   el remito no dice quién lo lleva
 *  - Zona de reparto: un polígono (por defecto el AMBA: CABA y los 40 partidos). Un destino cuyo punto cae afuera
 *    queda "fuera de zona": no se rutea y se avisa (suele ser un error de ubicación o algo que va por expreso).
 *  - Entra al mapa: reparto propio, expresos y sin transportista, si el destino está dentro de la zona; retiros nunca.
 *
 * Puro: lo usan el servidor (sincronizar, el plan del día) y la web (filtros, Configuración, Destinos).
 */
import { ANILLO_AMBA } from './zona/amba'

export type TipoEntrega = 'reparto_propio' | 'expreso' | 'retiro' | 'sin_transportista'

export const TIPOS_ENTREGA: TipoEntrega[] = ['reparto_propio', 'expreso', 'retiro', 'sin_transportista']

/** Retiros: el cliente, un remis, Cabify, Uber o Mercado Libre se lo llevan del depósito. */
export const RX_RETIRO = /\b(retiro|cabify|remis|mercado\s*libre|uber)\b|^auto$/i

/** Minúsculas, sin acentos ni signos, espacios simples. */
export function normalizarNombre(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim()
}

/** "Reparto Propio", "REPARTO PROPIO", "Reparto propio (CABA)"… En Odoo hay dos transportistas con ese nombre. */
export function esRepartoPropio(nombreTransportista: string | null | undefined): boolean {
  return /^reparto propio\b/.test(normalizarNombre(nombreTransportista))
}

/**
 * Tipo de entrega de un remito según su transportista. `tieneTransportista` distingue un remito sin
 * transportista de uno con un transportista que no se pudo leer (ese cuenta como expreso).
 */
export function clasificarEntrega(nombreTransportista: string | null | undefined, tieneTransportista = !!nombreTransportista): TipoEntrega {
  if (!tieneTransportista) return 'sin_transportista'
  if (esRepartoPropio(nombreTransportista)) return 'reparto_propio'
  if (RX_RETIRO.test(normalizarNombre(nombreTransportista))) return 'retiro'
  return 'expreso'
}

export const NOMBRE_TIPO_ENTREGA: Record<TipoEntrega, string> = {
  reparto_propio: 'Reparto propio',
  expreso: 'Expreso',
  retiro: 'Retiro',
  sin_transportista: 'Sin transportista',
}

// ───────────────────────────── Zona de reparto ─────────────────────────────

/** Coordenadas de un MultiPolygon de GeoJSON: polígonos → anillos (el primero el de afuera, después los huecos) → [lng, lat]. */
export type Poligonos = [number, number][][][]

export type ZonaReparto = {
  nombre: string
  poligonos: Poligonos
}

export const ZONA_AMBA: ZonaReparto = { nombre: 'AMBA (CABA y los 40 partidos)', poligonos: [[ANILLO_AMBA]] }

function adentroDeAnillo(lng: number, lat: number, anillo: [number, number][]): boolean {
  let dentro = false
  for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
    const [xi, yi] = anillo[i]
    const [xj, yj] = anillo[j]
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) dentro = !dentro
  }
  return dentro
}

/** ¿El punto cae adentro de la zona? (en algún polígono y fuera de sus huecos) */
export function dentroDeZona(zona: Pick<ZonaReparto, 'poligonos'>, lat: number, lng: number): boolean {
  for (const p of zona.poligonos) {
    if (!p.length || !adentroDeAnillo(lng, lat, p[0])) continue
    if (p.slice(1).some((hueco) => adentroDeAnillo(lng, lat, hueco))) continue
    return true
  }
  return false
}

/** Sin punto todavía no se sabe: no está fuera de zona (va a "sin ubicar"). */
export function fueraDeZona(zona: Pick<ZonaReparto, 'poligonos'>, lat: number | null | undefined, lng: number | null | undefined): boolean {
  if (lat == null || lng == null) return false
  return !dentroDeZona(zona, lat, lng)
}

/** [oeste, sur, este, norte] de la zona. */
export function cajaDeZona(zona: Pick<ZonaReparto, 'poligonos'>): [number, number, number, number] {
  let o = Infinity
  let s = Infinity
  let e = -Infinity
  let n = -Infinity
  for (const p of zona.poligonos)
    for (const [x, y] of p[0] ?? []) {
      o = Math.min(o, x)
      s = Math.min(s, y)
      e = Math.max(e, x)
      n = Math.max(n, y)
    }
  return [o, s, e, n]
}

/**
 * Valida y normaliza una zona que llega de afuera (GeoJSON pegado o editado en el mapa): anillos cerrados, con al
 * menos 3 puntos distintos, coordenadas de la Argentina. Devuelve el motivo si no sirve.
 */
export function validarPoligonos(p: unknown): { ok: true; poligonos: Poligonos } | { ok: false; motivo: string } {
  if (!Array.isArray(p) || !p.length) return { ok: false, motivo: 'La zona no tiene ningún polígono.' }
  const salida: Poligonos = []
  let vertices = 0
  for (const pol of p) {
    if (!Array.isArray(pol) || !pol.length) return { ok: false, motivo: 'Hay un polígono vacío.' }
    const anillos: [number, number][][] = []
    for (const an of pol) {
      if (!Array.isArray(an)) return { ok: false, motivo: 'Un anillo no es una lista de puntos.' }
      const pts: [number, number][] = []
      for (const c of an) {
        if (!Array.isArray(c) || c.length < 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return { ok: false, motivo: 'Hay un punto que no es [longitud, latitud].' }
        const lng = Number(c[0])
        const lat = Number(c[1])
        if (lng < -74 || lng > -53 || lat < -56 || lat > -21) return { ok: false, motivo: `El punto ${lng}, ${lat} no está en la Argentina (¿latitud y longitud al revés?).` }
        pts.push([Math.round(lng * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6])
      }
      const [x0, y0] = pts[0] ?? [NaN, NaN]
      const [xn, yn] = pts[pts.length - 1] ?? [NaN, NaN]
      if (pts.length && (x0 !== xn || y0 !== yn)) pts.push([x0, y0])
      if (new Set(pts.map((q) => q.join(','))).size < 3) return { ok: false, motivo: 'Un polígono necesita al menos 3 puntos.' }
      vertices += pts.length
      anillos.push(pts)
    }
    salida.push(anillos)
  }
  if (vertices > 20_000) return { ok: false, motivo: 'La zona tiene demasiados puntos (más de 20.000): simplificala.' }
  return { ok: true, poligonos: salida }
}

/** De un GeoJSON cualquiera (Feature, FeatureCollection, Polygon o MultiPolygon) a los polígonos de la zona. */
export function poligonosDeGeojson(g: unknown): Poligonos | null {
  const o = g as { type?: string; coordinates?: unknown; geometry?: unknown; features?: unknown[] }
  if (!o || typeof o !== 'object') return null
  if (o.type === 'Polygon') return [o.coordinates as [number, number][][]]
  if (o.type === 'MultiPolygon') return o.coordinates as Poligonos
  if (o.type === 'Feature') return poligonosDeGeojson(o.geometry)
  if (o.type === 'FeatureCollection' && Array.isArray(o.features)) {
    const todos = o.features.flatMap((f) => poligonosDeGeojson(f) ?? [])
    return todos.length ? todos : null
  }
  return null
}

// ───────────────────────────── Qué entra al mapa ─────────────────────────────

/** Por qué un remito no entra al mapa de Planificar (null = entra). */
export type FueraDelMapa = 'retiro' | 'fuera_de_zona'

/** Lo que no depende del punto: los retiros no van en nuestros camiones. */
export function tipoRuteable(tipo: TipoEntrega): boolean {
  return tipo !== 'retiro'
}

/** ¿Entra al mapa un remito de este tipo a un destino que está (o no) fuera de zona? Si no, por qué. */
export function motivoFueraDelMapa(tipo: TipoEntrega, destinoFueraDeZona: boolean): FueraDelMapa | null {
  if (tipo === 'retiro') return 'retiro'
  if (destinoFueraDeZona) return 'fuera_de_zona'
  return null
}

export const EXPLICACION_FUERA: Record<FueraDelMapa, { titulo: string; texto: string }> = {
  retiro: { titulo: 'Retiros', texto: 'Los retira el cliente, un remis, Cabify o Mercado Libre: no van en nuestros camiones.' },
  fuera_de_zona: {
    titulo: 'Fuera de zona',
    texto: 'El punto cae fuera de la zona de reparto: suele ser un error de ubicación (corregilo en Destinos) o un remito que tendría que ir por expreso.',
  },
}

// ───────────────────────────── API ─────────────────────────────

/** GET /api/zona */
export type RespuestaZona = {
  zona: ZonaReparto & { porDefecto: boolean; actualizado: string | null }
  destinos: { conPunto: number; fuera: number }
  /** Destinos fuera de zona con remitos pendientes: lo que hay que revisar. */
  fueraConPendientes: {
    id: number
    nombre: string
    direccion: string
    localidad: string | null
    lat: number | null
    lng: number | null
    esExpreso: boolean
    geoFuente: string | null
    remitos: number
    bultos: number
  }[]
}
