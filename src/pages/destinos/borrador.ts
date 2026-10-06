/**
 * Lo que el analista edita en la ficha de un destino (el borrador) y cómo convive con lo que llega
 * del servidor mientras tanto: el propio "Guardar punto", otro analista o la sincronización.
 */
import type { Destino } from './tipos'

/** Lo editable de la ficha (sin el punto, que va aparte). */
export type Borrador = Pick<Destino, 'nombre' | 'ventanas' | 'atencionMin' | 'requiere' | 'esExpreso' | 'telefono' | 'notas'>

export const deDestino = (d: Destino): Borrador => ({
  nombre: d.nombre,
  ventanas: d.ventanas,
  atencionMin: d.atencionMin,
  requiere: d.requiere,
  esExpreso: d.esExpreso,
  telefono: d.telefono,
  notas: d.notas,
})

const igual = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** Lo que cambió el analista respecto de lo guardado. */
export function cambiosDelBorrador(borrador: Borrador, guardado: Borrador): Partial<Borrador> {
  const c: Partial<Borrador> = {}
  for (const k of Object.keys(borrador) as (keyof Borrador)[]) {
    if (!igual(borrador[k], guardado[k])) (c as Record<string, unknown>)[k] = borrador[k]
  }
  return c
}

/**
 * Llegó otra versión del mismo destino (se guardó el punto, lo editó otro, sincronizó): se toma lo
 * nuevo sólo en lo que el analista no tocó. Lo que estaba escribiendo y no guardó queda.
 */
export function rebasarBorrador(borrador: Borrador, antes: Borrador, ahora: Borrador): Borrador {
  const salida = { ...ahora }
  for (const k of Object.keys(borrador) as (keyof Borrador)[]) {
    if (!igual(borrador[k], antes[k])) (salida as Record<string, unknown>)[k] = borrador[k]
  }
  return salida
}
