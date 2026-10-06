/**
 * "Lo que se pagó de verdad" (detalle de una jornada): qué se manda al guardar. Sólo lo que el analista
 * tocó: lo que la pantalla muestra y nadie cambió (una extra que se calcula en $0, la observación de
 * Odoo) no se manda, porque lo que llega al servidor queda como cargado a mano y Odoo ya no lo corrige.
 */
import { textoNumero } from '@/lib/formato'
import { leerImporte } from './importe'

/** Lo que está guardado en la jornada (de Odoo o del analista), no lo que se calcula. */
export type Cargado = { servicio: number | null; extra: number | null; fin: string | null; finDeOdoo: boolean }

export type FormPagado = { servicio: string; extra: string; fin: string; nota: string }

export type CambiosPagado = Partial<{ costoRealServicio: number | null; costoRealExtra: number | null; fin: string | null; notas: string | null }>

/** Como se ve en pantalla, con el punto de miles (676.141, 67.614,1): `leerImporte` lo vuelve a leer igual. */
const importe = (n: number | null) => textoNumero(n)

/** Con qué arranca el formulario: lo guardado; lo que no hay queda vacío (el calculado va de pista). */
export function formPagado(c: Cargado, notas: string | null): FormPagado {
  return { servicio: importe(c.servicio), extra: importe(c.extra), fin: c.fin ?? '', nota: notas ?? '' }
}

/**
 * Lo que cambió entre cómo arrancó el formulario y cómo está ahora. Lo bloqueado (viene de Odoo) no se
 * manda. Vacío es borrar (vuelve a mandar Odoo). Un importe que no se entiende no se manda: se avisa.
 */
export function cambiosPagado(
  inicial: FormPagado,
  ahora: FormPagado,
  bloqueado: { servicio: boolean; extra: boolean; fin: boolean },
): { cambios: CambiosPagado } | { error: string } {
  const tocado = (k: keyof FormPagado) => ahora[k].trim() !== inicial[k].trim()
  const cambios: CambiosPagado = {}
  if (!bloqueado.servicio && tocado('servicio')) {
    const n = leerImporte(ahora.servicio)
    if (n === undefined) return { error: 'Revisá el servicio: escribilo como 680.000 (con números).' }
    cambios.costoRealServicio = n
  }
  if (!bloqueado.extra && tocado('extra')) {
    const n = leerImporte(ahora.extra)
    if (n === undefined) return { error: 'Revisá las horas extra: escribilo como 67.614 (con números).' }
    cambios.costoRealExtra = n
  }
  if (!bloqueado.fin && tocado('fin')) cambios.fin = ahora.fin.trim() || null
  if (tocado('nota')) cambios.notas = ahora.nota.trim() || null
  return { cambios }
}
