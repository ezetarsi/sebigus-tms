/**
 * Lo que el analista carga a mano en una jornada (Costos → "Lo que se pagó de verdad"): queda anotado
 * en `jornadas.manuales` y la importación de Odoo no lo pisa. Lo demás refleja lo que dice la citación.
 */
import type { jornadas } from '../db/schema'

/** Lo que el analista puede cargar a mano en una jornada (las claves de `jornadas.manuales`). */
export type CampoManual = 'costoRealServicio' | 'costoRealExtra' | 'peajes' | 'fin' | 'notas'

/** Qué campos pasan a ser del analista (cambió el valor) y cuáles vuelven a Odoo (los vació). */
export function cambiosManuales(
  actual: Pick<typeof jornadas.$inferSelect, 'costoRealServicio' | 'costoRealExtra' | 'peajes' | 'finReal' | 'notas'>,
  nuevo: Partial<{ costoRealServicio: number | null; costoRealExtra: number | null; peajes: number; fin: Date | null; notas: string | null }>,
): { agregar: CampoManual[]; quitar: CampoManual[] } {
  const antes: Record<CampoManual, unknown> = {
    costoRealServicio: actual.costoRealServicio,
    costoRealExtra: actual.costoRealExtra,
    peajes: actual.peajes,
    fin: actual.finReal?.getTime() ?? null,
    notas: actual.notas,
  }
  const agregar: CampoManual[] = []
  const quitar: CampoManual[] = []
  for (const [k, v] of Object.entries(nuevo) as [CampoManual, unknown][]) {
    if (v === undefined) continue
    const valor = v instanceof Date ? v.getTime() : v
    if (valor === null || valor === '') quitar.push(k)
    else if (valor !== antes[k]) agregar.push(k)
  }
  return { agregar, quitar }
}
