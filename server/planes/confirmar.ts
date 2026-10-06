/**
 * Confirmar el plan: validarlo (nada fuera de horario, nada sobrecargado), pasar las jornadas a
 * confirmadas con el código de 6 dígitos del chofer, los remitos a planificados, el plan a
 * confirmado, y mandarlo a Odoo (escribirPlanEnOdoo). Mientras ninguna jornada haya arrancado se
 * puede volver a borrador (los códigos se conservan).
 */
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import type { JornadaPlan } from '../../shared/optimizador/tipos'
import { duracion, hhmm } from '../../shared/tiempo'
import type { AsignacionJornada, PlanDia, ResultadoConfirmar, Validacion } from '../../shared/planes/tipos'
import { nombreRequisito, requisitosQueFaltan } from '../../shared/requisitos'
import { nuevoCodigoJornada, revocarDispositivos } from '../auth'
import type { Contexto } from '../contexto'
import { jornadas, paradas, pedidos, planes, vehiculos } from '../db/schema'
import { citacionCanceladaPorElTms, escribeEnOdoo, escribiendoEnOdoo, escribirPlanEnOdoo } from '../odoo/escribir'
import { ultimaLectura } from '../odoo/sincronizar'
import { escribirAsignacion, prepararAsignacion } from './asignacion'
import { evaluar, matrizDelPlan } from './calculo'
import { anotar, ESTADOS_MOVIBLES, publicarPlan, subirVersion, type Autor } from './comun'
import { asignacionGuardada, cargarDia, ErrorPlan, jornadaOpt } from './dia'

const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 })

/** Errores (no se puede confirmar) y avisos (se puede, pero que lo sepa). */
export function validarPlan(dto: PlanDia, asignacion: AsignacionJornada[], planesJ: Map<number, JornadaPlan>): Validacion {
  const errores: string[] = []
  const avisos: string[] = []
  const extras: string[] = []
  const destinos = new Map(dto.destinos.map((d) => [d.id, d]))
  if (dto.plan.estado !== 'borrador') errores.push('El plan ya está confirmado.')
  if (!dto.jornadas.length) errores.push('No hay camiones en el plan.')
  for (const j of dto.jornadas) {
    const nombre = j.vehiculo.nombre
    const a = asignacion.find((x) => x.jornadaId === j.id)
    const plan = planesJ.get(j.id)
    if (!a || !a.vueltas.some((v) => v.length) || !plan || !plan.paradas) {
      errores.push(`${nombre} no tiene paradas: asignale entregas o sacalo del plan.`)
      continue
    }
    for (const v of plan.vueltas) {
      if (v.sobrecarga) errores.push(`${nombre}, vuelta ${v.numero}: lleva ${Math.round(v.bultos)} bultos y entran ${j.capacidadBultos ?? '?'}.`)
      for (const p of v.paradas) {
        const d = destinos.get(Number(p.id))
        if (p.fueraDeVentana) {
          const ventanas = (d?.ventanas ?? []).map((w) => `${hhmm(w.desde)}–${hhmm(w.hasta)}`).join(' / ')
          errores.push(`${nombre} llega a ${d?.nombre ?? 'una parada'} a las ${hhmm(p.llegada)} y recibe ${ventanas}.`)
        }
        const faltan = d ? requisitosQueFaltan(d.requiere, j.opt.habilidades) : []
        if (d && faltan.length) errores.push(`${nombre} no puede ir a ${d.nombre}: ${faltan.map((r) => `"${nombreRequisito(r)}"`).join(', ')}.`)
        if (d?.geoRevisar) avisos.push(`La ubicación de ${d.nombre} es dudosa: revisala en el mapa.`)
      }
    }
    if (plan.vueltas.length > j.vueltasMax) errores.push(`${nombre} tiene ${plan.vueltas.length} vueltas y el máximo es ${j.vueltasMax}.`)
    if (plan.extraMin > 0.5) {
      const paga = plan.extraPagaMin > 0 ? `se pagan ${duracion(plan.extraPagaMin)} extra (${pesos.format(plan.costo.extra)})` : 'está dentro de la tolerancia, no se paga'
      extras.push(`${nombre} termina a las ${hhmm(plan.fin)}: se pasa ${duracion(plan.extraMin)} de las ${duracion(j.pagasMin)} pagas y ${paga}.`)
    }
  }
  return { errores, avisos: [...extras, ...new Set(avisos)] }
}

