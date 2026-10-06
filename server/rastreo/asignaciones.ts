/**
 * Qué rastreador lleva cada camión: asignar (al cargar en el depósito), cambiar, sacar, y la liberación sola al
 * terminar la jornada. Un rastreador está en una sola jornada a la vez y una jornada lleva uno solo a la vez (además lo
 * cuidan los índices únicos de rastreador_asignaciones). El registro de desde/hasta queda: una posición del rastreador
 * va a la jornada cuya asignación la contiene.
 *
 * Asignar sube la versión del plan (como cambiar el chofer): las otras pestañas de Planificar se enteran solas. Y avisa
 * por el bus a En vivo (evento 'jornada': vuelve a leer la jornada y el seguimiento toma el rastreador nuevo).
 */
import { and, asc, desc, eq, gt, inArray, isNull, lte, max as sqlMax, or, sql } from 'drizzle-orm'
import type { Contexto } from '../contexto'
import { ahoraDe } from '../contexto'
import type { Executor } from '../db/client'
import { eventos, jornadas, planes, rastreadorAsignaciones, rastreadores, usuarios, vehiculos } from '../db/schema'
import { ventanaDeLaJornada } from '../../shared/chofer'
import { QUIETO_RASTREADOR_MS } from '../../shared/seguimiento'
import type { AsignacionVista, MotivoFinAsignacion, RastreadorDeJornada } from '../../shared/rastreo'
import { fechaBA } from '../../shared/tiempo'

export class ErrorRastreo extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422,
    message: string,
    readonly detalle?: unknown,
  ) {
    super(message)
  }
}

/**
 * Lo que manda el rastreador hasta este rato después del fin de la jornada todavía es de la jornada (el último tramo),
 * como con el GPS del teléfono.
 */
export const MARGEN_FIN_RASTREADOR_MS = 5 * 60_000

/**
 * La asignación empieza un poco antes de que se toque el botón: lo que el rastreador midió mientras se lo asignaban (y
 * llega después, porque Traccar lo reenvía con unos segundos de demora) ya es de la jornada.
 */
export const ANTES_DE_ASIGNAR_MS = 2 * 60_000

/** Los estados de una jornada que todavía puede llevar un rastreador. */
const VIVAS = ['borrador', 'confirmada', 'en_curso'] as const

/** Quién lo hace: el usuario (para la bitácora y el aviso a Planificar) y la pestaña (para no rebotarle su cambio). */
export type QuienAsigna = { usuarioId: number | null; nombre?: string | null; pestana?: string }

type Afectada = { jornadaId: number; estado: string; fecha: string; planId: number }

/** ¿Esa jornada todavía es de "hoy" para su rastreador? (su día no cerró: hasta las 4 de la mañana siguiente). */
export function jornadaAbierta(j: { estado: string; fecha: string; inicioMin: number }, ahora: Date): boolean {
  return (VIVAS as readonly string[]).includes(j.estado) && ahora <= ventanaDeLaJornada(j.fecha, j.inicioMin).hasta
}

/**
 * Pone el rastreador en la jornada (desde ahora, o desde `desde` para el simulador de la demo). Si el rastreador está en
 * otra jornada viva, 409 con `ocupadoEn` salvo `mover` (lo pasa: la otra queda sin rastreador); si la jornada tenía
 * otro, lo cambia. Sólo el día de la jornada (al cargar en el depósito).
 */
