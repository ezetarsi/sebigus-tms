/**
 * TMS → Odoo. Lo llaman el planificador (al confirmar un plan) y la app del chofer (al entregar /
 * terminar). Si la escritura está apagada no hace nada y lo dice: el TMS funciona igual.
 *
 * Lo implementa el módulo de integraciones (citación por jornada, hoja de ruta por vuelta con sus
 * renglones `in_ruta` = vuelta, delivery_state de cada remito, hora de llegada y horas extra).
 */
import type { Contexto } from '../contexto'

export type ResultadoOdoo = { escrito: boolean; motivo?: string; detalle?: unknown }

function apagada(ctx: Contexto): string | null {
  if (!ctx.config.odoo.escritura) return 'La escritura en Odoo está apagada (ODOO_ESCRITURA=1 la prende).'
  if (!ctx.odoo.escribe) return `Odoo en modo ${ctx.odoo.modo}: no escribe.`
  return null
}

/** Al confirmar el plan: una citación por jornada y una hoja de ruta por vuelta. */
export async function escribirPlanEnOdoo(ctx: Contexto, planId: number): Promise<ResultadoOdoo> {
  const motivo = apagada(ctx)
  if (motivo) return { escrito: false, motivo }
  ctx.log.warn(`escribirPlanEnOdoo(${planId}): todavía no implementado`)
  return { escrito: false, motivo: 'Pendiente de implementar' }
}

/** Cuando el chofer marca una parada: el delivery_state de sus remitos. */
export async function registrarParadaEnOdoo(ctx: Contexto, paradaId: number): Promise<ResultadoOdoo> {
  const motivo = apagada(ctx)
  if (motivo) return { escrito: false, motivo }
  ctx.log.warn(`registrarParadaEnOdoo(${paradaId}): todavía no implementado`)
  return { escrito: false, motivo: 'Pendiente de implementar' }
}

/** Cuando termina la jornada: hora de llegada/liberación y horas extra en la citación. */
export async function cerrarJornadaEnOdoo(ctx: Contexto, jornadaId: number): Promise<ResultadoOdoo> {
  const motivo = apagada(ctx)
  if (motivo) return { escrito: false, motivo }
  ctx.log.warn(`cerrarJornadaEnOdoo(${jornadaId}): todavía no implementado`)
  return { escrito: false, motivo: 'Pendiente de implementar' }
}
