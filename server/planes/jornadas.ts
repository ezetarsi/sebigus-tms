/**
 * Jornadas del plan: sumar un camión (con los valores por defecto de Configuración y los del
 * vehículo), editarla, quitarla (sus remitos vuelven a pendientes) y traer las citaciones de Odoo.
 */
import { and, eq, inArray, ne } from 'drizzle-orm'
import { z } from 'zod'
import { habilidadesVehiculo } from '../../shared/requisitos'
import { deHoraOdoo } from '../../shared/tiempo'
import { revocarDispositivos } from '../auth'
import type { Contexto } from '../contexto'
import type { Executor } from '../db/client'
import { jornadas, paradas, transportistas, vehiculos } from '../db/schema'
import { cancelarSacadosEnOdoo, escribeEnOdoo } from '../odoo/escribir'
import { COLORES_JORNADA } from '../odoo/sincronizar'
import type { CitacionOdoo } from '../odoo/tipos'
import type { Parametros } from '../parametros'
import { anotar, exigirBorrador, publicarPlan, soltarParadas, subirVersion, tomarBorrador, type Autor } from './comun'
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
    habilidades: habilidadesVehiculo(v),
    ...extra,
  }
}

async function vehiculoDeReparto(db: Executor, id: number): Promise<Vehiculo> {
  const [v] = await db.select().from(vehiculos).where(eq(vehiculos.id, id))
  if (!v || !v.activo) throw new ErrorPlan(404, 'Ese vehículo no existe o no está activo.')
  if (v.esRetiro) throw new ErrorPlan(422, `${v.nombre} es un retiro: no se rutea.`)
  return v
}

/** Todas las jornadas del TMS de un plan, también las canceladas (leídas adentro de la transacción). */
function jornadasDelPlan(db: Executor, planId: number) {
  return db
    .select({ id: jornadas.id, vehiculoId: jornadas.vehiculoId, color: jornadas.color, estado: jornadas.estado, odooCitacionId: jornadas.odooCitacionId, origen: jornadas.origen })
    .from(jornadas)
    .where(eq(jornadas.planId, planId))
}

export async function agregarJornada(ctx: Contexto, fecha: string, vehiculoId: number, autor: Autor): Promise<void> {
  const db = ctx.database.db
  const dia = await cargarDia(db, fecha, autor.usuario.id)
  const { plan, jornadas: js, parametros } = dia
  exigirBorrador(plan)
  const v = await vehiculoDeReparto(db, vehiculoId)
  if (js.some((j) => j.vehiculoId === v.id)) throw new ErrorPlan(409, `${v.nombre} ya está en el plan de este día.`)
  const version = await db.transaction(async (tx) => {
    // Lo que se leyó antes puede haber cambiado (otro analista, un doble clic): se mira de nuevo con el plan tomado.
    await tomarBorrador(tx, plan.id, dia.historico)
    const delPlan = (await jornadasDelPlan(tx, plan.id)).filter((j) => j.origen === 'tms')
    const vivas = delPlan.filter((j) => j.estado !== 'cancelada')
    if (vivas.some((j) => j.vehiculoId === v.id)) throw new ErrorPlan(409, `${v.nombre} ya está en el plan de este día.`)
    const nueva = await subirVersion(tx, plan.id)
    await adoptarHistorico(tx, dia)
    const color = colorLibre(vivas.map((x) => x.color), v.color)
    // Si ese camión se había sacado del plan, vuelve la misma jornada, con su citación y con lo que tenía: la hora y el
    // importe que tomó de la citación (o que cargó el analista). Así no queda una citación cancelada y otra nueva para
    // el mismo camión, y al confirmar no se le pisa la hora en Odoo con la de Configuración.
    const cancelada = delPlan.find((j) => j.vehiculoId === v.id && j.estado === 'cancelada')
    let id: number
    if (cancelada) {
      await tx.update(jornadas).set({ estado: 'borrador', color, plan: null, geometria: null }).where(eq(jornadas.id, cancelada.id))
      id = cancelada.id
    } else {
      const [j] = await tx
        .insert(jornadas)
        .values({ ...valoresJornada(parametros, v, color), planId: plan.id })
        .returning({ id: jornadas.id })
      id = j.id
    }
    await anotar(tx, autor, 'jornada.agregada', id, { vehiculoId: v.id, plan: plan.id, ...(cancelada ? { volvio: true } : {}) }, id)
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
  const { plan, jornadas: js, parametros, historico } = await cargarDia(db, fecha, autor.usuario.id)
  const j = js.find((x) => x.id === id)
  if (!j) throw new ErrorPlan(404, 'Ese camión no está en el plan de este día.')
  const cambiaLaRuta = Object.keys(cambios).some((k) => !SIEMPRE_EDITABLE.has(k))
  if (cambiaLaRuta) exigirBorrador(plan)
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
    if (cambiaLaRuta) await tomarBorrador(tx, plan.id, historico)
    const nueva = await subirVersion(tx, plan.id)
    const [editada] = await tx.update(jornadas).set(set).where(and(eq(jornadas.id, id), ne(jornadas.estado, 'cancelada'))).returning({ id: jornadas.id })
    if (!editada) throw new ErrorPlan(404, 'Ese camión no está en el plan de este día.')
    await anotar(tx, autor, 'jornada.editada', id, cambios, id)
    return nueva
  })
  publicarPlan(ctx, plan, version, autor)
}