export async function asignarRastreador(
  ctx: Contexto,
  o: { jornadaId: number; rastreadorId: number; mover?: boolean; quien: QuienAsigna; desde?: Date },
): Promise<{ cambio: boolean; asignacion: AsignacionVista | null }> {
  const db = ctx.database.db
  const ahora = o.desde ?? ahoraDe(ctx)
  const afectadas: Afectada[] = []
  const r = await db.transaction(async (tx) => {
    const [f] = await tx
      .select({ j: jornadas, fecha: planes.fecha, vehiculo: vehiculos.nombre })
      .from(jornadas)
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
      .where(eq(jornadas.id, o.jornadaId))
      .for('update', { of: jornadas })
    if (!f || f.j.origen !== 'tms') throw new ErrorRastreo(404, 'No existe esa jornada.')
    if (!(VIVAS as readonly string[]).includes(f.j.estado)) throw new ErrorRastreo(409, 'Esa jornada ya terminó: no se le puede poner un rastreador.')
    const ventana = ventanaDeLaJornada(f.fecha, f.j.inicioMin)
    if (!o.desde && fechaBA(ahora) !== f.fecha && !(ahora >= ventana.desde && ahora <= ventana.hasta)) {
      throw new ErrorRastreo(409, 'Los rastreadores se asignan el día de la jornada, al cargar en el depósito.')
    }
    const [rastreador] = await tx.select().from(rastreadores).where(eq(rastreadores.id, o.rastreadorId)).for('update')
    if (!rastreador) throw new ErrorRastreo(404, 'No existe ese rastreador.')
    if (!rastreador.activo) throw new ErrorRastreo(409, `${rastreador.nombre} está dado de baja: activalo en Flota › Rastreadores.`)

    const [actual] = await tx
      .select()
      .from(rastreadorAsignaciones)
      .where(and(eq(rastreadorAsignaciones.jornadaId, o.jornadaId), isNull(rastreadorAsignaciones.hasta)))
    if (actual?.rastreadorId === rastreador.id) return { cambio: false, id: actual.id }

    // ¿Dónde está ese rastreador ahora?
    const [enOtra] = await tx
      .select({ a: rastreadorAsignaciones, estado: jornadas.estado, inicioMin: jornadas.inicioMin, finReal: jornadas.finReal, fecha: planes.fecha, planId: planes.id, vehiculo: vehiculos.nombre })
      .from(rastreadorAsignaciones)
      .innerJoin(jornadas, eq(jornadas.id, rastreadorAsignaciones.jornadaId))
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
      .where(and(eq(rastreadorAsignaciones.rastreadorId, rastreador.id), isNull(rastreadorAsignaciones.hasta)))
    if (enOtra) {
      const viva = jornadaAbierta(enOtra, ahora)
      if (viva && !o.mover) {
        throw new ErrorRastreo(409, `${rastreador.nombre} está en el ${enOtra.vehiculo}${enOtra.fecha !== f.fecha ? ` (jornada del ${enOtra.fecha.slice(8)}/${enOtra.fecha.slice(5, 7)})` : ''}. ¿Lo pasás a este camión?`, {
          ocupadoEn: { jornadaId: enOtra.a.jornadaId, vehiculo: enOtra.vehiculo, fecha: enOtra.fecha },
        })
      }
      // La otra ya no está viva (terminó y no se liberó todavía): se cierra como corresponde; si está viva, se la saca.
      const motivo: MotivoFinAsignacion = viva ? 'movido' : enOtra.estado === 'terminada' ? 'jornada_terminada' : enOtra.estado === 'cancelada' ? 'jornada_cancelada' : 'dia_cerrado'
      const hasta = !viva && enOtra.estado === 'terminada' && enOtra.finReal ? new Date(Math.min(ahora.getTime(), enOtra.finReal.getTime() + MARGEN_FIN_RASTREADOR_MS)) : ahora
      await cerrar(tx, enOtra.a.id, enOtra.a.desde, hasta, motivo)
      if (viva) afectadas.push({ jornadaId: enOtra.a.jornadaId, estado: enOtra.estado, fecha: enOtra.fecha, planId: enOtra.planId })
    }
    if (actual) await cerrar(tx, actual.id, actual.desde, ahora, 'cambiado')
    // La cola de 5 minutos de una jornada que terminó recién no se pisa con la nueva: termina donde empieza ésta.
    await tx
      .update(rastreadorAsignaciones)
      .set({ hasta: ahora })
      .where(and(eq(rastreadorAsignaciones.rastreadorId, rastreador.id), gt(rastreadorAsignaciones.hasta, ahora), lte(rastreadorAsignaciones.desde, ahora)))
    // Desde un par de minutos antes (lo que mandó mientras lo asignaban y llegó después), pero no antes de que lo soltara
    // otro camión ni antes del día de la jornada.
    const [{ libreDesde }] = await tx
      .select({ libreDesde: sqlMax(rastreadorAsignaciones.hasta) })
      .from(rastreadorAsignaciones)
      .where(eq(rastreadorAsignaciones.rastreadorId, rastreador.id))
    const desde = o.desde ?? new Date(Math.max(ahora.getTime() - ANTES_DE_ASIGNAR_MS, ventana.desde.getTime(), libreDesde?.getTime() ?? 0))
    let nueva: { id: number }
    try {
      ;[nueva] = await tx.insert(rastreadorAsignaciones).values({ rastreadorId: rastreador.id, jornadaId: o.jornadaId, desde: desde > ahora ? ahora : desde, porUsuario: o.quien.usuarioId }).returning({ id: rastreadorAsignaciones.id })
    } catch (err) {
      // Dos pedidos a la vez (doble clic, dos pestañas): el índice único de las vigentes los frena.
      if (/unique|duplicate/i.test(String((err as Error).message))) throw new ErrorRastreo(409, `${rastreador.nombre} se acaba de asignar a otro camión: recargá y probá de nuevo.`)
      throw err
    }
    await tx.insert(eventos).values({
      usuarioId: o.quien.usuarioId,
      jornadaId: o.jornadaId,
      tipo: 'rastreador.asignado',
      entidad: 'rastreador',
      entidadId: String(rastreador.id),
      datos: { rastreador: rastreador.nombre, vehiculo: f.vehiculo, ...(actual ? { reemplaza: actual.rastreadorId } : {}), ...(enOtra ? { deJornada: enOtra.a.jornadaId } : {}) },
    })
    afectadas.push({ jornadaId: o.jornadaId, estado: f.j.estado, fecha: f.fecha, planId: f.j.planId })
    return { cambio: true, id: nueva.id }
  })
  if (r.cambio) await avisar(ctx, afectadas, o.quien)
  const [vista] = await historial(db, { asignacionId: r.id })
  return { cambio: r.cambio, asignacion: vista ?? null }
}

