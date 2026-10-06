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

/**
 * Lo que escribe la persona en un campo numérico, como se escribe en Argentina: la coma es el
 * decimal y el punto separa los miles ("1.000" = mil, "9,5" = nueve y medio). El teclado numérico
 * del celular pone punto en vez de coma, así que un punto que NO puede ser de miles ("9.5", "0.32",
 * "1500.5") se toma como decimal. null si no es un número.
 */
export function leerNumero(texto: string): number | null {
  const s = texto.replace(/[\s $%]/g, '')
  if (!s) return null
  let limpio: string
  if (s.includes(',')) {
    if (s.indexOf(',') !== s.lastIndexOf(',')) return null
    limpio = s.replace(/\./g, '').replace(',', '.')
  } else if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(s)) {
    limpio = s.replace(/\./g, '')
  } else {
    limpio = s
  }
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(limpio)) return null
  const n = Number(limpio)
  return Number.isFinite(n) ? n : null
}

/** Un número para ponerlo en un campo editable: con coma decimal y sin separador de miles (9.5 → "9,5"). */
export const textoNumero = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '' : String(n).replace('.', ','))

/** "lun 6/10" */
export function fechaCorta(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const f = new Date(Date.UTC(y, m - 1, d, 12))
  const dia = new Intl.DateTimeFormat('es-AR', { weekday: 'short', timeZone: 'UTC' }).format(f).replace('.', '')
  return `${dia} ${d}/${m}`
}
