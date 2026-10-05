/**
 * Jornadas del plan: sumar un camión (con los valores por defecto de Configuración y los del
 * vehículo), editarla, quitarla (sus remitos vuelven a pendientes) y traer las citaciones de Odoo.
 */
import { eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { deHoraOdoo } from '../../shared/tiempo'
import type { Contexto } from '../contexto'
import type { Executor } from '../db/client'
import { jornadas, paradas, pedidos, transportistas, vehiculos } from '../db/schema'
import { COLORES_JORNADA } from '../odoo/sincronizar'
import type { CitacionOdoo } from '../odoo/tipos'
import type { Parametros } from '../parametros'
import { anotar, exigirBorrador, publicarPlan, subirVersion, type Autor } from './comun'
import { adoptarHistorico, cargarDia, ErrorPlan } from './dia'

type Vehiculo = typeof vehiculos.$inferSelect

/** El primer color de la paleta que no usa otra jornada del plan (el del vehículo si está libre). */
export function colorLibre(usados: string[], preferido?: string | null): string {
  const u = new Set(usados.map((c) => c.toLowerCase()))
  if (preferido && !u.has(preferido.toLowerCase())) return preferido
  return COLORES_JORNADA.find((c) => !u.has(c.toLowerCase())) ?? COLORES_JORNADA[usados.length % COLORES_JORNADA.length]
}

/** Valores de una jornada nueva: los generales de Configuración, pisados por los del vehículo. */
export function valoresJornada(p: Parametros, v: Vehiculo, color: string, extra: Partial<typeof jornadas.$inferInsert> = {}): typeof jornadas.$inferInsert {
  const servicio = extra.costoServicio ?? v.costoServicio ?? p.costoServicio
  return {
    planId: 0,
    vehiculoId: v.id,
    color,
    inicioMin: p.inicioMin,
    cargaMin: p.cargaMin,
    cargaMinPorBulto: p.cargaMinPorBulto,
    pagasMin: p.pagasMin,
    extraMaxMin: p.extraMaxMin,
    vueltasMax: p.vueltasMax,
    finModo: 'ultima_entrega',
    capacidadBultos: v.capacidadBultos ?? p.capacidadBultos,
    capacidadKg: v.capacidadKg,
    costoServicio: servicio,
    costoHoraExtra: Math.round((servicio * (v.pctHoraExtra ?? p.pctHoraExtra)) / 100),
    redondeo: p.redondeoExtra,
    costoRegresoOperario: p.costoRegresoOperario,
    costoKm: p.costoKm,
    habilidades: v.habilidades,
    ...extra,
  }
}

async function vehiculoDeReparto(db: Executor, id: number): Promise<Vehiculo> {
  const [v] = await db.select().from(vehiculos).where(eq(vehiculos.id, id))
  if (!v || !v.activo) throw new ErrorPlan(404, 'Ese vehículo no existe o no está activo.')
  if (v.esRetiro) throw new ErrorPlan(422, `${v.nombre} es un retiro: no se rutea.`)
  return v
}

export async function agregarJornada(ctx: Contexto, fecha: string, vehiculoId: number, autor: Autor): Promise<void> {
  const db = ctx.database.db
  const dia = await cargarDia(db, fecha, autor.usuario.id)
  const { plan, jornadas: js, parametros } = dia
  exigirBorrador(plan)
  const v = await vehiculoDeReparto(db, vehiculoId)
  if (js.some((j) => j.vehiculoId === v.id)) throw new ErrorPlan(409, `${v.nombre} ya está en el plan de este día.`)
  const version = await db.transaction(async (tx) => {
    const nueva = await subirVersion(tx, plan.id)
    await adoptarHistorico(tx, dia)
    const [j] = await tx
      .insert(jornadas)
      .values({ ...valoresJornada(parametros, v, colorLibre(js.map((x) => x.color), v.color)), planId: plan.id })
      .returning({ id: jornadas.id })
    await anotar(tx, autor, 'jornada.agregada', j.id, { vehiculoId: v.id, plan: plan.id }, j.id)
    return nueva
  })
  publicarPlan(ctx, plan, version, autor)
}

export const esquemaEditarJornada = z
  .object({
    inicioMin: z.number().int().min(0).max(1439),
    finModo: z.enum(['ultima_entrega', 'deposito']),
    capacidadBultos: z.number().int().min(1).max(10_000).nullable(),
    capacidadKg: z.number().int().min(1).max(100_000).nullable(),
    extraMaxMin: z.number().int().min(0).max(600),
    vueltasMax: z.number().int().min(1).max(6),
    pagasMin: z.number().int().min(60).max(1440),
    cargaMin: z.number().int().min(0).max(300),
    cargaMinPorBulto: z.number().min(0).max(5),
    costoServicio: z.number().min(0).max(100_000_000),
    costoHoraExtra: z.number().min(0).max(100_000_000),
    costoRegresoOperario: z.number().min(0).max(10_000_000),
    costoKm: z.number().min(0).max(100_000),
    choferNombre: z.string().trim().max(80).nullable(),
    choferTelefono: z.string().trim().max(40).nullable(),
    notas: z.string().max(2000).nullable(),
  })
  .partial()

export type EditarJornada = z.infer<typeof esquemaEditarJornada>

/** Lo que se puede tocar con el plan confirmado (no cambia la ruta). */
const SIEMPRE_EDITABLE = new Set(['choferNombre', 'choferTelefono', 'notas'])

export async function editarJornada(ctx: Contexto, fecha: string, id: number, cambios: EditarJornada, autor: Autor): Promise<void> {
  const db = ctx.database.db
  const { plan, jornadas: js, parametros } = await cargarDia(db, fecha, autor.usuario.id)
  const j = js.find((x) => x.id === id)
  if (!j) throw new ErrorPlan(404, 'Ese camión no está en el plan de este día.')
  if (Object.keys(cambios).some((k) => !SIEMPRE_EDITABLE.has(k))) exigirBorrador(plan)
  const set: Partial<typeof jornadas.$inferInsert> = { ...cambios }
  // Si cambió el servicio y no la hora extra, la extra sigue siendo el mismo % del servicio.
  if (cambios.costoServicio != null && cambios.costoHoraExtra == null) {
    const pct = j.costoServicio > 0 ? j.costoHoraExtra / j.costoServicio : parametros.pctHoraExtra / 100
    set.costoHoraExtra = Math.round(cambios.costoServicio * pct)
  }
  if (cambios.finModo && cambios.finModo !== j.finModo) set.geometria = null
  if (cambios.choferNombre === '') set.choferNombre = null
  if (cambios.choferTelefono === '') set.choferTelefono = null
  const version = await db.transaction(async (tx) => {
    const nueva = await subirVersion(tx, plan.id)
    await tx.update(jornadas).set(set).where(eq(jornadas.id, id))
    await anotar(tx, autor, 'jornada.editada', id, cambios, id)
    return nueva
  })
  publicarPlan(ctx, plan, version, autor)
}

/** Quita jornadas del plan: sus remitos vuelven a pendientes. */
async function borrarJornadas(tx: Executor, ids: number[]): Promise<void> {
  if (!ids.length) return
  const ps = await tx.select({ id: paradas.id }).from(paradas).where(inArray(paradas.jornadaId, ids))
  if (ps.length)
    await tx
      .update(pedidos)
      .set({ paradaId: null, estado: 'pendiente', actualizado: new Date() })
      .where(
        inArray(
          pedidos.paradaId,
          ps.map((p) => p.id),
        ),
      )
  await tx.delete(jornadas).where(inArray(jornadas.id, ids))
}

export async function quitarJornada(ctx: Contexto, fecha: string, id: number, autor: Autor): Promise<void> {
  const db = ctx.database.db
  const { plan, jornadas: js } = await cargarDia(db, fecha, autor.usuario.id)
  exigirBorrador(plan)
  const j = js.find((x) => x.id === id)
  if (!j) throw new ErrorPlan(404, 'Ese camión no está en el plan de este día.')
  const version = await db.transaction(async (tx) => {
    const nueva = await subirVersion(tx, plan.id)
    await borrarJornadas(tx, [id])
    await anotar(tx, autor, 'jornada.quitada', id, { vehiculoId: j.vehiculoId, plan: plan.id })
    return nueva
  })
  publicarPlan(ctx, plan, version, autor)
}

export type ResultadoCitaciones = {
  creadas: number
  omitidas: { citacion: string; motivo: string }[]
  /** Si no hubo citaciones ese día: la última fecha que tiene (para ofrecer copiarlas). */
  ultimaFecha: string | null
  encontradas: number
}

/**
 * Las citaciones de Odoo de una fecha como jornadas. Con `desdeFecha` copia los camiones citados ese
 * otro día (sin vincular la citación: es otra fecha).
 */
export async function traerCitaciones(ctx: Contexto, fecha: string, autor: Autor, desdeFecha?: string): Promise<ResultadoCitaciones> {
  const db = ctx.database.db
  const dia = await cargarDia(db, fecha, autor.usuario.id)
  const { plan, jornadas: js, parametros } = dia
  exigirBorrador(plan)
  let lectura
  try {
    lectura = await ctx.odoo.leer()
  } catch (err) {
    throw new ErrorPlan(502, `No pude leer Odoo: ${(err as Error).message}`)
  }
  const buscada = desdeFecha ?? fecha
  const delDia = lectura.citaciones.filter((c) => c.date?.slice(0, 10) === buscada).sort((a, b) => a.id - b.id)
  const ultimaFecha =
    lectura.citaciones
      .map((c) => c.date?.slice(0, 10))
      .filter((d): d is string => !!d && d < fecha)
      .sort()
      .pop() ?? null
  const resultado: ResultadoCitaciones = { creadas: 0, omitidas: [], ultimaFecha, encontradas: delDia.length }
  if (!delDia.length) return resultado

  const odooIds = delDia.map((c) => c.transport_id).filter((x): x is number => x != null)
  const vs = odooIds.length
    ? await db
        .select({ v: vehiculos, t: transportistas })
        .from(vehiculos)
        .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
        .where(inArray(vehiculos.odooId, odooIds))
    : []
  const usados = js.map((j) => j.color)
  const enPlan = new Set(js.map((j) => j.vehiculoId))
  const yaCitadas = new Set(js.map((j) => j.odooCitacionId).filter((x) => x != null))
  const nuevas: (typeof jornadas.$inferInsert)[] = []
  for (const c of delDia as CitacionOdoo[]) {
    const fila = vs.find((x) => x.v.odooId === c.transport_id)
    if (!fila) {
      resultado.omitidas.push({ citacion: c.name, motivo: 'El vehículo no está en el TMS (leé Odoo de nuevo)' })
      continue
    }
    const v = fila.v
    if (v.esRetiro || !v.activo) {
      resultado.omitidas.push({ citacion: c.name, motivo: `${v.nombre} es un retiro o está inactivo` })
      continue
    }
    if (enPlan.has(v.id) || (!desdeFecha && yaCitadas.has(c.id))) {
      resultado.omitidas.push({ citacion: c.name, motivo: `${v.nombre} ya está en el plan` })
      continue
    }
    const color = colorLibre(usados, v.color)
    usados.push(color)
    enPlan.add(v.id)
    const inicio = deHoraOdoo(c.hour_citation)
    nuevas.push({
      ...valoresJornada(parametros, v, color, c.amount_service && c.amount_service > 0 ? { costoServicio: c.amount_service } : {}),
      planId: plan.id,
      odooCitacionId: desdeFecha ? null : c.id,
      ...(inicio != null && inicio > 0 ? { inicioMin: inicio } : {}),
      notas: desdeFecha ? `Como la citación ${c.name} del ${desdeFecha}` : (c.observations ?? null),
    })
  }
  if (!nuevas.length) return resultado
  const version = await db.transaction(async (tx) => {
    const nueva = await subirVersion(tx, plan.id)
    await adoptarHistorico(tx, dia)
    await tx.insert(jornadas).values(nuevas)
    await anotar(tx, autor, 'jornada.citaciones', plan.id, { fecha: buscada, creadas: nuevas.length })
    return nueva
  })
  resultado.creadas = nuevas.length
  publicarPlan(ctx, plan, version, autor)
  return resultado
}