/** Saca el rastreador de la jornada (desde ahora). Devuelve si tenía uno. */
export async function quitarRastreador(ctx: Contexto, o: { jornadaId: number; quien: QuienAsigna }): Promise<boolean> {
  const db = ctx.database.db
  const ahora = ahoraDe(ctx)
  const afectadas: Afectada[] = []
  const habia = await db.transaction(async (tx) => {
    const [f] = await tx
      .select({ j: jornadas, fecha: planes.fecha })
      .from(jornadas)
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .where(eq(jornadas.id, o.jornadaId))
      .for('update', { of: jornadas })
    if (!f || f.j.origen !== 'tms') throw new ErrorRastreo(404, 'No existe esa jornada.')
    const [actual] = await tx
      .select({ a: rastreadorAsignaciones, nombre: rastreadores.nombre })
      .from(rastreadorAsignaciones)
      .innerJoin(rastreadores, eq(rastreadores.id, rastreadorAsignaciones.rastreadorId))
      .where(and(eq(rastreadorAsignaciones.jornadaId, o.jornadaId), isNull(rastreadorAsignaciones.hasta)))
    if (!actual) return false
    await cerrar(tx, actual.a.id, actual.a.desde, ahora, 'quitado')
    await tx.insert(eventos).values({ usuarioId: o.quien.usuarioId, jornadaId: o.jornadaId, tipo: 'rastreador.quitado', entidad: 'rastreador', entidadId: String(actual.a.rastreadorId), datos: { rastreador: actual.nombre } })
    afectadas.push({ jornadaId: o.jornadaId, estado: f.j.estado, fecha: f.fecha, planId: f.j.planId })
    return true
  })
  if (habia) await avisar(ctx, afectadas, o.quien)
  return habia
}

/** Termina una asignación (nunca antes de que empiece). */
async function cerrar(db: Executor, id: number, desde: Date, hasta: Date, motivo: MotivoFinAsignacion) {
  await db
    .update(rastreadorAsignaciones)
    .set({ hasta: hasta < desde ? desde : hasta, motivoFin: motivo })
    .where(eq(rastreadorAsignaciones.id, id))
}

/** Sube la versión de los planes tocados (Planificar se pone al día) y avisa a En vivo. */
async function avisar(ctx: Contexto, afectadas: Afectada[], quien: QuienAsigna) {
  const db = ctx.database.db
  const ts = ahoraDe(ctx).toISOString()
  const planesTocados = new Map(afectadas.map((a) => [a.planId, a.fecha]))
  for (const [planId, fecha] of planesTocados) {
    // Como subirVersion de planes/comun (sin la versión esperada: no cambia la ruta, no hay conflicto posible).
    const [fila] = await db.update(planes).set({ version: sql`${planes.version} + 1` }).where(eq(planes.id, planId)).returning({ version: planes.version })
    if (!fila) continue
    const version = fila.version
    ctx.bus.publicar({ canal: `plan:${fecha}`, tipo: 'plan-actualizado', datos: { planId, fecha, version, por: quien.nombre ?? 'Logística' }, origen: quien.pestana })
  }
  for (const a of afectadas) ctx.bus.publicar({ canal: 'vivo', tipo: 'jornada', datos: { jornadaId: a.jornadaId, estado: a.estado, ts } })
}

