/**
 * Qué encuadra el mapa de En vivo y cuándo lo vuelve a hacer solo. La pantalla de control es para un
 * monitor que nadie toca: tienen que entrar TODOS los camiones (sus recorridos, sus paradas y dónde
 * están ahora), al abrirla, al entrar y salir del modo y cada tanto, por si alguno se fue lejos.
 */
import type { DetalleJornada } from '@shared/chofer'

type LL = { lat: number; lng: number }

/** Cada cuánto se reencuadra solo la pantalla de control. */
export const REENCUADRE_CONTROL_MS = 60_000
/** Si alguien movió el mapa a mano, por este rato no se le reencuadra encima. */
export const RESPETO_TOQUE_MS = 2 * 60_000

/** Los puntos para que entre todo el día: recorrido planificado, paradas, dónde está cada camión y el depósito. */
export function puntosDelDia(detalles: Map<number, DetalleJornada>, visibles: number[], posiciones: Map<number, LL>, deposito: LL | null): [number, number][] {
  const pts: [number, number][] = []
  for (const id of visibles) {
    const d = detalles.get(id)
    if (d) {
      for (const linea of d.geometria ?? []) for (const p of linea) pts.push(p)
      for (const p of d.paradas) if (p.lat != null && p.lng != null) pts.push([p.lng, p.lat])
    }
    const u = posiciones.get(id)
    if (u) pts.push([u.lng, u.lat])
  }
  // El depósito sólo suma si hay algo más (si no, encuadraría un punto solo con el zoom al máximo).
  if (pts.length && deposito) pts.push([deposito.lng, deposito.lat])
  return pts
}

/** Las jornadas visibles que ya tienen su detalle: cuando llega uno nuevo, el encuadre de todo se rehace. */
export function claveListas(detalles: Map<number, DetalleJornada>, visibles: number[]): string {
  return visibles
    .filter((id) => detalles.has(id))
    .sort((a, b) => a - b)
    .join(',')
}

/**
 * ¿Se encuadra todo solo? No con un camión elegido (se encuadra ése) ni si alguien movió el mapa a
 * mano hace poco. Fuera de la pantalla de control, sólo hasta el primer toque: el que mira la pantalla
 * de escritorio decide.
 */
export function encuadraSolo(o: { control: boolean; seleccion: number | null; tocado: number | null; ahora: number }): boolean {
  if (o.seleccion != null) return false
  if (o.tocado == null) return true
  return o.control && o.ahora - o.tocado >= RESPETO_TOQUE_MS
}