export async function validar(ctx: Contexto, fecha: string): Promise<Validacion> {
  const { dto } = await cargarDia(ctx.database.db, fecha)
  const asignacion = prepararAsignacion(dto, asignacionGuardada(dto)).asignacion
  const matriz = await matrizDelPlan(ctx, dto)
  const v = validarPlan(dto, asignacion, evaluar(dto, matriz, asignacion))
  const sinAsignar = dto.destinos.filter((d) => d.lat != null && d.remitos > 0 && !dto.paradas.some((p) => p.destinoId === d.id)).length
  if (sinAsignar && dto.plan.estado === 'borrador') v.avisos.push(`Quedan ${sinAsignar} destinos pendientes sin asignar (siguen para otro día).`)
  if (dto.plan.estado === 'borrador') v.avisos.push(...(await avisosDeSacados(ctx, dto.plan.id)))
  return v
}

/**
 * Los camiones que se sacaron del plan y cuya citación sigue viva en Odoo (la pantalla no los muestra): que el analista
 * sepa que se cancela al confirmar o, con la escritura apagada, que la tiene que cancelar él en Odoo.
 */
export async function avisosDeSacados(ctx: Contexto, planId: number): Promise<string[]> {
  const db = ctx.database.db
  const sacados = await db
    .select({ id: jornadas.id, citacionId: jornadas.odooCitacionId, vehiculo: vehiculos.nombre })
    .from(jornadas)
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .where(and(eq(jornadas.planId, planId), eq(jornadas.origen, 'tms'), eq(jornadas.estado, 'cancelada'), isNotNull(jornadas.odooCitacionId)))
  const lectura = ultimaLectura.get(ctx.odoo)
  const avisos: string[] = []
  for (const s of sacados) {
    const enOdoo = lectura?.citaciones.find((c) => c.id === s.citacionId)
    if (enOdoo && enOdoo.state !== 'draft' && enOdoo.state !== 'pending') continue
    if (await citacionCanceladaPorElTms(db, s.id, s.citacionId!)) continue
    const cual = `la citación ${enOdoo?.name ?? s.citacionId} de ${s.vehiculo}`
    avisos.push(
      escribeEnOdoo(ctx)
        ? `Sacaste ${s.vehiculo} del plan: al confirmar se cancela en Odoo ${cual}.`
        : `Sacaste ${s.vehiculo} del plan, pero la escritura en Odoo está apagada: ${cual} sigue viva allá. Cancelala en Odoo si no va.`,
    )
  }
  return avisos
}

export async function confirmarPlan(ctx: Contexto, fecha: string, version: number, autor: Autor): Promise<ResultadoConfirmar> {
  const db = ctx.database.db
  const { dto, plan, jornadas: filas } = await cargarDia(db, fecha, autor.usuario.id)
  if (plan.estado !== 'borrador') throw new ErrorPlan(409, 'El plan ya está confirmado.')
  if (plan.version !== version) throw new ErrorPlan(409, 'Otro analista cambió el plan mientras lo editabas.', { version: plan.version })
  const asignacion = prepararAsignacion(dto, asignacionGuardada(dto)).asignacion
  const matriz = await matrizDelPlan(ctx, dto)
  // Confirmadas, todas se pagan: se recalcula como citadas.
  const citadas = dto.jornadas.map((j) => ({ ...j, opt: { ...j.opt, citada: true } }))
  const planesJ = evaluar(dto, matriz, asignacion, citadas)
  const v = validarPlan(dto, asignacion, planesJ)
  if (v.errores.length) throw new ErrorPlan(422, v.errores[0], v)

  // Los códigos, antes de la transacción (se buscan contra toda la base). Se conservan si ya había.
  const codigos = new Map<number, string>()
  for (const j of filas) codigos.set(j.id, j.codigo ?? (await nuevoCodigoJornada(db, ctx.esDemo)))
  for (const [id, codigo] of codigos) if ([...codigos].some(([otro, c]) => otro !== id && c === codigo)) codigos.set(id, await nuevoCodigoJornada(db, ctx.esDemo))

  const nueva = await db.transaction(async (tx) => {
    const nv = await subirVersion(tx, plan.id, version)
    await escribirAsignacion(ctx, tx, dto, asignacion, planesJ)
    // Con las habilidades con que se validó (las del vehículo hoy): la foto de lo que se confirmó.
    for (const j of filas) await tx.update(jornadas).set({ estado: 'confirmada', codigo: codigos.get(j.id)!, habilidades: j.habilidades }).where(eq(jornadas.id, j.id))
    const ps = await tx
      .select({ id: paradas.id })
      .from(paradas)
      .where(
        inArray(
          paradas.jornadaId,
          filas.map((j) => j.id),
        ),
      )
    // Lo que Odoo anuló o ya se entregó no vuelve a planificado (no va en la hoja de ruta ni se carga).
    if (ps.length)
      await tx
        .update(pedidos)
        .set({ estado: 'planificado', actualizado: new Date() })
        .where(
          and(
            inArray(
              pedidos.paradaId,
              ps.map((p) => p.id),
            ),
            inArray(pedidos.estado, [...ESTADOS_MOVIBLES]),
          ),
        )
    await tx.update(planes).set({ estado: 'confirmado', confirmado: new Date(), confirmadoPor: autor.usuario.id }).where(eq(planes.id, plan.id))
    await anotar(tx, autor, 'plan.confirmado', plan.id, { version: nv, jornadas: filas.length, paradas: ps.length, avisos: v.avisos })
    return nv
  })

  let odoo: ResultadoConfirmar['odoo']
  try {
    odoo = await escribirPlanEnOdoo(ctx, plan.id)
  } catch (err) {
    ctx.log.error('Escribiendo el plan en Odoo', err)
    odoo = { escrito: false, motivo: `Odoo respondió con un error: ${(err as Error).message}` }
  }
  publicarPlan(ctx, plan, nueva, autor)
  return { version: nueva, jornadas: filas.map((j) => ({ id: j.id, codigo: codigos.get(j.id)! })), odoo, avisos: v.avisos }
}

