/**
 * De dónde sale la posición de un camión en En vivo: el rastreador GPS de Sebigus o el teléfono del operario (la app del
 * chofer). Con los dos, manda el rastreador y el teléfono cubre sus huecos (shared/seguimiento.ts). Acá: el ícono, la
 * batería de cada uno y cómo está el rastreador, en palabras.
 */
import { Satellite, Smartphone } from 'lucide-react'
import type { JornadaVivo } from '@shared/chofer'
import { rastreadorCallado, type FuenteGps } from '@shared/rastreo'
import { AJUSTES_SEGUIMIENTO } from '@shared/seguimiento'
import { cn } from '@/lib/cn'
import { duracion } from '@/lib/formato'

/** La fuente de la posición que se ve (si hay una). */
export function fuenteDe(j: JornadaVivo): FuenteGps | null {
  if (!j.ultimaPosicion) return null
  return j.ultimaPosicion.fuente ?? 'telefono'
}

export function IconoFuente({ fuente, className }: { fuente: FuenteGps; className?: string }) {
  return fuente === 'rastreador' ? <Satellite className={cn('size-3', className)} aria-label="del rastreador GPS" /> : <Smartphone className={cn('size-3', className)} aria-label="del teléfono" />
}

/** El rastreador que lleva ahora (no el que llevó y ya se liberó). */
export const rastreadorVigente = (j: JornadaVivo) => (j.rastreador && !j.rastreador.hasta ? j.rastreador : null)

/** La batería del teléfono: la de su latido, o la de su última posición (no la del rastreador). */
export function bateriaTelefono(j: JornadaVivo): number | null {
  const l = j.seguimiento?.ultimoLatido?.bateria
  if (l != null) return l
  return fuenteDe(j) === 'telefono' ? (j.ultimaPosicion?.bateria ?? null) : null
}

export type EstadoRastreador = { tono: 'verde' | 'naranja' | 'rojo' | 'neutro'; texto: string }

/** Cómo está el rastreador de la jornada: mandando, callado, olvidado en el depósito. */
export function estadoRastreador(j: JornadaVivo, ahora: number): EstadoRastreador | null {
  const r = j.rastreador
  if (!r) return null
  if (r.hasta) return { tono: 'neutro', texto: 'ya se devolvió' }
  const seQuedo = j.seguimiento?.rastreadorSeQuedo
  if (seQuedo) return { tono: 'rojo', texto: seQuedo.enDeposito ? 'quedó en el depósito' : 'quedó quieto en un lugar' }
  const callado = rastreadorCallado(r, ahora, AJUSTES_SEGUIMIENTO)
  if (callado) return { tono: callado.minutos > 30 ? 'rojo' : 'naranja', texto: callado.nunca ? 'todavía no mandó nada' : `no manda hace ${duracion(callado.minutos)}` }
  return { tono: 'verde', texto: fuenteDe(j) === 'rastreador' ? 'manda la posición' : 'mandando' }
}

export const COLOR_ESTADO_RASTREADOR: Record<EstadoRastreador['tono'], string> = { verde: 'text-verde', naranja: 'text-naranja', rojo: 'text-rojo', neutro: 'text-tenue' }
