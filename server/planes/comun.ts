/**
 * Lo que comparten las escrituras del plan: el control de versión (dos analistas en el mismo plan),
 * el aviso por el bus y la bitácora.
 */
import { and, eq, sql } from 'drizzle-orm'
import type { Contexto, UsuarioSesion } from '../contexto'
import type { Executor } from '../db/client'
import { eventos, planes } from '../db/schema'
import { ErrorPlan, type FilaPlan } from './dia'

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
