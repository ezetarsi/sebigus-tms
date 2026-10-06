/**
 * El plan de un día tal como lo ve la pantalla: plan, depósito, parámetros, jornadas (con su
 * vehículo y transportista), paradas, destinos con sus remitos y los vehículos que se pueden sumar.
 * Los retiros y los destinos fuera de la zona de reparto no entran al mapa: van en `fueraDelMapa`.
 * Si el plan de esa fecha no existe, se crea en borrador.
 */
import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, or } from 'drizzle-orm'
import type { JornadaOpt, JornadaPlan } from '../../shared/optimizador/tipos'
import { asignacionDeParadas } from '../../shared/planes/armar'
import type { DestinoFueraDelMapa, DestinoPlan, JornadaDia, ParadaDia, PedidoPlan, PlanDia } from '../../shared/planes/tipos'
import { motivoFueraDelMapa, TIPOS_ENTREGA, type FueraDelMapa } from '../../shared/alcance'
import type { Executor } from '../db/client'
import { depositos, destinos, jornadas, paradas, pedidos, planes, transportistas, usuarios, vehiculos } from '../db/schema'
import { atencionEstimada, leerParametros, type Parametros } from '../parametros'
import { habilidadesVehiculo } from '../../shared/requisitos'
import { rastreadoresDeJornadas } from '../rastreo/asignaciones'
import { fechaBA, instanteBA } from '../../shared/tiempo'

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

/** El día de Buenos Aires de una fecha (yyyy-mm-dd) o de un instante ISO (un remito cargado a las 22:30 es de ese día, no del siguiente en UTC). */
function diaBA(f: string): string {
  return f.length > 10 ? fechaBA(new Date(f)) : f
}

