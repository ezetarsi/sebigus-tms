/**
 * Cuentas chicas de la ficha de un destino (sin React, para probarlas): el punto marcado a mano que
 * se puede recuperar, la atención estimada y si vale la pena repetir el cliente en cada remito.
 */
import { plano, type Destino } from './tipos'

/** El pin que marcó un analista, para volver a él si se lo descarta con "Volver a geocodificar". */
export type PuntoManual = { lat: number; lng: number; geoNormalizada: string | null }

/** null si el punto no es manual (ahí "Volver a geocodificar" no descarta nada del analista). */
export function puntoManual(d: Pick<Destino, 'geoFuente' | 'lat' | 'lng' | 'geoNormalizada'>): PuntoManual | null {
  if (d.geoFuente !== 'manual' || d.lat == null || d.lng == null) return null
  return { lat: d.lat, lng: d.lng, geoNormalizada: d.geoNormalizada }
}

export type ParametrosAtencion = { atencionBaseMin: number; atencionPorBultoMin: number; atencionExpresoMin: number }

/**
 * Minutos de atención si el destino no tiene los suyos: la misma cuenta que usa Planificar
 * (`atencionEstimada` de server/parametros.ts; un test las compara): la base (la de expreso si lo es)
 * más lo de cada bulto.
 */
export function atencionEstimada(p: ParametrosAtencion, bultos: number, esExpreso: boolean): number {
  const base = esExpreso ? p.atencionExpresoMin : p.atencionBaseMin
  return Math.round((base + p.atencionPorBultoMin * bultos) * 10) / 10
}

/**
 * El cliente del remito, si dice algo que el nombre del destino no dice ya ("CHEN CHU CHU" en el
 * destino "CHEN CHU CHU, PASTEUR 98" no suma nada). null si no hay que mostrarlo.
 */
export function clienteDistinto(cliente: string | null | undefined, destino: string): string | null {
  const c = plano(cliente ?? '').replace(/[^a-z0-9ñ]+/g, ' ').trim()
  if (!c) return null
  const d = plano(destino).replace(/[^a-z0-9ñ]+/g, ' ').trim()
  return d === c || d.startsWith(`${c} `) ? null : (cliente ?? '').trim()
}