/**
 * Saca un camión del plan: sus paradas se borran y sus remitos vuelven a pendientes. Si la jornada ya tiene citación
 * en Odoo (se confirmó antes, vino de "Traer citaciones", o una escritura falló con la citación ya creada) no se
 * borra: queda **cancelada**, el plan la ignora, y al confirmar escribirPlanEnOdoo cancela la citación allá y suelta
 * sus remitos. Borrarla dejaría la citación viva en Odoo (el camión citado y pago) y sus remitos colgados de una hoja
 * de ruta que ya nadie mira. Si con esto el plan se queda sin camiones (así no se puede confirmar), la citación se
 * cancela en Odoo en el momento.
 */
export async function quitarJornada(ctx: Contexto, fecha: string, id: number, autor: Autor): Promise<void> {
  const db = ctx.database.db
  const { plan, jornadas: js, historico } = await cargarDia(db, fecha, autor.usuario.id)
  exigirBorrador(plan)
  const j = js.find((x) => x.id === id)
  if (!j) throw new ErrorPlan(404, 'Ese camión no está en el plan de este día.')
  const { version, cancelarYa } = await db.transaction(async (tx) => {
    await tomarBorrador(tx, plan.id, historico)
    // La citación se mira adentro: una escritura en Odoo pudo guardarla después de que se leyó el plan.
    const [actual] = await tx.select({ estado: jornadas.estado, odooCitacionId: jornadas.odooCitacionId }).from(jornadas).where(eq(jornadas.id, id))
    if (!actual || actual.estado === 'cancelada') throw new ErrorPlan(404, 'Ese camión no está en el plan de este día.')
    const nueva = await subirVersion(tx, plan.id)
    const ps = await tx.select({ id: paradas.id }).from(paradas).where(eq(paradas.jornadaId, id))
    await soltarParadas(
      tx,
      ps.map((p) => p.id),
    )
    const cancela = actual.odooCitacionId != null
    if (cancela) {
      await tx.update(jornadas).set({ estado: 'cancelada', plan: null, geometria: null }).where(eq(jornadas.id, id))
      await revocarDispositivos(tx, [id])
    }
    else await tx.delete(jornadas).where(eq(jornadas.id, id))
    await anotar(tx, autor, 'jornada.quitada', id, { vehiculoId: j.vehiculoId, plan: plan.id, ...(cancela ? { cancelada: true, citacion: actual.odooCitacionId } : {}) })
    const quedan = (await jornadasDelPlan(tx, plan.id)).filter((x) => x.origen === 'tms' && x.estado !== 'cancelada').length
    return { version: nueva, cancelarYa: cancela && quedan === 0 }
  })
  publicarPlan(ctx, plan, version, autor)
  if (cancelarYa && escribeEnOdoo(ctx)) {
    // Un plan sin camiones no se puede confirmar: la citación no esperaría a ninguna confirmación.
    const r = await cancelarSacadosEnOdoo(ctx, plan.id).catch((err: Error) => ({ escrito: false, motivo: err.message }))
    if (!r.escrito) ctx.log.error(`Odoo: no pude cancelar las citaciones de los camiones que se sacaron del plan del ${fecha} (se reintenta al confirmar)`, r.motivo)
  }
}

