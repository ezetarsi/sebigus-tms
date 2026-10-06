/**
 * Importes y cantidades del chofer, como se escriben acá: la coma es el decimal y el punto separa
 * los miles. El teclado numérico del celular suele tener sólo el punto: un punto que no puede ser de
 * miles ("1850.50", "2.5") es el decimal. Lo mismo que el resto del TMS (`leerNumero`).
 *
 * Los bultos de Odoo vienen con decimales largos (14,791666… = unidades / unidades por bulto) y su suma
 * en coma flotante deja colas como 114,00999999999999: el chofer ve, escribe y manda los bultos con un
 * decimal como mucho (`redondearBultos`), y una entrega es parcial sólo si lo que se ve es menos.
 */
import { leerNumero, pesos } from '@/lib/formato'

const centavos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cantidad = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 })

/** Los bultos con un decimal como mucho (lo que se ve en todos lados): 114,00999999999999 → 114. */
export const redondearBultos = (n: number) => Math.round(n * 10) / 10

/** La suma de los bultos de unos remitos, ya redondeada: 28,41 + 34 + 32 + 19,6 → 114. */
export const sumaBultos = (remitos: { bultos: number }[]) => redondearBultos(remitos.reduce((s, r) => s + r.bultos, 0))

/** ¿Lo entregado es menos de lo que iba? Con los dos números como los ve el chofer (98,3 de 98,326 es todo). */
export const esEntregaParcial = (entregados: number, iban: number) => redondearBultos(entregados) < redondearBultos(iban)

/** El importe de un gasto: "1.850,50", "1850,5" o "1850.50" → 1850.5. null si no es un importe válido. */
export function leerImporte(texto: string): number | null {
  const n = leerNumero(texto)
  return n != null && n > 0 ? Math.round(n * 100) / 100 : null
}

/**
 * Los bultos escritos: "12", "2,5", "2.5", "1.200". null si el campo está vacío o no es un número: en
 * ese caso no se guarda nada (ni el número de antes, ni 0) hasta que lo escriba. Con un decimal como mucho.
 */
export function leerBultos(texto: string): number | null {
  const n = leerNumero(texto)
  return n == null ? null : redondearBultos(Math.max(0, n))
}

/** Los bultos para el campo que se edita: coma decimal, sin separador de miles y sin colas (114,00999… → "114"). */
export const textoBultos = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '' : String(redondearBultos(n)).replace('.', ','))

/** $ 1.850 o, si tiene centavos, $ 1.850,50 (para que el chofer vea exactamente lo que va a guardar). */
export const pesosExactos = (n: number) => {
  const c = Math.round(n * 100) / 100
  return Number.isInteger(c) ? pesos(c) : centavos.format(c)
}

/** "1.200 bultos", "2,5 bultos", "1 bulto" (114,00999… → "114 bultos"). */
export const fmtBultos = (n: number) => {
  const r = redondearBultos(n)
  return `${cantidad.format(r)} ${r === 1 ? 'bulto' : 'bultos'}`
}
