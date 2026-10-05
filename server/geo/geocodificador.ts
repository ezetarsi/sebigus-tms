/**
 * Dirección → punto. Primero el caché (tabla geocache), después Georef (API del Estado argentino,
 * gratis, muy buena con calles de AMBA), después Nominatim (OpenStreetMap, 1 consulta por segundo).
 * El pin manual del analista no pasa por acá: se guarda directo en el destino y manda siempre.
 */
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { geocache } from '../db/schema'
import type { Logger } from '../log'
import type { DireccionGeo, Geocodificador, PrecisionGeo, ResultadoGeo } from './tipos'

/** Lo que entendemos de una dirección de Odoo. */
export type DireccionPartida = { calle: string; cp: string | null; localidad: string | null; esCaba: boolean }

const RX_CABA = /c(iu)?dad\.?\s*(aut[oó]noma)?\s*(de)?\s*(bs\.?|buenos)\s*a(ires|s\.?)|\bcaba\b|capital\s+federal|\bc\.?a\.?b\.?a\.?\b/i
const RX_CP = /\b([A-Z]?\d{4}[A-Z]{0,3})\b/

/** "Av. Crovara 101, 1766, La Tablada" → { calle: 'Av. Crovara 101', cp: '1766', localidad: 'La Tablada' }. */
export function partirDireccion(texto: string): DireccionPartida {
  const limpio = texto.replace(/\s+/g, ' ').trim()
  const partes = limpio
    .split(/\s*,\s*|\s+-\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
  const calle = partes.shift() ?? limpio
  let cp: string | null = null
  const resto: string[] = []
  for (const p of partes) {
    const m = RX_CP.exec(p.toUpperCase())
    if (!cp && m) {
      cp = m[1]
      const sin = p.replace(m[0], '').trim()
      if (sin) resto.push(sin)
    } else resto.push(p)
  }
  const localidad = resto.join(', ') || null
  const cpNum = cp ? Number(cp.replace(/\D/g, '').slice(0, 4)) : NaN
  const esCaba = RX_CABA.test(limpio) || (cp ? /^C/i.test(cp) : false) || (cpNum >= 1000 && cpNum < 1500)
  return { calle, cp, localidad, esCaba }
}

/** Clave del caché: minúsculas, sin acentos, sin espacios dobles. */
export function normalizarClave(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ ,.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** AMBA ampliado: fuera de esto, un resultado es sospechoso para un reparto. */
export function dentroDeAmba(lat: number, lng: number): boolean {
  return lat > -35.4 && lat < -34.2 && lng > -59.3 && lng < -57.8
}

type GeorefDireccion = {
  ubicacion_lat: number | null
  ubicacion_lon: number | null
  nomenclatura: string
  altura_valor: number | null
  calle_nombre: string | null
}

export class GeocodificadorEncadenado implements Geocodificador {
  private colaNominatim: Promise<unknown> = Promise.resolve()

  constructor(
    private db: Db,
    private log: Logger,
    private opciones: { orden: string[]; nominatimEmail?: string; fetch?: typeof fetch },
  ) {}

  private get f() {
    return this.opciones.fetch ?? fetch
  }

  async geocodificar(d: DireccionGeo): Promise<ResultadoGeo | null> {
    const clave = normalizarClave(d.texto)
    if (!clave) return null
    const [hit] = await this.db.select().from(geocache).where(eq(geocache.clave, clave))
    if (hit && hit.lat != null && hit.lng != null) {
      return { lat: hit.lat, lng: hit.lng, fuente: 'cache', precision: (hit.precision as PrecisionGeo) ?? 'calle', dudosa: hit.precision !== 'exacta' }
    }
    // Un "no encontrado" reciente también se cachea (24 h) para no martillar a los proveedores.
    if (hit && hit.lat == null && Date.now() - hit.creado.getTime() < 24 * 3600_000) return null

    const partida = partirDireccion(d.texto)
    let r: ResultadoGeo | null = null
    for (const proveedor of this.opciones.orden) {
      try {
        if (proveedor === 'georef') r = await this.georef(partida, d)
        else if (proveedor === 'nominatim') r = await this.nominatim(partida, d)
      } catch (err) {
        this.log.warn(`Geocodificación con ${proveedor} falló para "${d.texto}"`, (err as Error).message)
      }
      if (r) break
    }
    await this.db
      .insert(geocache)
      .values({ clave, lat: r?.lat ?? null, lng: r?.lng ?? null, fuente: r?.fuente ?? 'ninguno', precision: r?.precision ?? null, respuesta: r ?? null })
      .onConflictDoUpdate({
        target: geocache.clave,
        set: { lat: r?.lat ?? null, lng: r?.lng ?? null, fuente: r?.fuente ?? 'ninguno', precision: r?.precision ?? null, respuesta: r ?? null, creado: new Date() },
      })
    return r
  }

  private async georef(p: DireccionPartida, d: DireccionGeo): Promise<ResultadoGeo | null> {
    const base = 'https://apis.datos.gob.ar/georef/api/direcciones'
    const intentos: Record<string, string>[] = []
    const provincia = p.esCaba ? '02' : undefined
    const localidad = p.esCaba ? undefined : (p.localidad ?? d.localidad ?? undefined)
    if (localidad) intentos.push({ direccion: p.calle, localidad, ...(provincia ? { provincia } : { provincia: '06' }) })
    intentos.push({ direccion: p.calle, ...(provincia ? { provincia } : { provincia: '06' }) })
    if (!p.esCaba) intentos.push({ direccion: p.calle, provincia: '02' })
    for (const params of intentos) {
      const url = `${base}?${new URLSearchParams({ ...params, max: '1', aplanar: 'true', campos: 'completo' })}`
      const r = await this.f(url, { signal: AbortSignal.timeout(15_000) })
      if (!r.ok) throw new Error(`Georef ${r.status}`)
      const j = (await r.json()) as { direcciones?: GeorefDireccion[] }
      const g = j.direcciones?.[0]
      if (g && g.ubicacion_lat != null && g.ubicacion_lon != null) {
        const exacta = g.altura_valor != null
        return {
          lat: g.ubicacion_lat,
          lng: g.ubicacion_lon,
          fuente: 'georef',
          precision: exacta ? 'exacta' : 'calle',
          normalizada: g.nomenclatura,
          // Sin localidad pedida, o la tercera variante (CABA de prepo), es una adivinanza.
          dudosa: !exacta || !dentroDeAmba(g.ubicacion_lat, g.ubicacion_lon) || (!p.esCaba && params.provincia === '02'),
        }
      }
    }
    return null
  }

  private nominatim(p: DireccionPartida, d: DireccionGeo): Promise<ResultadoGeo | null> {
    // Política de uso: 1 consulta por segundo, User-Agent identificable.
    const tarea = this.colaNominatim.then(async () => {
      await new Promise((ok) => setTimeout(ok, 1100))
      const q = [p.calle, p.esCaba ? 'Ciudad Autónoma de Buenos Aires' : (p.localidad ?? d.localidad), 'Argentina'].filter(Boolean).join(', ')
      const params = new URLSearchParams({ q, format: 'jsonv2', limit: '1', countrycodes: 'ar', addressdetails: '0' })
      if (this.opciones.nominatimEmail) params.set('email', this.opciones.nominatimEmail)
      const r = await this.f(`https://nominatim.openstreetmap.org/search?${params}`, {
        headers: { 'User-Agent': 'TMS-Sebigus/0.1 (tms.sebigus.com.ar)' },
        signal: AbortSignal.timeout(15_000),
      })
      if (!r.ok) throw new Error(`Nominatim ${r.status}`)
      const j = (await r.json()) as { lat: string; lon: string; display_name: string; addresstype?: string; type?: string }[]
      const g = j[0]
      if (!g) return null
      const lat = Number(g.lat)
      const lng = Number(g.lon)
      const exacta = g.addresstype === 'building' || g.type === 'house'
      return { lat, lng, fuente: 'nominatim' as const, precision: (exacta ? 'exacta' : 'calle') as PrecisionGeo, normalizada: g.display_name, dudosa: !exacta || !dentroDeAmba(lat, lng) }
    })
    this.colaNominatim = tarea.catch(() => null)
    return tarea
  }
}