export type ResultadoCitaciones = {
  creadas: number
  omitidas: { citacion: string; motivo: string }[]
  /** Si no hubo citaciones de reparto ese día: la última fecha que tiene (para ofrecer copiarlas). */
  ultimaFecha: string | null
  /** Citaciones de reparto (Pedidos Generales, no canceladas) de esa fecha. */
  encontradas: number
}

/** Área de reparto de pedidos generales: la única que rutea el TMS (Grandes Cadenas y Millán son viajes dedicados). */
const AREA_REPARTO = 'pg'

/** Por qué una citación de Odoo no entra al plan como jornada (null = entra). */
export function motivoCitacionAjena(c: Pick<CitacionOdoo, 'state' | 'area'>, copia: boolean): string | null {
  if (c.state === 'canceled') return 'Está cancelada en Odoo'
  if ((c.area ?? AREA_REPARTO) !== AREA_REPARTO) return `Es del área ${c.area === 'gc' ? 'Grandes Cadenas' : c.area === 'millan' ? 'Millán' : c.area}: no es reparto de pedidos generales`
  // Copiar los camiones de otro día sí puede partir de citaciones ya despachadas (es lo normal).
  if (!copia && c.state === 'completed') return 'Ya está despachada en Odoo: es historia del día (está en Costos)'
  return null
}

/** "vie 2/10", como muestra las fechas la pantalla (fechaCorta): para la nota de un camión copiado de otro día. */
function fechaCortaNota(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dia = new Intl.DateTimeFormat('es-AR', { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d, 12))).replace('.', '')
  return `${dia} ${d}/${m}`
}

/**
 * Las citaciones de Odoo de una fecha como jornadas: sólo las de reparto (área PG) que siguen vivas (borrador o
 * pendiente); las canceladas, las despachadas y las de Grandes Cadenas / Millán se informan como omitidas. Con
 * `desdeFecha` copia los camiones citados ese otro día (sin vincular la citación: es otra fecha).
 */
