/**
 * Guardar la asignación completa del plan (jornadas → vueltas → destinos), con control de versión.
 * El servidor recalcula con evaluarJornada, guarda las ETAs en las paradas y el plan de cada jornada,
 * enlaza los remitos con su parada y encola el dibujo por calle de las vueltas que cambiaron.
 */
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { JornadaPlan } from '../../shared/optimizador/tipos'
import { destinosAsignados, normalizarAsignacion, vuelveAlDeposito } from '../../shared/planes/armar'
import type { AsignacionJornada, ParadaDia, PlanDia, RespuestaAsignacion } from '../../shared/planes/tipos'
import type { Contexto } from '../contexto'
import type { Executor } from '../db/client'
import { jornadas, paradas, pedidos } from '../db/schema'
import { enSegundoPlano } from '../trabajos'
import type { LatLng } from '../geo/tipos'
import { fechaBA } from '../../shared/tiempo'
import { evaluar, matrizDelPlan, planificables } from './calculo'
import { anotar, exigirBorrador, publicarPlan, soltarParadas, subirVersion, type Autor } from './comun'
import { cargarDia, ErrorPlan, paradasAnteriores } from './dia'
import { dibujarPlan, geometriaVigente } from './geometria'

const item = z.object({ destinoId: z.number().int().positive(), fija: z.boolean().optional(), ordenFijo: z.boolean().optional() })

export const esquemaJornadasAsignacion = z
  .array(
    z.object({
      jornadaId: z.number().int().positive(),
      vueltas: z.array(z.array(item).max(500)).max(12),
    }),
  )
  .max(60)

export const esquemaAsignacion = z.object({ version: z.number().int().min(1), jornadas: esquemaJornadasAsignacion })

/**
 * Deja una asignación lista para usar contra este plan: jornadas del plan, destinos que se pueden
 * rutear, sin repetidos ni vueltas vacías. `ordenFijo` implica `fija`.
 */
export function prepararAsignacion(dto: PlanDia, pedida: AsignacionJornada[]): { asignacion: AsignacionJornada[]; descartados: number[] } {
  const ids = new Set(dto.jornadas.map((j) => j.id))
  for (const a of pedida) if (!ids.has(a.jornadaId)) throw new ErrorPlan(422, 'Hay un camión que ya no está en el plan. Recargá la pantalla.')
  const validos = planificables(dto)
  const descartados: number[] = []
  const limpia = pedida.map((a) => ({
    jornadaId: a.jornadaId,
    vueltas: a.vueltas.map((v) =>
      v
        .filter((it) => {
          if (validos.has(it.destinoId)) return true
          descartados.push(it.destinoId)
          return false
        })
        .map((it) => ({ destinoId: it.destinoId, fija: !!(it.fija || it.ordenFijo), ordenFijo: !!it.ordenFijo })),
    ),
  }))
  const normal = normalizarAsignacion(limpia)
  // Las jornadas que no vinieron quedan vacías.
  for (const j of dto.jornadas) if (!normal.some((a) => a.jornadaId === j.id)) normal.push({ jornadaId: j.id, vueltas: [] })
  normal.sort((a, b) => dto.jornadas.findIndex((j) => j.id === a.jornadaId) - dto.jornadas.findIndex((j) => j.id === b.jornadaId))
  return { asignacion: normal, descartados: [...new Set(descartados)] }
}

const valores = (filas: SQL[]) => sql.join(filas, sql`, `)

type Deseada = { jornadaId: number; destinoId: number; vuelta: number; orden: number; fija: boolean; ordenFijo: boolean }

/** Los puntos de cada vuelta de una jornada (para el dibujo por calle). */
function puntosVueltas(dto: PlanDia, jornadaId: number, vueltas: number[][]): LatLng[][] {
  const j = dto.jornadas.find((x) => x.id === jornadaId)!
  const dep = { lat: dto.deposito.lat, lng: dto.deposito.lng }
  const porId = new Map(dto.destinos.map((d) => [d.id, d]))
  return vueltas.map((v, i) => {
    const ps: LatLng[] = [dep, ...v.map((id) => ({ lat: porId.get(id)!.lat!, lng: porId.get(id)!.lng! }))]
    if (vuelveAlDeposito(j, i, vueltas.length)) ps.push(dep)
    return ps
  })
}

