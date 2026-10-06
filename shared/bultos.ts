/**
 * Los bultos, enteros en toda la app.
 *
 * Odoo trae "bultos equivalentes" con decimales: cantidad_bultos de un remito (14,79 o 0,12 cuando la mercadería
 * no llena una caja) y bulk_picking de un renglón de la hoja de ruta (19,5 pickeados de 21). En la calle una caja
 * empezada es una caja: se cargan, se cuentan y ocupan lugar enteras. Por eso cada remito (o renglón) se redondea
 * para arriba UNA vez, al leerlo de Odoo, y de ahí en más todo suma enteros: la carga de un camión, la de una vuelta,
 * los pendientes, la hoja de carga y Costos dicen lo mismo.
 */

/** Lo que se toma como "justo": 30,0000001 bultos (ruido de Odoo) son 30, no 31. */
const RUIDO = 1e-6

/** 14,79 → 15; 0,12 → 1; 30 → 30; 0, null o negativo → 0. */
export function bultosEnteros(n: number | null | undefined): number {
  if (n == null || !Number.isFinite(n) || n <= RUIDO) return 0
  return Math.ceil(n - RUIDO)
}