export async function traerCitaciones(ctx: Contexto, fecha: string, autor: Autor, desdeFecha?: string): Promise<ResultadoCitaciones> {
  const db = ctx.database.db
  const dia = await cargarDia(db, fecha, autor.usuario.id)
  const { plan, parametros } = dia
  exigirBorrador(plan)
  let lectura
  try {
    lectura = await ctx.odoo.leer()
  } catch (err) {
    throw new ErrorPlan(502, `No pude leer Odoo: ${(err as Error).message}`)
  }
  const copia = desdeFecha != null
  const buscada = desdeFecha ?? fecha
  const delDia = lectura.citaciones.filter((c) => c.date?.slice(0, 10) === buscada).sort((a, b) => a.id - b.id)
  const deReparto = (c: CitacionOdoo) => c.state !== 'canceled' && (c.area ?? AREA_REPARTO) === AREA_REPARTO
  const ultimaFecha =
    lectura.citaciones
      .filter(deReparto)
      .map((c) => c.date?.slice(0, 10))
      .filter((d): d is string => !!d && d < fecha)
      .sort()
      .pop() ?? null
  const resultado: ResultadoCitaciones = { creadas: 0, omitidas: [], ultimaFecha, encontradas: delDia.filter(deReparto).length }
  if (!delDia.length) return resultado

  const odooIds = delDia.map((c) => c.transport_id).filter((x): x is number => x != null)
  const vs = odooIds.length
    ? await db
        .select({ v: vehiculos, t: transportistas })
        .from(vehiculos)
        .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
        .where(inArray(vehiculos.odooId, odooIds))
    : []

  // Lo que ya hay en el plan se mira adentro de la transacción, con el plan tomado: la lectura de Odoo tarda y en
  // el medio otro analista (o un segundo clic) pudo sumar camiones o confirmar.
  const version = await db.transaction(async (tx) => {
    await tomarBorrador(tx, plan.id, dia.historico)
    const delPlan = await jornadasDelPlan(tx, plan.id)
    const tms = delPlan.filter((j) => j.origen === 'tms')
    const usados = tms.filter((j) => j.estado !== 'cancelada').map((j) => j.color)
    const enPlan = new Set(tms.map((j) => j.vehiculoId))
    // Cualquier jornada con esa citación: del TMS (viva o sacada del plan) o la historia que importó Costos.
    const conCitacion = new Map(delPlan.filter((j) => j.odooCitacionId != null).map((j) => [j.odooCitacionId!, j]))
    const sacado = (vehiculoId: number) => tms.some((j) => j.vehiculoId === vehiculoId && j.estado === 'cancelada')
    // Con la escritura apagada el TMS no toca Odoo: la citación de un camión sacado la cancela una persona allá.
    const queLePasa = escribeEnOdoo(ctx)
      ? 'su citación se cancela en Odoo al confirmar'
      : 'la escritura en Odoo está apagada, así que su citación sigue viva allá: cancelala en Odoo si no va'
    const nuevas: (typeof jornadas.$inferInsert)[] = []
    for (const c of delDia) {
      const ajena = motivoCitacionAjena(c, copia)
      if (ajena) {
        resultado.omitidas.push({ citacion: c.name, motivo: ajena })
        continue
      }
      const ya = copia ? undefined : conCitacion.get(c.id)
      if (ya) {
        resultado.omitidas.push({
          citacion: c.name,
          motivo:
            ya.origen === 'odoo'
              ? 'Ya está en la historia del día (Costos)'
              : ya.estado === 'cancelada'
                ? `Sacaste ese camión del plan: ${queLePasa} (sumalo de nuevo si va)`
                : 'Ya está en el plan',
        })
        continue
      }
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
      if (enPlan.has(v.id)) {
        resultado.omitidas.push({ citacion: c.name, motivo: sacado(v.id) ? `Sacaste ${v.nombre} del plan: sumalo de nuevo si va` : `${v.nombre} ya está en el plan` })
        continue
      }
      const color = colorLibre(usados, v.color)
      usados.push(color)
      enPlan.add(v.id)
      const inicio = deHoraOdoo(c.hour_citation)
      nuevas.push({
        ...valoresJornada(parametros, v, color, c.amount_service && c.amount_service > 0 ? { costoServicio: c.amount_service } : {}),
        planId: plan.id,
        odooCitacionId: copia ? null : c.id,
        ...(inicio != null && inicio > 0 ? { inicioMin: inicio } : {}),
        notas: copia ? `Como la citación ${c.name} del ${fechaCortaNota(buscada)}` : (c.observations ?? null),
      })
    }
    if (!nuevas.length) return null
    const nueva = await subirVersion(tx, plan.id)
    await adoptarHistorico(tx, dia)
    await tx.insert(jornadas).values(nuevas)
    await anotar(tx, autor, 'jornada.citaciones', plan.id, { fecha: buscada, creadas: nuevas.length })
    resultado.creadas = nuevas.length
    return nueva
  })
  if (version != null) publicarPlan(ctx, plan, version, autor)
  return resultado
}
