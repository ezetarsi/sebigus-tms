export { hhmm, duracion, fechaBA } from '@shared/tiempo'

const pesosFmt = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 })
const numFmt = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 })
const enteroFmt = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 })

/** $ 676.141 */
export const pesos = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : pesosFmt.format(n))
/** $ 676 mil / $ 1,2 M (para tarjetas). */
export function pesosCorto(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—'
  const a = Math.abs(n)
  if (a >= 1_000_000) return `$ ${numFmt.format(n / 1_000_000)} M`
  if (a >= 10_000) return `$ ${enteroFmt.format(n / 1000)} mil`
  return pesosFmt.format(n)
}
export const numero = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : numFmt.format(n))
export const entero = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : enteroFmt.format(n))
export const km = (metros: number) => `${numFmt.format(metros / 1000)} km`
export const pct = (x: number) => `${enteroFmt.format(x * 100)} %`

/** "lun 6/10" */
export function fechaCorta(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const f = new Date(Date.UTC(y, m - 1, d, 12))
  const dia = new Intl.DateTimeFormat('es-AR', { weekday: 'short', timeZone: 'UTC' }).format(f).replace('.', '')
  return `${dia} ${d}/${m}`
}
