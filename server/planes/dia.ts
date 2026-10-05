/**
 * El plan de un día tal como lo ve la pantalla: plan, depósito, parámetros, jornadas (con su
 * vehículo y transportista), paradas, destinos con sus remitos y los vehículos que se pueden sumar.
 * Si el plan de esa fecha no existe, se crea en borrador.
 */
import { and, asc, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm'
import type { JornadaOpt, JornadaPlan } from '../../shared/optimizador/tipos'
import type { DestinoPlan, JornadaDia, ParadaDia, PedidoPlan, PlanDia } from '../../shared/planes/tipos'
import type { Executor } from '../db/client'
import { depositos, destinos, jornadas, paradas, pedidos, planes, transportistas, usuarios, vehiculos } from '../db/schema'
import { atencionEstimada, leerParametros, type Parametros } from '../parametros'

export class ErrorPlan extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 502,
    message: string,
    readonly detalle?: unknown,
  ) {
    super(message)
  }
}

export const RX_FECHA = /^\d{4}-\d{2}-\d{2}$/

export type FilaJornada = typeof jornadas.$inferSelect
export type FilaPlan = typeof planes.$inferSelect

/** La jornada como la entiende el optimizador. */
export function jornadaOpt(j: FilaJornada, citada: boolean): JornadaOpt {
  return {
    id: String(j.id),
    inicio: j.inicioMin,
    cargaMin: j.cargaMin,
    cargaMinPorBulto: j.cargaMinPorBulto,
    pagasMin: j.pagasMin,
    extraMaxMin: j.extraMaxMin,
    capacidadBultos: j.capacidadBultos ?? undefined,
    capacidadKg: j.capacidadKg ?? undefined,
    vueltasMax: j.vueltasMax,
    finModo: j.finModo,
    costoServicio: j.costoServicio,
    costoHoraExtra: j.costoHoraExtra,
    redondeoExtra: j.redondeo,
    costoRegresoOperario: j.costoRegresoOperario,
    costoKm: j.costoKm,
    citada,
    habilidades: j.habilidades,
  }
}

/**
 * Una jornada ya citada (vino de una citación de Odoo o el plan se confirmó) se paga aunque no lleve
 * nada; una que el analista recién sumó, no cuesta hasta que tenga paradas.
 */
export function estaCitada(j: Pick<FilaJornada, 'odooCitacionId' | 'estado'>): boolean {
  return j.odooCitacionId != null || j.estado !== 'borrador'
}

/** Días corridos entre dos fechas ISO (yyyy-mm-dd). */
function dias(desde: string, hasta: string): number {
  return Math.round((Date.parse(hasta.slice(0, 10)) - Date.parse(desde.slice(0, 10))) / 86_400_000)
}

/** Prioridad de un destino: la de sus remitos, subida por lo que hace que espera. */
export function prioridadDestino(prioridadRemitos: number, cargaMasVieja: string | null, fecha: string): 1 | 2 | 3 {
  let p = Math.max(1, Math.min(3, Math.round(prioridadRemitos)))
  if (cargaMasVieja) {
    const d = dias(cargaMasVieja, fecha)
    if (d >= 5) p = Math.max(p, 3)
    else if (d >= 2) p = Math.max(p, 2)
  }
  return p as 1 | 2 | 3
}

export async function obtenerPlan(db: Executor, fecha: string, usuarioId: number | null): Promise<FilaPlan> {
  const [ya] = await db.select().from(planes).where(eq(planes.fecha, fecha))
  if (ya) return ya
  const [principal] = await db.select({ id: depositos.id }).from(depositos).orderBy(asc(depositos.id)).where(eq(depositos.principal, true))
  const [cualquiera] = principal ? [principal] : await db.select({ id: depositos.id }).from(depositos).orderBy(asc(depositos.id)).limit(1)
  await db
    .insert(planes)
    .values({ fecha, depositoId: cualquiera?.id ?? null, creadoPor: usuarioId })
    .onConflictDoNothing({ target: planes.fecha })
  const [nuevo] = await db.select().from(planes).where(eq(planes.fecha, fecha))
  return nuevo
}

export type DiaInterno = {
  dto: PlanDia
  plan: FilaPlan
  jornadas: FilaJornada[]
  parametros: Parametros
}