/**
 * Escribe paradas, remitos, ETAs y planes de una asignación ya preparada. Se usa al guardar y al
 * confirmar (con las jornadas recalculadas como citadas).
 */
export async function escribirAsignacion(
  ctx: Contexto,
  tx: Executor,
  dto: PlanDia,
  asignacion: AsignacionJornada[],
  planes: Map<number, JornadaPlan>,
): Promise<ParadaDia[]> {
  const deseadas: Deseada[] = asignacion.flatMap((a) =>
    a.vueltas.flatMap((v, vi) => v.map((it, oi) => ({ jornadaId: a.jornadaId, destinoId: it.destinoId, vuelta: vi + 1, orden: oi + 1, fija: !!it.fija, ordenFijo: !!it.ordenFijo }))),
  )
  const clave = (j: number, d: number) => `${j}:${d}`
  const existentes = new Map(dto.paradas.map((p) => [clave(p.jornadaId, p.destinoId), p]))
  const quedan = new Set(deseadas.map((d) => clave(d.jornadaId, d.destinoId)))
  const borrar = dto.paradas.filter((p) => !quedan.has(clave(p.jornadaId, p.destinoId))).map((p) => p.id)

  // Lo que sale del plan vuelve a pendiente.
  await soltarParadas(tx, borrar)
  // Un remito que Odoo anuló (o que ya se entregó) mientras estaba en una parada de este plan sale de la parada: no
  // viaja, no se carga y no va en la hoja de ruta. (La sincronización ya los suelta; esto cubre lo que quedó de antes.)
  // En el plan de un día que ya pasó, no: ahí lo entregado es lo que llevó el camión (Costos lo cuenta, y en Odoo su
  // renglón queda), aunque se vuelva a borrador para corregir algo.
  const siguen = dto.plan.fecha >= fechaBA() ? dto.paradas.filter((p) => !borrar.includes(p.id)).map((p) => p.id) : []
  if (siguen.length)
    await tx
      .update(pedidos)
      .set({ paradaId: null, actualizado: new Date() })
      .where(and(inArray(pedidos.paradaId, siguen), inArray(pedidos.estado, ['anulado', 'entregado'])))

  const ids = new Map<string, number>()
  const actualizar = deseadas.filter((d) => existentes.has(clave(d.jornadaId, d.destinoId)))
  for (const d of actualizar) ids.set(clave(d.jornadaId, d.destinoId), existentes.get(clave(d.jornadaId, d.destinoId))!.id)
  if (actualizar.length) {
    await tx.execute(sql`
      update paradas set vuelta = v.vuelta, orden = v.orden, fija = v.fija, orden_fijo = v.orden_fijo
      from (values ${valores(actualizar.map((d) => sql`(${ids.get(clave(d.jornadaId, d.destinoId))}::int, ${d.vuelta}::int, ${d.orden}::int, ${d.fija}::boolean, ${d.ordenFijo}::boolean)`))})
        as v(id, vuelta, orden, fija, orden_fijo)
      where paradas.id = v.id`)
  }
  const nuevas = deseadas.filter((d) => !existentes.has(clave(d.jornadaId, d.destinoId)))
  if (nuevas.length) {
    const filas = await tx
      .insert(paradas)
      .values(nuevas.map((d) => ({ jornadaId: d.jornadaId, destinoId: d.destinoId, vuelta: d.vuelta, orden: d.orden, fija: d.fija, ordenFijo: d.ordenFijo })))
      .returning({ id: paradas.id, jornadaId: paradas.jornadaId, destinoId: paradas.destinoId })
    for (const f of filas) ids.set(clave(f.jornadaId, f.destinoId), f.id)
  }

  // Los remitos de cada destino asignado van en su parada (incluidos los pendientes nuevos), salvo los retiros:
  // esos no van en nuestros camiones (shared/alcance.ts). Lo que Odoo anuló o ya se entregó nunca vuelve a planificado.
  if (deseadas.length) {
    await tx.execute(sql`
      update pedidos set parada_id = v.parada_id, estado = 'planificado', actualizado = now()
      from (values ${valores(deseadas.map((d) => sql`(${d.destinoId}::int, ${ids.get(clave(d.jornadaId, d.destinoId))}::int)`))}) as v(destino_id, parada_id)
      where pedidos.destino_id = v.destino_id
        and ((pedidos.parada_id is null and pedidos.estado in ('pendiente', 'no_entregado') and pedidos.tipo_entrega <> 'retiro')
          or (pedidos.parada_id = v.parada_id and pedidos.estado in ('pendiente', 'planificado', 'no_entregado'))
          or (pedidos.estado = 'no_entregado' and pedidos.tipo_entrega <> 'retiro' and pedidos.parada_id in (${paradasAnteriores(tx, dto.plan.fecha)})))`)
  }

  // ETAs y plan de cada jornada (con los id de las paradas).
  const etas: SQL[] = []
  for (const a of asignacion) {
    const plan = planes.get(a.jornadaId)
    if (!plan) continue
    const conIds: JornadaPlan = {
      ...plan,
      vueltas: plan.vueltas.map((v) => ({
        ...v,
        paradas: v.paradas.map((p) => {
          const id = ids.get(clave(a.jornadaId, Number(p.id)))!
          etas.push(sql`(${id}::int, ${Math.round(p.llegada)}::int, ${Math.round(p.salida)}::int)`)
          return { ...p, id: String(id) }
        }),
      })),
    }
    const vueltasIds = a.vueltas.map((v) => v.map((it) => it.destinoId))
    const antes = dto.paradas.filter((p) => p.jornadaId === a.jornadaId)
    const mismas = antes.length === vueltasIds.flat().length && antes.every((p) => vueltasIds[p.vuelta - 1]?.[p.orden - 1] === p.destinoId)
    const cambios: Partial<typeof jornadas.$inferInsert> = { plan: conIds }
    if (!mismas) cambios.geometria = vueltasIds.length ? geometriaVigente(ctx, puntosVueltas(dto, a.jornadaId, vueltasIds)) : null
    await tx.update(jornadas).set(cambios).where(eq(jornadas.id, a.jornadaId))
  }
  if (etas.length) {
    await tx.execute(sql`
      update paradas set eta_llegada = v.l, eta_salida = v.s
      from (values ${valores(etas)}) as v(id, l, s)
      where paradas.id = v.id`)
  }

  return deseadas.map((d) => {
    const id = ids.get(clave(d.jornadaId, d.destinoId))!
    const pp = planes
      .get(d.jornadaId)
      ?.vueltas[d.vuelta - 1]?.paradas.find((p) => p.id === String(d.destinoId))
    return {
      id,
      jornadaId: d.jornadaId,
      destinoId: d.destinoId,
      vuelta: d.vuelta,
      orden: d.orden,
      fija: d.fija,
      ordenFijo: d.ordenFijo,
      etaLlegada: pp ? Math.round(pp.llegada) : null,
      etaSalida: pp ? Math.round(pp.salida) : null,
      estado: 'pendiente',
    }
  })
}