export async function volverABorrador(ctx: Contexto, fecha: string, autor: Autor): Promise<number> {
  const db = ctx.database.db
  const { dto, plan, jornadas: filas } = await cargarDia(db, fecha, autor.usuario.id)
  if (plan.estado === 'borrador') return plan.version
  if (dto.arranco || plan.estado !== 'confirmado') throw new ErrorPlan(409, 'Ya arrancó alguna jornada: el plan no puede volver a borrador.')
  if (escribiendoEnOdoo(plan.id, ctx.odoo)) throw new ErrorPlan(409, 'Todavía se está escribiendo este plan en Odoo: esperá unos segundos y volvé a intentar.')
  const asignacion = prepararAsignacion(dto, asignacionGuardada(dto)).asignacion
  // En borrador, las jornadas que no vinieron de una citación vuelven a costar sólo si se usan.
  const matriz = await matrizDelPlan(ctx, dto)
  const enBorrador = dto.jornadas.map((j) => {
    const f = filas.find((x) => x.id === j.id)!
    return { ...j, opt: jornadaOpt({ ...f, estado: 'borrador' }, f.odooCitacionId != null) }
  })
  const planesJ = evaluar(dto, matriz, asignacion, enBorrador)
  const nueva = await db.transaction(async (tx) => {
    // Con el plan tomado, de nuevo: un chofer pudo arrancar (o alguien volvió a borrador) mientras se calculaba.
    const [ahora] = await tx.select({ estado: planes.estado }).from(planes).where(eq(planes.id, plan.id)).for('update')
    const arrancadas = await tx
      .select({ id: jornadas.id })
      .from(jornadas)
      .where(and(eq(jornadas.planId, plan.id), eq(jornadas.origen, 'tms'), inArray(jornadas.estado, ['en_curso', 'terminada'])))
    if (ahora?.estado !== 'confirmado' || arrancadas.length) throw new ErrorPlan(409, 'Ya arrancó alguna jornada: el plan no puede volver a borrador.')
    const nv = await subirVersion(tx, plan.id)
    for (const j of filas) await tx.update(jornadas).set({ estado: 'borrador' }).where(eq(jornadas.id, j.id))
    // Los teléfonos que ya habían entrado dejan de valer (401: la app guarda lo que tenga en la cola y pide el código
    // de nuevo, que se conserva; al reconfirmar entra y lo manda).
    await revocarDispositivos(
      tx,
      filas.map((j) => j.id),
    )
    await tx.update(planes).set({ estado: 'borrador', confirmado: null, confirmadoPor: null }).where(eq(planes.id, plan.id))
    await escribirAsignacion(ctx, tx, dto, asignacion, planesJ)
    await anotar(tx, autor, 'plan.borrador', plan.id, { version: nv })
    return nv
  })
  publicarPlan(ctx, plan, nueva, autor)
  return nueva
}