export async function cargarDia(db: Executor, fecha: string, usuarioId: number | null = null): Promise<DiaInterno> {
  if (!RX_FECHA.test(fecha) || Number.isNaN(Date.parse(fecha))) throw new ErrorPlan(400, 'La fecha no es válida (aaaa-mm-dd).')
  const plan = await obtenerPlan(db, fecha, usuarioId)
  const parametros = await leerParametros(db)

  const [dep] = plan.depositoId
    ? await db.select().from(depositos).where(eq(depositos.id, plan.depositoId))
    : await db.select().from(depositos).orderBy(asc(depositos.id)).limit(1)
  if (!dep) throw new ErrorPlan(422, 'No hay depósito cargado: configuralo primero.')

  const filasJ = await db
    .select({ j: jornadas, v: vehiculos, t: transportistas })
    .from(jornadas)
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(eq(jornadas.planId, plan.id))
    .orderBy(asc(jornadas.id))
  const jornadaIds = filasJ.map((f) => f.j.id)

  const filasP = jornadaIds.length
    ? await db.select().from(paradas).where(inArray(paradas.jornadaId, jornadaIds)).orderBy(asc(paradas.jornadaId), asc(paradas.vuelta), asc(paradas.orden))
    : []
  const paradaIds = filasP.map((p) => p.id)
  const paradaDeDestino = new Map(filasP.map((p) => [p.destinoId, p.id]))
  const editable = plan.estado === 'borrador'

  const filasPed = await db
    .select()
    .from(pedidos)
    .where(
      or(
        paradaIds.length ? inArray(pedidos.paradaId, paradaIds) : undefined,
        and(isNull(pedidos.paradaId), eq(pedidos.estado, 'pendiente'), isNotNull(pedidos.destinoId)),
      ),
    )
    .orderBy(asc(pedidos.fechaCarga), asc(pedidos.id))
  // Con el plan confirmado, un remito nuevo de un destino asignado no se suma solo: queda pendiente
  // (y fuera de este plan) hasta que vuelva a borrador.
  const pedidosPlan = filasPed.filter((p) => p.paradaId != null || editable || !paradaDeDestino.has(p.destinoId!))

  const destinoIds = [...new Set([...pedidosPlan.map((p) => p.destinoId!), ...filasP.map((p) => p.destinoId)])]
  const filasD = destinoIds.length ? await db.select().from(destinos).where(inArray(destinos.id, destinoIds)) : []

  const porDestino = new Map<number, typeof pedidosPlan>()
  for (const p of pedidosPlan) {
    const l = porDestino.get(p.destinoId!) ?? []
    l.push(p)
    porDestino.set(p.destinoId!, l)
  }

  const destinosDto: DestinoPlan[] = filasD
    .map((d) => {
      const ps = porDestino.get(d.id) ?? []
      const bultos = Math.round(ps.reduce((s, p) => s + p.bultos, 0) * 100) / 100
      const fechas = ps.map((p) => p.fechaCarga?.toISOString() ?? null).filter((f): f is string => !!f).sort()
      const cargaMasVieja = fechas[0] ?? null
      return {
        id: d.id,
        nombre: d.nombre,
        direccion: d.direccion,
        localidad: d.localidad,
        lat: d.lat,
        lng: d.lng,
        esExpreso: d.esExpreso,
        geoRevisar: d.geoRevisar,
        geoPrecision: d.geoPrecision,
        ventanas: d.ventanas,
        requiere: d.requiere,
        telefono: d.telefono,
        notas: d.notas,
        atencionMin: d.atencionMin ?? d.atencionAprendidaMin ?? atencionEstimada(parametros, bultos, d.esExpreso),
        bultos,
        kg: ps.reduce((s, p) => s + (p.kg ?? 0), 0),
        remitos: ps.length,
        importe: ps.reduce((s, p) => s + (p.importe ?? 0), 0),
        cargaMasVieja,
        cargaMasNueva: fechas[fechas.length - 1] ?? null,
        prioridad: prioridadDestino(Math.max(1, ...ps.map((p) => p.prioridad)), cargaMasVieja, fecha),
      }
    })
    .sort((a, b) => b.bultos - a.bultos || a.nombre.localeCompare(b.nombre))

  const paradasDto: ParadaDia[] = filasP.map((p) => ({
    id: p.id,
    jornadaId: p.jornadaId,
    destinoId: p.destinoId,
    vuelta: p.vuelta,
    orden: p.orden,
    fija: p.fija,
    ordenFijo: p.ordenFijo,
    etaLlegada: p.etaLlegada,
    etaSalida: p.etaSalida,
    estado: p.estado,
  }))

  const pedidosDto: PedidoPlan[] = pedidosPlan.map((p) => ({
    id: p.id,
    nombre: p.nombre,
    destinoId: p.destinoId!,
    bultos: p.bultos,
    kg: p.kg,
    clienteNombre: p.clienteNombre,
    expreso: p.expreso,
    fechaCarga: p.fechaCarga?.toISOString() ?? null,
    venta: p.venta,
    codigoWms: p.codigoWms,
    estadoWms: p.estadoWms,
    estadoOdoo: p.estadoOdoo,
    importe: p.importe,
    observaciones: p.observaciones,
    paradaId: p.paradaId,
  }))

  const jornadasDto: JornadaDia[] = filasJ.map(({ j, v, t }) => ({
    id: j.id,
    color: j.color,
    estado: j.estado,
    codigo: j.codigo,
    odooCitacionId: j.odooCitacionId,
    origen: j.origen,
    vehiculo: { id: v.id, nombre: v.nombre, patente: v.patente, tipo: v.tipo },
    transportista: t ? { id: t.id, nombre: t.nombre } : null,
    choferNombre: j.choferNombre,
    choferTelefono: j.choferTelefono,
    notas: j.notas,
    inicioMin: j.inicioMin,
    cargaMin: j.cargaMin,
    cargaMinPorBulto: j.cargaMinPorBulto,
    pagasMin: j.pagasMin,
    extraMaxMin: j.extraMaxMin,
    vueltasMax: j.vueltasMax,
    finModo: j.finModo,
    capacidadBultos: j.capacidadBultos,
    capacidadKg: j.capacidadKg,
    costoServicio: j.costoServicio,
    costoHoraExtra: j.costoHoraExtra,
    redondeo: j.redondeo,
    costoRegresoOperario: j.costoRegresoOperario,
    costoKm: j.costoKm,
    opt: jornadaOpt(j, estaCitada(j)),
    plan: (j.plan as JornadaPlan | null) ?? null,
  }))

  const enPlan = new Set(filasJ.map((f) => f.v.id))
  const filasV = await db
    .select({ v: vehiculos, t: transportistas })
    .from(vehiculos)
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(and(eq(vehiculos.activo, true), eq(vehiculos.esRetiro, false)))
    .orderBy(asc(transportistas.nombre), asc(vehiculos.nombre))

  let confirmadoPor: string | null = null
  if (plan.confirmadoPor) {
    const [u] = await db.select({ nombre: usuarios.nombre }).from(usuarios).where(eq(usuarios.id, plan.confirmadoPor))
    confirmadoPor = u?.nombre ?? null
  }

  const dto: PlanDia = {
    plan: {
      id: plan.id,
      fecha: plan.fecha,
      estado: plan.estado,
      version: plan.version,
      confirmado: plan.confirmado?.toISOString() ?? null,
      confirmadoPor,
    },
    deposito: { id: dep.id, nombre: dep.nombre, direccion: dep.direccion, lat: dep.lat, lng: dep.lng },
    parametros: {
      inicioMin: parametros.inicioMin,
      pagasMin: parametros.pagasMin,
      extraMaxMin: parametros.extraMaxMin,
      capacidadBultos: parametros.capacidadBultos,
      costoServicio: parametros.costoServicio,
      pctHoraExtra: parametros.pctHoraExtra,
      vueltasMax: parametros.vueltasMax,
      trafico: parametros.trafico,
      optimizarMs: parametros.optimizarMs,
    },
    jornadas: jornadasDto,
    paradas: paradasDto,
    destinos: destinosDto,
    pedidos: pedidosDto,
    vehiculos: filasV.map(({ v, t }) => ({
      id: v.id,
      nombre: v.nombre,
      patente: v.patente,
      tipo: v.tipo,
      capacidadBultos: v.capacidadBultos,
      transportista: t?.nombre ?? null,
      enPlan: enPlan.has(v.id),
    })),
    arranco: filasJ.some((f) => f.j.estado === 'en_curso' || f.j.estado === 'terminada'),
  }
  return { dto, plan, jornadas: filasJ.map((f) => f.j), parametros }
}

/** La asignación guardada (de las paradas), en el formato de la API. */
export function asignacionGuardada(dto: PlanDia) {
  return dto.jornadas.map((j) => {
    const vueltas: { destinoId: number; fija: boolean; ordenFijo: boolean }[][] = []
    for (const p of dto.paradas.filter((x) => x.jornadaId === j.id)) {
      while (vueltas.length < p.vuelta) vueltas.push([])
      vueltas[p.vuelta - 1].push({ destinoId: p.destinoId, fija: p.fija, ordenFijo: p.ordenFijo })
    }
    return { jornadaId: j.id, vueltas: vueltas.filter((v) => v.length) }
  })
}
