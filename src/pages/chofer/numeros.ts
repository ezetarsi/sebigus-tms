/**
 * Importes y cantidades del chofer, como se escriben acá: la coma es el decimal y el punto separa
 * los miles. El teclado numérico del celular suele tener sólo el punto: un punto que no puede ser de
 * miles ("1850.50", "2.5") es el decimal. Lo mismo que el resto del TMS (`leerNumero`).
 */
import { leerNumero, pesos } from '@/lib/formato'

const centavos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cantidad = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 })

/** El importe de un gasto: "1.850,50", "1850,5" o "1850.50" → 1850.5. null si no es un importe válido. */
export function leerImporte(texto: string): number | null {
  const n = leerNumero(texto)
  return n != null && n > 0 ? Math.round(n * 100) / 100 : null
}

/**
 * Los bultos escritos: "12", "2,5", "2.5", "1.200". null si el campo está vacío o no es un número: en
 * ese caso no se guarda nada (ni el número de antes, ni 0) hasta que lo escriba.
 */
export function leerBultos(texto: string): number | null {
  const n = leerNumero(texto)
  return n == null ? null : Math.max(0, n)
}

/** $ 1.850 o, si tiene centavos, $ 1.850,50 (para que el chofer vea exactamente lo que va a guardar). */
export const pesosExactos = (n: number) => (Number.isInteger(n) ? pesos(n) : centavos.format(n))

/** "1.200 bultos", "2,5 bultos", "1 bulto". */
export const fmtBultos = (n: number) => `${cantidad.format(n)} ${n === 1 ? 'bulto' : 'bultos'}`
