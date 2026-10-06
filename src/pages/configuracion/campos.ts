/**
 * Los campos de Parámetros: del valor guardado al texto del campo y de vuelta.
 */
import { hhmm, leerNumero, textoNumero } from '@/lib/formato'
import { deHhmm } from '@shared/tiempo'

export type Tipo = 'hora' | 'horas' | 'min' | 'pesos' | 'pct' | 'num' | 'seg'

export function aTexto(v: number, t: Tipo): string {
  if (t === 'hora') return hhmm(v)
  if (t === 'horas') return textoNumero(v / 60)
  if (t === 'seg') return textoNumero(v / 1000)
  return textoNumero(v)
}

/** Como se escribe en Argentina en todos los campos ("1.000" = mil, "9,5" o "9.5" = nueve y medio). */
export function deTexto(s: string, t: Tipo): number | null {
  if (t === 'hora') return deHhmm(s)
  const n = leerNumero(s)
  if (n == null) return null
  if (t === 'horas') return Math.round(n * 60)
  if (t === 'seg') return Math.round(n * 1000)
  if (t === 'min') return Math.round(n)
  return n
}