/** Días corridos entre dos fechas (o instantes ISO), contados en días de Buenos Aires como la pantalla. */
function dias(desde: string, hasta: string): number {
  return Math.round((Date.parse(diaBA(hasta)) - Date.parse(diaBA(desde))) / 86_400_000)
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

/** Paradas de planes de días anteriores (para volver a ofrecer lo que no se entregó). */
export function paradasAnteriores(db: Executor, fecha: string) {
  return db
    .select({ id: paradas.id })
    .from(paradas)
    .innerJoin(jornadas, eq(jornadas.id, paradas.jornadaId))
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .where(lt(planes.fecha, fecha))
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
  /** El plan, con el estado efectivo para el TMS (un día que sólo tenía historia de Odoo es borrador). */
  plan: FilaPlan
  /** Jornadas del TMS (las de Odoo son sólo referencia y no se tocan; las canceladas no cuentan). */
  jornadas: FilaJornada[]
  parametros: Parametros
  /** El plan lo creó la importación de la historia de Odoo y todavía no tiene jornadas del TMS. */
  historico: boolean
}

/**
 * Si el TMS escribe en un día que sólo tenía historia de Odoo, el plan pasa a ser un borrador propio
 * (las jornadas de Odoo quedan como estaban).
 */
export async function adoptarHistorico(db: Executor, dia: Pick<DiaInterno, 'historico' | 'plan'>): Promise<void> {
  if (dia.historico) await db.update(planes).set({ estado: 'borrador' }).where(and(eq(planes.id, dia.plan.id), eq(planes.estado, 'cerrado')))
}

export async function cargarDia(db: Executor, fecha: string, usuarioId: number | null = null): Promise<DiaInterno> {
  if (!RX_FECHA.test(fecha) || Number.isNaN(Date.parse(fecha))) throw new ErrorPlan(400, 'La fecha no es válida (aaaa-mm-dd).')
  const filaPlan = await obtenerPlan(db, fecha, usuarioId)
  const parametros = await leerParametros(db)

  const [dep] = filaPlan.depositoId
    ? await db.select().from(depositos).where(eq(depositos.id, filaPlan.depositoId))
    : await db.select().from(depositos).orderBy(asc(depositos.id)).limit(1)
  if (!dep) throw new ErrorPlan(422, 'No hay depósito cargado: configuralo primero.')

  const leidasJ = await db
    .select({ j: jornadas, v: vehiculos, t: transportistas })
    .from(jornadas)
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(and(eq(jornadas.planId, filaPlan.id), eq(jornadas.origen, 'tms'), ne(jornadas.estado, 'cancelada')))
    .orderBy(asc(jornadas.id))
  // Las habilidades se releen del vehículo (las de Flota más las que se deducen de su tipo: un semi es
  // semi): si se corrigen en Flota, el sugerido, la validación y la confirmación de este plan se enteran
  // sin sacar el camión. Lo que se copió al sumarlo (y al confirmar) queda como foto.
  const filasJ = leidasJ.map((f) => ({ ...f, j: { ...f.j, habilidades: habilidadesVehiculo(f.v) } }))
  const jornadaIds = filasJ.map((f) => f.j.id)

  // La historia de Odoo de ese día (la importa Costos): sólo referencia.
  const filasRef = await db
    .select({ j: jornadas, v: vehiculos, t: transportistas })
    .from(jornadas)
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(and(eq(jornadas.planId, filaPlan.id), eq(jornadas.origen, 'odoo'), eq(jornadas.estado, 'terminada')))
    .orderBy(asc(jornadas.inicioMin), asc(jornadas.id))
  // Un plan cerrado sin jornadas del TMS es el que creó la importación: para el TMS es un borrador.
  const historico = filaPlan.estado === 'cerrado' && filasJ.length === 0
  const plan: FilaPlan = historico ? { ...filaPlan, estado: 'borrador' } : filaPlan

  const filasP = jornadaIds.length
    ? await db.select().from(paradas).where(inArray(paradas.jornadaId, jornadaIds)).orderBy(asc(paradas.jornadaId), asc(paradas.vuelta), asc(paradas.orden))
    : []
  const paradaIds = filasP.map((p) => p.id)
  const propias = new Set(paradaIds)
  const paradaDeDestino = new Map(filasP.map((p) => [p.destinoId, p.id]))
  const editable = plan.estado === 'borrador'

  const filasPed = await db
    .select()
    .from(pedidos)
    .where(
      or(
        // Un remito que Odoo anuló no viaja aunque siga colgado de la parada (la sincronización lo suelta).
        paradaIds.length ? and(inArray(pedidos.paradaId, paradaIds), ne(pedidos.estado, 'anulado')) : undefined,
        and(isNull(pedidos.paradaId), eq(pedidos.estado, 'pendiente'), isNotNull(pedidos.destinoId)),
        // Lo que salió otro día antes y no se entregó vuelve a ofrecerse.
        and(eq(pedidos.estado, 'no_entregado'), isNotNull(pedidos.destinoId), or(isNull(pedidos.paradaId), inArray(pedidos.paradaId, paradasAnteriores(db, fecha)))),
      ),
    )
    .orderBy(asc(pedidos.fechaCarga), asc(pedidos.id))
  // Con el plan confirmado, un remito nuevo de un destino asignado no se suma solo: queda pendiente
  // (y fuera de este plan) hasta que vuelva a borrador.
  const candidatos = filasPed.filter((p) => (p.paradaId != null && propias.has(p.paradaId)) || editable || !paradaDeDestino.has(p.destinoId!))

  const destinoIds = [...new Set([...candidatos.map((p) => p.destinoId!), ...filasP.map((p) => p.destinoId)])]
  const todosD = destinoIds.length ? await db.select().from(destinos).where(inArray(destinos.id, destinoIds)) : []
  const destinoPorId = new Map(todosD.map((d) => [d.id, d]))

  // Alcance (shared/alcance.ts): los retiros y lo que cae fuera de la zona de reparto no entran al mapa; se
  // muestran aparte, con el motivo. Lo que ya está en una parada de este plan queda donde está.
  const pedidosPlan: typeof candidatos = []
  const fuera: { p: (typeof candidatos)[number]; motivo: FueraDelMapa }[] = []
  for (const p of candidatos) {
    const enParada = p.paradaId != null && propias.has(p.paradaId)
    // Un destino que ya está en una parada de este plan sigue sumando sus remitos aunque haya quedado fuera de zona.
    const afuera = (destinoPorId.get(p.destinoId!)?.fueraDeZona ?? false) && !paradaDeDestino.has(p.destinoId!)
    const motivo = enParada ? null : motivoFueraDelMapa(p.tipoEntrega, afuera)
    if (motivo) fuera.push({ p, motivo })
    else pedidosPlan.push(p)
  }

  // De los reintentos: cuándo salieron y por qué no se entregaron.
  const idsViejas = [...new Set(pedidosPlan.filter((p) => p.estado === 'no_entregado' && p.paradaId != null && !propias.has(p.paradaId)).map((p) => p.paradaId!))]
  const viejas = idsViejas.length
    ? await db
        .select({ id: paradas.id, motivo: paradas.motivo, nota: paradas.nota, fecha: planes.fecha })
        .from(paradas)
        .innerJoin(jornadas, eq(jornadas.id, paradas.jornadaId))
        .innerJoin(planes, eq(planes.id, jornadas.planId))
        .where(inArray(paradas.id, idsViejas))
    : []
  const vieja = new Map(viejas.map((v) => [v.id, v]))
  const esReintento = (p: (typeof pedidosPlan)[number]) => p.estado === 'no_entregado' && (p.paradaId == null || !propias.has(p.paradaId))

  const porDestino = new Map<number, typeof pedidosPlan>()
  for (const p of pedidosPlan) {
    const l = porDestino.get(p.destinoId!) ?? []
    l.push(p)
    porDestino.set(p.destinoId!, l)
  }
  const filasD = todosD.filter((d) => porDestino.has(d.id) || paradaDeDestino.has(d.id))

  // Lo que no entra al mapa, por destino y motivo.
  const grupos = new Map<string, { motivo: FueraDelMapa; destino: (typeof todosD)[number]; ps: (typeof candidatos)[number][] }>()
  for (const { p, motivo } of fuera) {
    const d = destinoPorId.get(p.destinoId!)
    if (!d) continue
    const k = `${motivo}:${d.id}`
    const g = grupos.get(k) ?? { motivo, destino: d, ps: [] }
    g.ps.push(p)
    grupos.set(k, g)
  }
  const fueraDelMapa: DestinoFueraDelMapa[] = [...grupos.values()]
    .map(({ motivo, destino: d, ps }) => {
      const fechas = ps.map((p) => p.fechaCarga?.toISOString() ?? null).filter((f): f is string => !!f).sort()
      return {
        motivo,
        destino: { id: d.id, nombre: d.nombre, direccion: d.direccion, localidad: d.localidad, lat: d.lat, lng: d.lng, esExpreso: d.esExpreso, geoRevisar: d.geoRevisar, geoFuente: d.geoFuente },
        remitos: ps.length,
        bultos: Math.round(ps.reduce((s, p) => s + p.bultos, 0) * 100) / 100,
        cargaMasVieja: fechas[0] ?? null,
        cargaMasNueva: fechas[fechas.length - 1] ?? null,
        pedidos: ps.map((p) => ({
          id: p.id,
          nombre: p.nombre,
          clienteNombre: p.clienteNombre,
          bultos: p.bultos,
          tipoEntrega: p.tipoEntrega,
          transportista: p.expreso,
          fechaCarga: p.fechaCarga?.toISOString() ?? null,
        })),
      }
    })
    .sort((a, b) => b.bultos - a.bultos || a.destino.nombre.localeCompare(b.destino.nombre))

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
        prioridad: ps.some(esReintento) ? 3 : prioridadDestino(Math.max(1, ...ps.map((p) => p.prioridad)), cargaMasVieja, fecha),
        noEntregados: ps.filter(esReintento).length,
        fueraDeZona: d.fueraDeZona,
        tipos: TIPOS_ENTREGA.filter((t) => ps.some((p) => p.tipoEntrega === t)),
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
    estado: p.estado,
    tipoEntrega: p.tipoEntrega,
    noEntregado: esReintento(p)
      ? { fecha: vieja.get(p.paradaId ?? -1)?.fecha ?? null, motivo: vieja.get(p.paradaId ?? -1)?.motivo ?? null, nota: vieja.get(p.paradaId ?? -1)?.nota ?? null }
      : null,
  }))

  // El rastreador GPS que lleva cada camión (el vigente).
  const conRastreador = await rastreadoresDeJornadas(db, jornadaIds)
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
    rastreador: (() => {
      const r = conRastreador.get(j.id)
      return r && !r.hasta ? { id: r.id, nombre: r.nombre, desde: r.desde } : null
    })(),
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
      historico,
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
    referencia: filasRef.map(({ j, v, t }) => ({
      id: j.id,
      vehiculo: v.nombre,
      patente: v.patente,
      transportista: t?.nombre ?? null,
      odooCitacionId: j.odooCitacionId,
      inicioMin: j.inicioMin,
      finMin: j.finReal ? Math.round((j.finReal.getTime() - instanteBA(fecha, 0).getTime()) / 60_000) : null,
      costo: j.costoRealServicio != null || j.costoRealExtra != null ? (j.costoRealServicio ?? 0) + (j.costoRealExtra ?? 0) : null,
    })),
    paradas: paradasDto,
    destinos: destinosDto,
    pedidos: pedidosDto,
    fueraDelMapa,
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
  return { dto, plan, jornadas: filasJ.map((f) => f.j), parametros, historico }
}

/** La asignación guardada (de las paradas), en el formato de la API. */
export function asignacionGuardada(dto: PlanDia) {
  return asignacionDeParadas(dto.jornadas, dto.paradas)
}