/**
 * Libera el rastreador de una jornada que terminó o salió del plan. Con la jornada terminada, lo que mande hasta
 * MARGEN_FIN_RASTREADOR_MS después del fin todavía es suyo (la asignación termina ahí, aunque sea un rato más tarde que
 * ahora: el rastreador ya queda libre para otro camión).
 */
export async function liberarDeJornada(ctx: Contexto, jornadaId: number): Promise<boolean> {
  const db = ctx.database.db
  const ahora = ahoraDe(ctx)
  const [f] = await db
    .select({ a: rastreadorAsignaciones, estado: jornadas.estado, finReal: jornadas.finReal, inicioMin: jornadas.inicioMin, fecha: planes.fecha })
    .from(rastreadorAsignaciones)
    .innerJoin(jornadas, eq(jornadas.id, rastreadorAsignaciones.jornadaId))
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .where(and(eq(rastreadorAsignaciones.jornadaId, jornadaId), isNull(rastreadorAsignaciones.hasta)))
  if (!f || jornadaAbierta(f, ahora)) return false
  const fin = finDeAsignacion(f, ahora)
  await cerrar(db, f.a.id, f.a.desde, fin.hasta, fin.motivo)
  await db.insert(eventos).values({ jornadaId, tipo: 'rastreador.liberado', entidad: 'rastreador', entidadId: String(f.a.rastreadorId), datos: { motivo: fin.motivo, hasta: fin.hasta } })
  return true
}

/** Hasta cuándo y por qué termina la asignación de una jornada que ya no está viva. */
function finDeAsignacion(f: { estado: string; finReal: Date | null; fecha: string; inicioMin: number }, ahora: Date): { hasta: Date; motivo: MotivoFinAsignacion } {
  if (f.estado === 'terminada') return { hasta: f.finReal ? new Date(f.finReal.getTime() + MARGEN_FIN_RASTREADOR_MS) : ahora, motivo: 'jornada_terminada' }
  if (f.estado === 'cancelada') return { hasta: ahora, motivo: 'jornada_cancelada' }
  const cierre = ventanaDeLaJornada(f.fecha, f.inicioMin).hasta
  return { hasta: cierre < ahora ? cierre : ahora, motivo: 'dia_cerrado' }
}

/**
 * Libera los rastreadores de las jornadas que ya no están vivas (terminaron, salieron del plan, o cerró su día sin que
 * nadie las terminara). Lo corre un vigilante cada minuto; además el aviso de "terminó" del bus lo hace al instante.
 */
export async function liberarVencidas(ctx: Contexto): Promise<number> {
  const db = ctx.database.db
  const ahora = ahoraDe(ctx)
  const vigentes = await db
    .select({ jornadaId: rastreadorAsignaciones.jornadaId, estado: jornadas.estado, inicioMin: jornadas.inicioMin, fecha: planes.fecha })
    .from(rastreadorAsignaciones)
    .innerJoin(jornadas, eq(jornadas.id, rastreadorAsignaciones.jornadaId))
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .where(isNull(rastreadorAsignaciones.hasta))
  let n = 0
  for (const v of vigentes) if (!jornadaAbierta(v, ahora) && (await liberarDeJornada(ctx, v.jornadaId))) n++
  return n
}

/** Al darlo de baja: se lo saca de la jornada que lo lleve. */
export async function liberarPorBaja(db: Executor, rastreadorId: number, ahora: Date): Promise<number[]> {
  const abiertas = await db
    .select()
    .from(rastreadorAsignaciones)
    .where(and(eq(rastreadorAsignaciones.rastreadorId, rastreadorId), isNull(rastreadorAsignaciones.hasta)))
  for (const a of abiertas) await cerrar(db, a.id, a.desde, ahora, 'baja')
  return abiertas.map((a) => a.jornadaId)
}

