/**
 * Lo que comparten las escrituras del plan: el control de versión (dos analistas en el mismo plan),
 * el aviso por el bus y la bitácora.
 */
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Contexto, UsuarioSesion } from '../contexto'
import type { Executor } from '../db/client'
import { eventos, paradas, pedidos, planes } from '../db/schema'
import { ErrorPlan, type FilaPlan } from './dia'

/** Los estados de un remito que el planificador puede mover; anulado, entregado (y en ruta) no se tocan. */
export const ESTADOS_MOVIBLES = ['pendiente', 'planificado', 'no_entregado'] as const

/**
 * Suelta los remitos de unas paradas (vuelven a pendientes) y borra las paradas. Un remito que Odoo anuló o que ya
 * se entregó queda como está: sólo se lo saca de la parada.
 */
export async function soltarParadas(db: Executor, paradaIds: number[]): Promise<void> {
  if (!paradaIds.length) return
  await db
    .update(pedidos)
    .set({ paradaId: null, estado: sql`case when ${pedidos.estado} in ('pendiente', 'planificado', 'no_entregado') then 'pendiente' else ${pedidos.estado} end`, actualizado: new Date() })
    .where(inArray(pedidos.paradaId, paradaIds))
  await db.delete(paradas).where(inArray(paradas.id, paradaIds))
}

/** Quién escribe: el usuario y la pestaña (para no rebotarle su propio cambio por el bus). */
export type Autor = { usuario: UsuarioSesion; pestana?: string }

/**
 * Sube la versión del plan. Si se pasa `esperada` y no coincide, otro analista guardó en el medio:
 * 409 con la versión actual.
 */
export async function subirVersion(db: Executor, planId: number, esperada?: number): Promise<number> {
  const condicion = esperada == null ? eq(planes.id, planId) : and(eq(planes.id, planId), eq(planes.version, esperada))
  const [fila] = await db
    .update(planes)
    .set({ version: sql`${planes.version} + 1` })
    .where(condicion)
    .returning({ version: planes.version })
  if (fila) return fila.version
  const [actual] = await db.select({ version: planes.version }).from(planes).where(eq(planes.id, planId))
  throw new ErrorPlan(409, 'Otro analista cambió el plan mientras lo editabas.', { version: actual?.version ?? null })
}

export function exigirBorrador(plan: Pick<FilaPlan, 'estado'>): void {
  if (plan.estado !== 'borrador') throw new ErrorPlan(409, 'El plan ya está confirmado: volvelo a borrador para cambiarlo.')
}

/**
 * Lo mismo que exigirBorrador pero adentro de la transacción y contra lo que hay ahora en la base: toma el plan
 * (otra escritura del mismo plan espera a que esta termine) y exige que siga en borrador. Sin esto, alguien que
 * confirmó entre la lectura y la escritura no se nota. `historico`: el día sólo tenía historia de Odoo (en la base
 * figura cerrado, para el TMS es un borrador).
 */
export async function tomarBorrador(db: Executor, planId: number, historico = false): Promise<void> {
  const [p] = await db.select({ estado: planes.estado }).from(planes).where(eq(planes.id, planId)).for('update')
  if (!p || (p.estado !== 'borrador' && !(historico && p.estado === 'cerrado'))) throw new ErrorPlan(409, 'El plan ya está confirmado: volvelo a borrador para cambiarlo.')
}

export function publicarPlan(ctx: Contexto, plan: { id: number; fecha: string }, version: number, autor: Autor): void {
  ctx.bus.publicar({
    canal: `plan:${plan.fecha}`,
    tipo: 'plan-actualizado',
    datos: { planId: plan.id, fecha: plan.fecha, version, por: autor.usuario.nombre },
    origen: autor.pestana,
  })
}

export async function anotar(db: Executor, autor: Autor, tipo: string, entidadId: string | number, datos: unknown, jornadaId?: number): Promise<void> {
  await db.insert(eventos).values({ usuarioId: autor.usuario.id, jornadaId: jornadaId ?? null, tipo, entidad: tipo.split('.')[0], entidadId: String(entidadId), datos: datos as object })
}
