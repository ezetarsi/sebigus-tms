/**
 * "Repetir el día": cómo estaba cada camión a la hora que se está repitiendo. Lo usan el mapa (el
 * estado de cada parada), el temporizador de cada camión, la lista y los números de arriba, así todo
 * cuenta lo mismo a esa hora y no lo de ahora.
 */
import { estaCerrada, type DetalleJornada, type JornadaVivo } from '@shared/chofer'
import { TEXTO_ESTADO, type SegmentoEstado } from '@shared/seguimiento'
import { grupoDeEstado, type GrupoEstado } from './filtros'

type ParadaEnElTiempo = Pick<DetalleJornada['paradas'][number], 'estado' | 'salidaReal' | 'salidaAuto' | 'llegadaAuto'>

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null)

/** Cuándo se cerró la parada (el botón, o lo que vio el GPS); null si no se sabe. */
function cierre(p: ParadaEnElTiempo): number | null {
  if (!estaCerrada(p.estado)) return null
  return ms(p.salidaReal) ?? ms(p.salidaAuto)
}

/** El estado de una parada a la hora t: cerrada (como quedó), en el cliente o pendiente. */
export function estadoParadaEn(p: ParadaEnElTiempo, t: number, finReal: number | null = null): string {
  const c = cierre(p)
  if (c != null ? c <= t : estaCerrada(p.estado) && finReal != null && finReal <= t) return p.estado
  const llego = ms(p.llegadaAuto)
  return llego != null && llego <= t ? 'en_destino' : 'pendiente'
}

/** El tramo de estados (en depósito, manejando…) que contiene la hora t. */
export function segmentoEn(segmentos: SegmentoEstado[], t: number): SegmentoEstado | null {
  return segmentos.find((x) => x.desde <= t && x.hasta >= t) ?? null
}

export type FotoRepeticion = {
  t: number
  grupo: GrupoEstado
  /** Lo que se lee: "En cliente", "Manejando", "Terminó", "Todavía no salió"… */
  estado: string
  cerradas: number
  entregadas: number
  noEntregadas: number
  total: number
  /** Si ya había terminado a esa hora, cuándo. */
  termino: number | null
}

/**
 * Cómo estaba una jornada a la hora t. Después del último tramo conocido, si ya había terminado,
 * "Terminó" (no "sin datos"); antes del primero, "Todavía no salió".
 */
export function fotoEn(j: Pick<JornadaVivo, 'finReal' | 'paradas'>, d: Pick<DetalleJornada, 'segmentos' | 'paradas' | 'finReal'> | undefined, t: number): FotoRepeticion {
  const finReal = ms(d?.finReal ?? j.finReal)
  const paradas = d?.paradas ?? []
  const estados = paradas.map((p) => estadoParadaEn(p, t, finReal))
  const cuenta = (...es: string[]) => estados.filter((e) => es.includes(e)).length
  const base = {
    t,
    cerradas: estados.filter((e) => estaCerrada(e)).length,
    entregadas: cuenta('entregada', 'parcial'),
    noEntregadas: cuenta('no_entregada'),
    total: d ? paradas.length : j.paradas.total,
  }
  if (finReal != null && t >= finReal) return { ...base, grupo: 'termino', estado: 'Terminó', termino: finReal }
  const segs = d?.segmentos ?? []
  const seg = segmentoEn(segs, t)
  if (seg) return { ...base, grupo: grupoDeEstado(seg.estado), estado: TEXTO_ESTADO[seg.estado], termino: null }
  if (!segs.length || t < segs[0].desde) return { ...base, grupo: 'sin_iniciar', estado: 'Todavía no salió', termino: null }
  // Entre tramos o después del último (sin datos a esa hora): lo último que se supo.
  const antes = [...segs].reverse().find((x) => x.hasta < t)!
  return { ...base, grupo: grupoDeEstado(antes.estado), estado: antes.estado === 'terminada' ? 'Terminó' : `${TEXTO_ESTADO[antes.estado]} (sin datos)`, termino: null }
}

/**
 * Desde y hasta cuándo se puede repetir el día: del primer punto de los recorridos hasta el último, o
 * hasta que terminó la última jornada si fue después (el "Terminé" llega unos segundos después de su
 * último punto). Así, al final de la repetición, los camiones que terminaron dicen "Terminó".
 */
export function rangoRepeticion(detalles: (Pick<DetalleJornada, 'recorrido' | 'finReal'> | undefined)[]): { desde: number; hasta: number } | null {
  let desde = Infinity
  let hasta = -Infinity
  for (const d of detalles) {
    const r = d?.recorrido
    if (!r?.length) continue
    desde = Math.min(desde, r[0][2])
    hasta = Math.max(hasta, r[r.length - 1][2], ms(d!.finReal) ?? -Infinity)
  }
  return Number.isFinite(desde) ? { desde, hasta } : null
}

/** Los números de arriba a la hora que se repite (lo que no se puede saber a esa hora, no se inventa). */
export function kpiEn(fotos: FotoRepeticion[]) {
  const total = fotos.reduce((s, f) => s + f.total, 0)
  const cerradas = fotos.reduce((s, f) => s + f.cerradas, 0)
  return { enRuta: fotos.filter((f) => f.grupo !== 'termino' && f.grupo !== 'sin_iniciar').length, total, cerradas }
}
