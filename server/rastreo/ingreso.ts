/**
 * Lo que manda un rastreador, adentro del TMS. Cada mensaje (de Traccar o de OsmAnd, ya en limpio: protocolos.ts):
 *
 *  1. Si el equipo no está dado de alta, se anota como "desconocido" (Flota lo muestra para darlo de alta) y nada más.
 *  2. Queda como lo último que se sabe del rastreador (señal, batería y, si es más nueva, la posición), tenga jornada o
 *     no: un rastreador sin jornada no ensucia ninguna.
 *  3. Si tiene posición del GPS y a esa hora lo lleva una jornada viva (su asignación contiene la hora y está dentro de
 *     su día), entra a `posiciones` de esa jornada con `dispositivo` 'gps:<id>': el MISMO camino que las del teléfono
 *     (el seguimiento, el bus de En vivo, lo real). Idempotente: Traccar reintenta, y el índice único (jornada,
 *     dispositivo, hora) deja una sola.
 */
import { and, eq, isNull, lt, max, or } from 'drizzle-orm'
import { ahoraDe, type Contexto } from '../contexto'
import { jornadas, posiciones, rastreadores } from '../db/schema'
import { recalcularReal } from '../chofer/servicio'
import { seguimiento } from '../vivo/seguimiento'
import { ventanaDeLaJornada } from '../../shared/chofer'
import { dispositivoRastreador, type EquipoDesconocido } from '../../shared/rastreo'
import { asignacionEnHora, liberarDeJornada, MARGEN_FIN_RASTREADOR_MS } from './asignaciones'
import type { MensajeRastreador } from './protocolos'

/** Qué pasó con un mensaje. */
export type ResultadoMensaje =
  | { estado: 'guardada'; jornadaId: number }
  | { estado: 'repetida'; jornadaId: number }
  /** Sin jornada que lo lleve a esa hora (en el depósito, antes de asignarlo): queda como su última posición. */
  | { estado: 'sin_jornada' }
  /** La jornada que lo lleva es de otro día (o ya terminó hace rato). */
  | { estado: 'fuera_de_horario'; jornadaId: number }
  /** Sin posición del GPS: sirve para saber que el equipo está vivo (y su batería). */
  | { estado: 'sin_posicion'; jornadaId?: number }
  | { estado: 'desconocido' }
  | { estado: 'inactivo' }

/** Más que esto en el futuro: el reloj del equipo está mal; se usa la hora de llegada. */
const FUTURO_MS = 5 * 60_000

// ───────────────────────────── Equipos que no están dados de alta ─────────────────────────────

const MAX_DESCONOCIDOS = 30
const desconocidosDe = new WeakMap<Contexto, Map<string, EquipoDesconocido>>()

/** Los que mandaron datos sin estar dados de alta (los más nuevos primero). */
export function equiposDesconocidos(ctx: Contexto): EquipoDesconocido[] {
  return [...(desconocidosDe.get(ctx)?.values() ?? [])].sort((a, b) => b.ultimo.localeCompare(a.ultimo))
}

/** Ya se dio de alta: deja de figurar como desconocido. */
export function olvidarDesconocido(ctx: Contexto, identificador: string): void {
  desconocidosDe.get(ctx)?.delete(identificador)
}

function anotarDesconocido(ctx: Contexto, m: MensajeRastreador, ahora: Date) {
  let mapa = desconocidosDe.get(ctx)
  if (!mapa) desconocidosDe.set(ctx, (mapa = new Map()))
  const ya = mapa.get(m.identificador)
  const iso = ahora.toISOString()
  mapa.set(m.identificador, {
    identificador: m.identificador,
    via: m.via,
    protocolo: m.protocolo ?? ya?.protocolo ?? null,
    primero: ya?.primero ?? iso,
    ultimo: iso,
    mensajes: (ya?.mensajes ?? 0) + 1,
    lat: m.valida ? m.lat : (ya?.lat ?? null),
    lng: m.valida ? m.lng : (ya?.lng ?? null),
  })
  if (!ya && mapa.size > MAX_DESCONOCIDOS) {
    const masViejo = [...mapa.values()].sort((a, b) => a.ultimo.localeCompare(b.ultimo))[0]
    mapa.delete(masViejo.identificador)
  }
  if (!ya) ctx.log.warn(`Rastreo: llegan datos de un equipo que no está dado de alta (${m.identificador}, por ${m.via}): dalo de alta en Flota › Rastreadores.`)
}

// ───────────────────────────── El mensaje ─────────────────────────────