/** La asignación (de un rastreador) que contiene una hora: a qué jornada va una posición. */
export async function asignacionEnHora(db: Executor, rastreadorId: number, ts: Date) {
  const [f] = await db
    .select({ a: rastreadorAsignaciones, estado: jornadas.estado, inicioMin: jornadas.inicioMin, finReal: jornadas.finReal, fecha: planes.fecha })
    .from(rastreadorAsignaciones)
    .innerJoin(jornadas, eq(jornadas.id, rastreadorAsignaciones.jornadaId))
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .where(and(eq(rastreadorAsignaciones.rastreadorId, rastreadorId), lte(rastreadorAsignaciones.desde, ts), or(isNull(rastreadorAsignaciones.hasta), gt(rastreadorAsignaciones.hasta, ts))))
    .orderBy(desc(rastreadorAsignaciones.desde))
    .limit(1)
  return f ?? null
}

/**
 * El rastreador de cada jornada (el vigente o, si ya se liberó, el último que llevó) con lo último que se sabe de él:
 * lo que muestran Planificar, la hoja de ruta y En vivo.
 */
export async function rastreadoresDeJornadas(db: Executor, jornadaIds: number[]): Promise<Map<number, RastreadorDeJornada>> {
  if (!jornadaIds.length) return new Map()
  const filas = await db
    .select({ a: rastreadorAsignaciones, r: rastreadores })
    .from(rastreadorAsignaciones)
    .innerJoin(rastreadores, eq(rastreadores.id, rastreadorAsignaciones.rastreadorId))
    .where(inArray(rastreadorAsignaciones.jornadaId, jornadaIds))
    .orderBy(asc(rastreadorAsignaciones.desde), asc(rastreadorAsignaciones.id))
  const out = new Map<number, RastreadorDeJornada>()
  // La vigente manda; si no hay, la última.
  for (const { a, r } of filas) {
    const ya = out.get(a.jornadaId)
    if (ya && ya.hasta == null && a.hasta != null) continue
    out.set(a.jornadaId, {
      id: r.id,
      nombre: r.nombre,
      modelo: r.modelo,
      desde: a.desde.toISOString(),
      hasta: a.hasta?.toISOString() ?? null,
      ultimaSenal: r.ultimaSenal?.toISOString() ?? null,
      ultimaPosicion: r.ultimaTs?.toISOString() ?? null,
      bateria: r.bateria,
      cargando: r.cargando,
      quieto: r.ultimaVelocidad == null || r.ultimaVelocidad < QUIETO_RASTREADOR_MS,
    })
  }
  return out
}

/** El registro de asignaciones (de un rastreador, de una jornada o una sola), de la más nueva a la más vieja. */
export async function historial(db: Executor, o: { rastreadorId?: number; jornadaId?: number; asignacionId?: number; limite?: number }): Promise<AsignacionVista[]> {
  const filtros = [
    o.rastreadorId != null ? eq(rastreadorAsignaciones.rastreadorId, o.rastreadorId) : undefined,
    o.jornadaId != null ? eq(rastreadorAsignaciones.jornadaId, o.jornadaId) : undefined,
    o.asignacionId != null ? eq(rastreadorAsignaciones.id, o.asignacionId) : undefined,
  ].filter((x) => x != null)
  const filas = await db
    .select({ a: rastreadorAsignaciones, rastreador: rastreadores.nombre, fecha: planes.fecha, vehiculo: vehiculos.nombre, color: jornadas.color, por: usuarios.nombre })
    .from(rastreadorAsignaciones)
    .innerJoin(rastreadores, eq(rastreadores.id, rastreadorAsignaciones.rastreadorId))
    .innerJoin(jornadas, eq(jornadas.id, rastreadorAsignaciones.jornadaId))
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(usuarios, eq(usuarios.id, rastreadorAsignaciones.porUsuario))
    .where(filtros.length ? and(...filtros) : sql`true`)
    .orderBy(desc(rastreadorAsignaciones.desde), desc(rastreadorAsignaciones.id))
    .limit(o.limite ?? 100)
  return filas.map((f) => ({
    id: f.a.id,
    rastreadorId: f.a.rastreadorId,
    rastreador: f.rastreador,
    jornadaId: f.a.jornadaId,
    fecha: f.fecha,
    vehiculo: f.vehiculo,
    color: f.color,
    desde: f.a.desde.toISOString(),
    hasta: f.a.hasta?.toISOString() ?? null,
    motivoFin: (f.a.motivoFin as MotivoFinAsignacion | null) ?? null,
    por: f.por,
  }))
}
