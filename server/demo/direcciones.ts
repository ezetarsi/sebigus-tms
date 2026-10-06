/**
 * Direcciones de mentira pegadas a calles de verdad: un punto al azar dentro de un barrio del AMBA, llevado a la calle
 * más cercana con el OSRM propio (`nearest`, que además dice el nombre de la calle) y una altura verosímil. No pasa por
 * Georef ni por Nominatim (son de mentira: no hay que martillar los servicios). Sin OSRM propio, una calle de
 * respaldo con el punto como cayó.
 */
import type { Logger } from '../log'
import type { Azar } from './azar'
import { abreviarCalle, CALLES_RESPALDO, type Zona } from './catalogo'

export type DireccionDemo = {
  calle: string
  altura: number
  lat: number
  lng: number
  cp: string
  localidad: string
  /** Como la escribe Odoo en direccion_entrega: "Av. Rivadavia 6543, 1406, Capital Federal". */
  texto: string
}

/** Punto al azar dentro de un círculo (uniforme en el área). */
export function puntoCerca(azar: Azar, c: { lat: number; lng: number }, radioM: number): { lat: number; lng: number } {
  const r = radioM * Math.sqrt(azar())
  const ang = azar() * 2 * Math.PI
  const dLat = (r * Math.cos(ang)) / 111_320
  const dLng = (r * Math.sin(ang)) / (111_320 * Math.cos((c.lat * Math.PI) / 180))
  return { lat: c.lat + dLat, lng: c.lng + dLng }
}

type Cercana = { nombre: string; lat: number; lng: number } | null

/** La calle más cercana según el OSRM propio (null si no responde o cae en una calle sin nombre). */
export async function calleCercana(osrmUrl: string, p: { lat: number; lng: number }): Promise<Cercana> {
  try {
    const r = await fetch(`${osrmUrl}/nearest/v1/driving/${p.lng.toFixed(6)},${p.lat.toFixed(6)}?number=1`, { signal: AbortSignal.timeout(4000) })
    if (!r.ok) return null
    const j = (await r.json()) as { code?: string; waypoints?: { name?: string; location?: [number, number]; distance?: number }[] }
    const w = j.waypoints?.[0]
    if (j.code !== 'Ok' || !w?.location || !w.name?.trim()) return null
    // Las autopistas y los accesos no son la puerta de un comercio.
    if (/autopista|acceso|ruta nacional|ruta provincial|colectora|bajada|rampa|puente/i.test(w.name)) return null
    return { nombre: w.name.trim(), lng: w.location[0], lat: w.location[1] }
  } catch {
    return null
  }
}

function altura(azar: Azar, calle: string): number {
  const av = /^av/i.test(calle)
  const max = av ? 8900 : 4800
  return azar.entre(10, max / 10) * 10 + azar.entre(0, 9)
}

/**
 * Inventa una dirección en esa zona. Con `osrmUrl`, pegada a una calle de verdad (hasta 6 intentos); sin él (o si no
 * encuentra una calle con nombre), una de respaldo.
 */
export async function inventarDireccion(azar: Azar, zona: Zona, osrmUrl: string | null | undefined, log?: Logger): Promise<DireccionDemo> {
  let calle: string | null = null
  let punto = puntoCerca(azar, zona, zona.radioM)
  if (osrmUrl) {
    for (let i = 0; i < 6 && !calle; i++) {
      const p = i === 0 ? punto : puntoCerca(azar, zona, zona.radioM)
      const c = await calleCercana(osrmUrl, p)
      if (c) {
        calle = abreviarCalle(c.nombre)
        punto = { lat: c.lat, lng: c.lng }
      }
    }
    if (!calle) log?.warn(`Demo: no encontré una calle con nombre en ${zona.nombre}; uso una de respaldo.`)
  }
  calle ??= azar.elegir(CALLES_RESPALDO)
  const alt = altura(azar, calle)
  return { calle, altura: alt, lat: punto.lat, lng: punto.lng, cp: zona.cp, localidad: zona.localidad, texto: `${calle} ${alt}, ${zona.cp}, ${zona.localidad}` }
}