export async function guardarAsignacion(ctx: Contexto, fecha: string, version: number, pedida: AsignacionJornada[], autor: Autor): Promise<RespuestaAsignacion> {
  const db = ctx.database.db
  const { dto, plan } = await cargarDia(db, fecha, autor.usuario.id)
  exigirBorrador(plan)
  if (plan.version !== version) throw new ErrorPlan(409, 'Otro analista cambió el plan mientras lo editabas.', { version: plan.version })
  const { asignacion, descartados } = prepararAsignacion(dto, pedida)
  // La matriz de lo asignado (lo demás no hace falta para guardar).
  const matriz = await matrizDelPlan(ctx, dto, destinosAsignados(asignacion))
  const planesJ = evaluar(dto, matriz, asignacion)

  const salida = await db.transaction(async (tx) => {
    const nueva = await subirVersion(tx, plan.id, version)
    const ps = await escribirAsignacion(ctx, tx, dto, asignacion, planesJ)
    await anotar(tx, autor, 'plan.asignacion', plan.id, {
      version: nueva,
      paradas: ps.length,
      jornadas: asignacion.filter((a) => a.vueltas.length).length,
    })
    return { version: nueva, paradas: ps }
  })

  publicarPlan(ctx, plan, salida.version, autor)
  enSegundoPlano(ctx, 'Dibujando las vueltas', dibujarPlan(ctx, plan.id))
  return { version: salida.version, planes: Object.fromEntries(planesJ), paradas: salida.paradas, descartados }
}
