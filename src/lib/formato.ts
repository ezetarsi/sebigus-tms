export { hhmm, duracion, fechaBA } from '@shared/tiempo'

import { duracion } from '@shared/tiempo'

const pesosFmt = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 })
const numFmt = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 })
const enteroFmt = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 })
const campoFmt = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 10 })

/** Espacio que no parte el renglón: "$ 1,3 M", "9,5 %" y "8.000 kg" no quedan con la cifra en otra línea. */
export const NBSP = '\u00a0'

/** $ 676.141 */
export const pesos = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : pesosFmt.format(n))
/** $ 676 mil / $ 1,2 M (para tarjetas). */
export function pesosCorto(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—'
  const a = Math.abs(n)
  if (a >= 1_000_000) return `$${NBSP}${numFmt.format(n / 1_000_000)}${NBSP}M`
  if (a >= 10_000) return `$${NBSP}${enteroFmt.format(n / 1000)}${NBSP}mil`
  return pesosFmt.format(n)
}
export const numero = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : numFmt.format(n))
export const entero = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : enteroFmt.format(n))
export const km = (metros: number) => `${numFmt.format(metros / 1000)}${NBSP}km`
/** Una fracción como porcentaje: 0.42 → "42 %". */
export const pct = (x: number) => `${enteroFmt.format(x * 100)}${NBSP}%`
/** Un número que ya es un porcentaje, con coma: 9.5 → "9,5 %" (no "9.5 %"). */
export const porciento = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : `${numFmt.format(n)}${NBSP}%`)
/** 8000 → "8.000 kg". */
export const kg = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : `${enteroFmt.format(n)}${NBSP}kg`)

/** Minutos con coma y a lo sumo un decimal: 2.5 → "2,5 min"; desde una hora, "1 h 5 min". */
export function minutos(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—'
  return Math.abs(n) >= 60 ? duracion(n) : `${numFmt.format(n)}${NBSP}min`
}

/** Un tiempo corto en milisegundos: 20 → "20 ms", 1500 → "1,5 s" (y no "0,0 s" para 20 ms). */
export function demora(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  return Math.abs(ms) < 1000 ? `${enteroFmt.format(ms)}${NBSP}ms` : `${numFmt.format(ms / 1000)}${NBSP}s`
}

/**
 * Cuánto antes o después de lo planeado, en palabras (en vez de "+12" o "-105" con un guion que no dice nada):
 * 12 → "12 min tarde", -105 → "1 h 45 min antes", 0 → "a horario". Con referencia: contraPlan(-5, 'la citación')
 * → "5 min antes de la citación"; contraPlan(12, 'la citación') → "12 min después de la citación".
 */
export function contraPlan(min: number, referencia?: string): string {
  const m = Math.round(min)
  if (!m) return 'a horario'
  const d = duracion(Math.abs(m))
  if (referencia) return `${d} ${m > 0 ? 'después' : 'antes'} de ${referencia}`
  return `${d} ${m > 0 ? 'tarde' : 'antes'}`
}

/** "1 alerta", "3 alertas", "1 vehículo"; `varios` para los plurales que no terminan en s ("1 camión", "2 camiones"). */
export function plural(n: number, uno: string, varios = `${uno}s`): string {
  return `${entero(n)} ${n === 1 ? uno : varios}`
}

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

/**
 * Un número para ponerlo en un campo editable, como se escribe acá: coma decimal y punto de miles
 * (9.5 → "9,5", 676141 → "676.141", 1500.5 → "1.500,5"). `leerNumero` lo vuelve a leer igual.
 */
export const textoNumero = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '' : campoFmt.format(n))

/** "lun 6/10" */
export function fechaCorta(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const f = new Date(Date.UTC(y, m - 1, d, 12))
  const dia = new Intl.DateTimeFormat('es-AR', { weekday: 'short', timeZone: 'UTC' }).format(f).replace('.', '')
  return `${dia} ${d}/${m}`
}
