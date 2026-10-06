/**
 * Lo que marca el chofer, a Odoo: la entrega de cada parada (delivery_state de sus remitos) y el cierre de la
 * jornada (hora de llegada, horas extra y peajes de la citación).
 *
 * No se manda suelto: se ANOTA en `escrituras_odoo` en la misma transacción que la marca (si la marca se guardó, la
 * escritura queda pendiente aunque el servidor se reinicie) y una sola tarea las escribe EN ORDEN, de a una:
 *  - Cada escritura manda el estado de ese momento (lo lee de la base), así que dos marcas seguidas de la misma
 *    parada ("No pude" y enseguida "Entregué") nunca llegan a Odoo al revés: la última que se escribe es la vigente.
 *  - Si Odoo falla (caído, timeout, clave vencida, la citación todavía no existe), se reintenta con espera creciente.
 *    Mientras tanto lo que sigue de ESA jornada espera (el cierre no pasa antes que sus entregas); las demás siguen.
 *  - Las fallas quedan en la bitácora (`odoo.escritura_fallida`, y `odoo.escritura_abandonada` si no salió en días).
 */
import { asc, eq, inArray, isNull } from 'drizzle-orm'
import type { Contexto } from '../contexto'
import type { Executor } from '../db/client'
import { escriturasOdoo, eventos } from '../db/schema'
import { cerrarJornadaEnOdoo, escribeEnOdoo, registrarParadaEnOdoo, type ResultadoOdoo } from '../odoo/escribir'
import { seEstaCerrando } from '../trabajos'

/** Esperas entre intentos: 30 s, 2 min, 5 min, 15 min, 30 min y después cada hora. */
export const ESPERAS_ODOO_MS = [30_000, 120_000, 300_000, 900_000, 1_800_000, 3_600_000]
/** Se deja de intentar después de tantos intentos o de tantos días (queda en la bitácora para resolverlo a mano). */
const MAX_INTENTOS = 20
const MAX_EDAD_MS = 3 * 24 * 3600_000

const mensaje = (err: unknown) => String((err as Error)?.message ?? err)

/** Anota (dentro de la transacción de la marca) lo que hay que escribir en Odoo. Devuelve si anotó algo. */
export async function anotarEscrituras(tx: Executor, ctx: Contexto, jornadaId: number, paradaIds: number[], cierre: boolean): Promise<boolean> {
  if (!escribeEnOdoo(ctx)) return false
  const filas: (typeof escriturasOdoo.$inferInsert)[] = [...new Set(paradaIds)].map((paradaId) => ({ jornadaId, tipo: 'parada' as const, paradaId }))
  if (cierre) filas.push({ jornadaId, tipo: 'cierre' as const, paradaId: null })
  if (!filas.length) return false
  await tx.insert(escriturasOdoo).values(filas)
  return true
}

const enCurso = new WeakMap<Contexto, { otraVez: boolean; tarea: Promise<number> }>()

/**
 * Escribe lo pendiente (lo que ya se puede intentar). Una sola tarea a la vez por servidor: si ya hay una, se le pide
 * otra pasada al terminar y se espera esa. Devuelve cuántas escrituras salieron.
 */
export function escribirPendientesEnOdoo(ctx: Contexto): Promise<number> {
  const ya = enCurso.get(ctx)
  if (ya) {
    ya.otraVez = true
    return ya.tarea
  }
  const estado = { otraVez: false, tarea: Promise.resolve(0) }
  estado.tarea = (async () => {
    let total = 0
    try {
      do {
        estado.otraVez = false
        total += await unaPasada(ctx)
      } while (estado.otraVez && !seEstaCerrando(ctx))
    } finally {
      enCurso.delete(ctx)
    }
    return total
  })()
  enCurso.set(ctx, estado)
  return estado.tarea
}

async function unaPasada(ctx: Contexto): Promise<number> {
  const db = ctx.database.db
  if (!escribeEnOdoo(ctx)) return 0 // apagaron la escritura: lo anotado espera a que se prenda
  const pendientes = await db.select().from(escriturasOdoo).where(isNull(escriturasOdoo.hecho)).orderBy(asc(escriturasOdoo.id)).limit(500)
  const ahora = Date.now()
  /** Jornadas con algo anterior que todavía no salió: lo que sigue de ellas espera. */
  const frenadas = new Set<number>()
  const hechas = new Set<number>()
  let escritas = 0
  for (const e of pendientes) {
    if (seEstaCerrando(ctx)) break
    if (hechas.has(e.id) || frenadas.has(e.jornadaId)) continue
    if (e.proximo.getTime() > ahora) {
      frenadas.add(e.jornadaId)
      continue
    }
    let r: ResultadoOdoo
    try {
      r = e.tipo === 'parada' ? await registrarParadaEnOdoo(ctx, e.paradaId!) : await cerrarJornadaEnOdoo(ctx, e.jornadaId)
    } catch (err) {
      r = { escrito: false, motivo: mensaje(err), reintentar: true }
    }
    const intentos = e.intentos + 1
    const entidad = e.tipo === 'parada' ? { entidad: 'parada', entidadId: String(e.paradaId) } : { entidad: 'jornada', entidadId: String(e.jornadaId) }
    if (r.reintentar) {
      const abandonar = intentos >= MAX_INTENTOS || ahora - e.creado.getTime() > MAX_EDAD_MS
      const espera = ESPERAS_ODOO_MS[Math.min(intentos - 1, ESPERAS_ODOO_MS.length - 1)]
      await db
        .update(escriturasOdoo)
        .set({ intentos, error: r.motivo ?? 'Odoo no respondió', proximo: new Date(Date.now() + espera), ...(abandonar ? { hecho: new Date() } : {}) })
        .where(eq(escriturasOdoo.id, e.id))
      if (intentos === 1 || abandonar) {
        await db.insert(eventos).values({
          jornadaId: e.jornadaId,
          tipo: abandonar ? 'odoo.escritura_abandonada' : 'odoo.escritura_fallida',
          ...entidad,
          datos: { tipo: e.tipo, motivo: r.motivo ?? null, intentos },
        })
      }
      const que = e.tipo === 'parada' ? `la entrega de la parada ${e.paradaId}` : `el cierre de la jornada ${e.jornadaId}`
      if (abandonar) ctx.log.error(`Odoo: dejé de intentar escribir ${que} (${intentos} intentos)`, r.motivo)
      else ctx.log.warn(`Odoo: no pude escribir ${que}; reintento en ${Math.round(espera / 1000)} s`, r.motivo)
      if (!abandonar) frenadas.add(e.jornadaId)
      continue
    }
    // Salió (o no había nada que escribir: sin remitos de Odoo). Mandó el estado de ahora, así que también quedan
    // hechas las otras pendientes de lo mismo que se anotaron antes de leerlo.
    const mismas = pendientes.filter((x) => !hechas.has(x.id) && x.tipo === e.tipo && x.jornadaId === e.jornadaId && x.paradaId === e.paradaId).map((x) => x.id)
    await db
      .update(escriturasOdoo)
      .set({ hecho: new Date(), intentos, error: r.escrito ? null : (r.motivo ?? null) })
      .where(inArray(escriturasOdoo.id, mismas))
    for (const id of mismas) hechas.add(id)
    escritas++
  }
  return escritas
}