export async function ingresarMensaje(ctx: Contexto, m: MensajeRastreador): Promise<ResultadoMensaje> {
  const db = ctx.database.db
  const ahora = ahoraDe(ctx)
  const [r] = await db.select().from(rastreadores).where(eq(rastreadores.identificador, m.identificador))
  if (!r) {
    anotarDesconocido(ctx, m, ahora)
    return { estado: 'desconocido' }
  }
  // La hora del punto: la del GPS; sin hora, o con el reloj del equipo en el futuro, la de llegada.
  const ts = new Date(m.ts == null || m.ts > ahora.getTime() + FUTURO_MS ? ahora.getTime() : m.ts)
  const protocolo = m.protocolo ? `${m.via} · ${m.protocolo}` : m.via

  // Lo último que se sabe del equipo: siempre la señal; la batería, si no es de un mensaje más viejo que lo que hay;
  // la posición, si es más nueva.
  const masNueva = or(isNull(rastreadores.ultimaTs), lt(rastreadores.ultimaTs, ts))
  await db
    .update(rastreadores)
    .set({ ultimaSenal: ahora, ultimoProtocolo: protocolo })
    .where(eq(rastreadores.id, r.id))
  if (m.bateria != null || m.cargando != null) {
    await db
      .update(rastreadores)
      .set({ ...(m.bateria != null ? { bateria: m.bateria } : {}), ...(m.cargando != null ? { cargando: m.cargando } : {}) })
      .where(and(eq(rastreadores.id, r.id), m.valida ? masNueva : or(isNull(rastreadores.ultimaTs), lt(rastreadores.ultimaTs, new Date(ts.getTime() + 1)))))
  }
  if (m.valida && m.lat != null && m.lng != null) {
    await db
      .update(rastreadores)
      .set({ ultimaTs: ts, ultimaLat: m.lat, ultimaLng: m.lng, ultimaVelocidad: m.velocidad, ultimoRumbo: m.rumbo, ultimaPrecision: m.precision })
      .where(and(eq(rastreadores.id, r.id), masNueva))
  }
  if (!r.activo) return { estado: 'inactivo' }

  // ¿Lo lleva una jornada a esa hora?
  const a = await asignacionEnHora(db, r.id, ts)
  if (!a) return m.valida ? { estado: 'sin_jornada' } : { estado: 'sin_posicion' }
  // Terminó (o salió del plan) y nadie lo liberó todavía: se libera ahora, y la hora vale si cae antes del fin.
  if (a.estado === 'terminada' || a.estado === 'cancelada') {
    if (a.a.hasta == null) await liberarDeJornada(ctx, a.a.jornadaId)
    const corte = a.estado === 'terminada' && a.finReal ? a.finReal.getTime() + MARGEN_FIN_RASTREADOR_MS : (a.a.hasta?.getTime() ?? ahora.getTime())
    if (ts.getTime() > corte) return { estado: 'fuera_de_horario', jornadaId: a.a.jornadaId }
  }
  const { desde, hasta } = ventanaDeLaJornada(a.fecha, a.inicioMin)
  if (ts < desde || ts > hasta) return { estado: 'fuera_de_horario', jornadaId: a.a.jornadaId }
  if (!m.valida || m.lat == null || m.lng == null) {
    // Está vivo pero sin posición (bajo techo): el seguimiento lo vuelve a mirar (lo que dice de su última señal).
    seguimiento(ctx).programar(a.a.jornadaId)
    return { estado: 'sin_posicion', jornadaId: a.a.jornadaId }
  }

  const jornadaId = a.a.jornadaId
  const dispositivo = dispositivoRastreador(r.id)
  const [{ ultima }] = await db
    .select({ ultima: max(posiciones.ts) })
    .from(posiciones)
    .where(and(eq(posiciones.jornadaId, jornadaId), eq(posiciones.dispositivo, dispositivo)))
  const filas = await db
    .insert(posiciones)
    .values({
      jornadaId,
      ts,
      lat: m.lat,
      lng: m.lng,
      precision: m.precision,
      velocidad: m.velocidad,
      rumbo: m.rumbo,
      bateria: m.bateria,
      dispositivo,
      // Con el reloj de la demo (acelerado), cuándo llegó es la hora de ese reloj; si no, la de la base.
      ...(ctx.reloj ? { recibido: ahora } : {}),
    })
    .onConflictDoNothing()
    .returning({ ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng, precision: posiciones.precision, velocidad: posiciones.velocidad, rumbo: posiciones.rumbo, bateria: posiciones.bateria, recibido: posiciones.recibido, dispositivo: posiciones.dispositivo })
  if (!filas.length) return { estado: 'repetida', jornadaId }
  const seg = seguimiento(ctx)
  // Al mapa en vivo, si es la más nueva de este rastreador y el rastreador es la fuente del camión (si quedó olvidado en
  // el depósito, manda el teléfono).
  if ((!ultima || ts > ultima) && seg.esPrincipal(jornadaId, dispositivo)) {
    ctx.bus.publicar({
      canal: 'vivo',
      tipo: 'posicion',
      datos: { jornadaId, lat: m.lat, lng: m.lng, ts: ts.toISOString(), velocidad: m.velocidad, rumbo: m.rumbo, precision: m.precision, bateria: m.bateria, recibido: ahora.toISOString(), fuente: 'rastreador', rastreador: r.nombre },
    })
  }
  seg.posiciones(jornadaId, filas.map((f) => ({ ...f, ts: f.ts.getTime(), recibido: f.recibido.getTime() })))
  // Puntos de antes del fin que llegan después (estaba sin cobertura): los km del GPS de lo real se rehacen.
  if (a.estado === 'terminada' && (!a.finReal || ts <= a.finReal)) {
    const [j] = await db.select({ estado: jornadas.estado }).from(jornadas).where(eq(jornadas.id, jornadaId))
    if (j?.estado === 'terminada') await recalcularReal(db, jornadaId)
  }
  return { estado: 'guardada', jornadaId }
}
