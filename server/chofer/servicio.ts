/**
 * La app del chofer del lado del servidor: lo que ve (su jornada) y lo que hace (iniciar, llegué,
 * entregué, no pude, gastos, posiciones, terminé).
 *
 * Todo es idempotente: cada acción trae un id generado en el teléfono y la hora del teléfono (la app
 * funciona sin señal y manda la cola después). La primera vez se aplica y se guarda el resultado en
 * `operaciones_chofer`; si vuelve a llegar, se responde lo mismo sin tocar nada. Las posiciones no
 * pasan por esa tabla: el índice único (jornada, hora) ya las deduplica.
 */
import { and, asc, eq, gt, gte, inArray, isNotNull, lte, max, ne, notInArray, sql } from 'drizzle-orm'
import type { Contexto } from '../contexto'
import type { Db, Executor, Tx } from '../db/client'
import { depositos, destinos, dispositivos, eventos, gastos, jornadas, latidos, operacionesChofer, paradas, pedidos, planes, posiciones, transportistas, vehiculos } from '../db/schema'
import { seguimiento } from '../vivo/seguimiento'
import { enSegundoPlano } from '../trabajos'
import {
  aprenderAtencion,
  calcularReal,
  CERRADAS,
  estaCerrada,
  metrosRecorridos,
  minutosEntre,
  textoMotivo,
  type EstadoParadaChofer,
  type JornadaReal,
  type MiJornada,
  type MotivoNoEntrega,
  type ParadaChofer,
  type PosicionChofer,
  type TipoGastoChofer,
} from '../../shared/chofer'
import { ErrorChofer, guardarFoto } from './fotos'
import { anotarEscrituras, escribirPendientesEnOdoo } from './odoo'

// ───────────────────────────── Mi jornada ─────────────────────────────

async function depositoDelPlan(db: Executor, depositoId: number | null) {
  const filas = await db.select().from(depositos)
  return filas.find((d) => d.id === depositoId) ?? filas.find((d) => d.principal) ?? filas[0] ?? null
}

export async function cargarMiJornada(db: Db, jornadaId: number): Promise<MiJornada> {
  const [fila] = await db
    .select({ j: jornadas, fecha: planes.fecha, depositoId: planes.depositoId, vehiculo: vehiculos.nombre, patente: vehiculos.patente, transportista: transportistas.nombre })
    .from(jornadas)
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(eq(jornadas.id, jornadaId))
  if (!fila) throw new ErrorChofer(404, 'No encontré tu jornada.')
  const { j } = fila
  const dep = await depositoDelPlan(db, fila.depositoId)

  const filasParadas = await db
    .select({ p: paradas, d: destinos })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(eq(paradas.jornadaId, jornadaId))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))
  const ids = filasParadas.map((f) => f.p.id)
  // Lo que Odoo anuló no se entrega: no se lista ni suma bultos (tampoco va en la hoja de carga).
  const remitos = ids.length
    ? await db
        .select()
        .from(pedidos)
        .where(and(inArray(pedidos.paradaId, ids), ne(pedidos.estado, 'anulado')))
        .orderBy(asc(pedidos.nombre))
    : []

  const lista: ParadaChofer[] = filasParadas.map(({ p, d }) => {
    const r = remitos.filter((x) => x.paradaId === p.id)
    return {
      id: p.id,
      vuelta: p.vuelta,
      orden: p.orden,
      estado: p.estado,
      etaLlegada: p.etaLlegada,
      etaSalida: p.etaSalida,
      ventanas: d.ventanas,
      destino: { id: d.id, nombre: d.nombre, direccion: d.direccion, localidad: d.localidad, lat: d.lat, lng: d.lng, telefono: d.telefono, notas: d.notas, esExpreso: d.esExpreso },
      remitos: r.map((x) => ({ id: x.id, nombre: x.nombre, bultos: x.bultos, cliente: x.clienteNombre, expreso: x.expreso, observaciones: x.observaciones, estado: x.estado })),
      bultos: r.reduce((s, x) => s + x.bultos, 0),
      llegadaReal: p.llegadaReal?.toISOString() ?? null,
      salidaReal: p.salidaReal?.toISOString() ?? null,
      receptor: p.receptor,
      motivo: p.motivo,
      nota: p.nota,
      bultosEntregados: p.bultosEntregados,
      conFoto: !!p.foto,
    }
  })

  const numeros = [...new Set(lista.map((p) => p.vuelta))].sort((a, b) => a - b)
  const vueltasPlan = j.plan?.vueltas ?? []
  const misGastos = await db.select().from(gastos).where(eq(gastos.jornadaId, jornadaId)).orderBy(asc(gastos.creado))

  return {
    id: j.id,
    fecha: fila.fecha,
    estado: j.estado,
    color: j.color,
    vehiculo: { nombre: fila.vehiculo, patente: fila.patente },
    transportista: fila.transportista,
    choferNombre: j.choferNombre,
    inicioMin: j.inicioMin,
    cargaMin: j.cargaMin,
    pagasMin: j.pagasMin,
    finModo: j.finModo,
    planFin: j.plan?.fin ?? null,
    regresoNoPagoMin: j.plan?.regresoNoPagoMin ?? 0,
    inicioReal: j.inicioReal?.toISOString() ?? null,
    finReal: j.finReal?.toISOString() ?? null,
    deposito: dep ? { nombre: dep.nombre, direccion: dep.direccion, lat: dep.lat, lng: dep.lng } : { nombre: 'Depósito', direccion: '', lat: -34.6383, lng: -58.3547 },
    vueltas: numeros.map((n, i) => {
      const vp = vueltasPlan.find((v) => v.numero === n) ?? vueltasPlan[i]
      return { numero: n, salida: vp?.salida ?? null, regreso: vp?.regreso ?? null, paradas: lista.filter((p) => p.vuelta === n) }
    }),
    gastos: misGastos.map((g) => ({ id: g.id, tipo: g.tipo, importe: g.importe, nota: g.nota, ts: g.creado.toISOString(), conFoto: !!g.comprobante })),
    geometria: j.geometria,
    real: j.real,
    servidor: new Date().toISOString(),
  }
}

// ───────────────────────────── Operaciones ─────────────────────────────

type Coordenadas = { lat?: number | null; lng?: number | null; precision?: number | null }
type OpBase = Coordenadas & { id: string; ts: number }

export type OpServidor =
  | (OpBase & { tipo: 'iniciar' })
  | (OpBase & { tipo: 'llegue'; paradaId: number })
  | (OpBase & { tipo: 'entregada'; paradaId: number; bultosEntregados?: number | null; receptor?: string | null; nota?: string | null; remitosNoEntregados?: number[] })
  | (OpBase & { tipo: 'no_entregada'; paradaId: number; motivo: MotivoNoEntrega; nota?: string | null })
  | (OpBase & { tipo: 'gasto'; gasto: TipoGastoChofer; importe: number; nota?: string | null })
  | (OpBase & { tipo: 'terminar' })

export type ResultadoOp = { ok: true; repetida: boolean; estado?: string; paradaId?: number; gastoId?: number; real?: JornadaReal | null }

/** Lo que hay que avisar cuando la transacción ya se guardó (bus en vivo, Odoo). */
type Efectos = {
  paradas: { paradaId: number; estado: string; ts: Date; nombre: string; motivo?: string | null }[]
  jornada?: { estado: string; ts: Date }
  odooParadas: number[]
  cerrarOdoo: boolean
  /** Se anotó algo para escribir en Odoo (server/chofer/odoo.ts). */
  odooAnotado?: boolean
}

/** Hora del dispositivo, salvo que venga del futuro (reloj corrido): ahí manda la del servidor. */
export function horaDispositivo(ts: number, ahora = Date.now()): Date {
  return new Date(ts > ahora + 5 * 60_000 ? ahora : ts)
}

type FilaJornada = typeof jornadas.$inferSelect
type FilaParada = typeof paradas.$inferSelect

async function jornadaParaEscribir(tx: Tx, jornadaId: number): Promise<FilaJornada> {
  // FOR UPDATE: dos teléfonos con el mismo código no se pisan.
  const [j] = await tx.select().from(jornadas).where(eq(jornadas.id, jornadaId)).for('update')
  if (!j) throw new ErrorChofer(404, 'No encontré tu jornada.')
  if (j.estado === 'cancelada' || j.estado === 'borrador') throw new ErrorChofer(409, 'Esta jornada ya no está activa. Hablá con logística.')
  return j
}

async function paradaDeJornada(tx: Tx, jornadaId: number, paradaId: number): Promise<FilaParada & { nombre: string; destinoId: number; atencionAprendidaMin: number | null }> {
  const [f] = await tx
    .select({ p: paradas, nombre: destinos.nombre, atencionAprendidaMin: destinos.atencionAprendidaMin })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(and(eq(paradas.id, paradaId), eq(paradas.jornadaId, jornadaId)))
    .for('update', { of: paradas })
  if (!f) throw new ErrorChofer(404, 'Esa parada no es de tu jornada.')
  return { ...f.p, nombre: f.nombre, atencionAprendidaMin: f.atencionAprendidaMin }
}

/** El chofer se olvidó de tocar "Iniciar" y ya está entregando: la jornada arranca con la primera acción. */
async function iniciarSiHaceFalta(tx: Tx, j: FilaJornada, ts: Date, ef: Efectos): Promise<FilaJornada> {
  if (j.estado !== 'confirmada') return j
  const [nueva] = await tx.update(jornadas).set({ estado: 'en_curso', inicioReal: j.inicioReal ?? ts }).where(eq(jornadas.id, j.id)).returning()
  const ids = (await tx.select({ id: paradas.id }).from(paradas).where(eq(paradas.jornadaId, j.id))).map((x) => x.id)
  if (ids.length) await tx.update(pedidos).set({ estado: 'en_ruta', actualizado: new Date() }).where(and(inArray(pedidos.paradaId, ids), inArray(pedidos.estado, ['pendiente', 'planificado'])))
  await tx.update(planes).set({ estado: 'en_curso' }).where(and(eq(planes.id, j.planId), eq(planes.estado, 'confirmado')))
  ef.jornada = { estado: 'en_curso', ts }
  return nueva
}

/** La próxima parada sin cerrar (en el orden del plan) queda "en camino"; las demás abiertas, pendientes. */
async function marcarProxima(tx: Tx, jornadaId: number): Promise<void> {
  const abiertas = await tx
    .select({ id: paradas.id, estado: paradas.estado })
    .from(paradas)
    .where(and(eq(paradas.jornadaId, jornadaId), notInArray(paradas.estado, [...CERRADAS])))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))
  if (abiertas.some((p) => p.estado === 'en_destino')) return
  const proxima = abiertas[0]
  const otras = abiertas.filter((p) => p.id !== proxima?.id && p.estado === 'en_camino').map((p) => p.id)
  if (otras.length) await tx.update(paradas).set({ estado: 'pendiente' }).where(inArray(paradas.id, otras))
  if (proxima && proxima.estado !== 'en_camino') await tx.update(paradas).set({ estado: 'en_camino' }).where(eq(paradas.id, proxima.id))
}

async function bitacora(tx: Tx, jornadaId: number, tipo: string, entidad: string | null, entidadId: number | null, datos: unknown) {
  await tx.insert(eventos).values({ jornadaId, tipo, entidad, entidadId: entidadId == null ? null : String(entidadId), datos })
}

function coords(op: Coordenadas) {
  return op.lat != null && op.lng != null ? { latReal: op.lat, lngReal: op.lng } : {}
}

/**
 * ¿Esa parada ya se cerró con una marca MÁS NUEVA (otra entrega o "no pude", con la hora del teléfono posterior)?
 * Pasa con dos teléfonos en la misma jornada, o con uno que se quedó sin batería con la cola llena: lo que llega
 * último no es lo último que pasó. Lo viejo no pisa lo nuevo (ni en los remitos ni en Odoo).
 */
async function hayMarcaMasNueva(tx: Tx, jornadaId: number, paradaId: number, opId: string, ts: Date): Promise<boolean> {
  const [otra] = await tx
    .select({ id: operacionesChofer.id })
    .from(operacionesChofer)
    .where(
      and(
        eq(operacionesChofer.jornadaId, jornadaId),
        eq(operacionesChofer.paradaId, paradaId),
        inArray(operacionesChofer.tipo, ['entregada', 'no_entregada']),
        ne(operacionesChofer.id, opId),
        gt(operacionesChofer.ts, ts),
        isNotNull(operacionesChofer.resultado),
      ),
    )
    .limit(1)
  return !!otra
}

/**
 * Aplica una operación del chofer una sola vez. `foto` es opcional (entregada, no entregada, gasto).
 */
export async function procesarOperacion(ctx: Contexto, jornadaId: number, op: OpServidor, foto?: File | null): Promise<ResultadoOp> {
  const db = ctx.database.db
  const ts = horaDispositivo(op.ts)
  const paradaId = 'paradaId' in op ? op.paradaId : null
  const ef: Efectos = { paradas: [], odooParadas: [], cerrarOdoo: false }

  const salida = await db.transaction(async (tx) => {
    const insertada = await tx
      .insert(operacionesChofer)
      .values({ id: op.id, jornadaId, tipo: op.tipo, paradaId, ts, datos: { ...op, conFoto: !!foto } })
      .onConflictDoNothing()
      .returning({ id: operacionesChofer.id })
    if (!insertada.length) {
      const [ya] = await tx.select().from(operacionesChofer).where(eq(operacionesChofer.id, op.id))
      if (!ya || ya.jornadaId !== jornadaId || ya.tipo !== op.tipo) throw new ErrorChofer(409, 'Esa operación ya se registró con otros datos.')
      return { ...(ya.resultado as ResultadoOp), repetida: true }
    }
    let j = await jornadaParaEscribir(tx, jornadaId)
    let resultado: ResultadoOp
    switch (op.tipo) {
      case 'iniciar': {
        j = await iniciarSiHaceFalta(tx, j, ts, ef)
        await marcarProxima(tx, jornadaId)
        await bitacora(tx, jornadaId, 'chofer.iniciar', 'jornada', jornadaId, { ts, ...coords(op) })
        resultado = { ok: true, repetida: false, estado: j.estado }
        break
      }
      case 'llegue': {
        j = await iniciarSiHaceFalta(tx, j, ts, ef)
        const p = await paradaDeJornada(tx, jornadaId, op.paradaId)
        if (!estaCerrada(p.estado)) {
          await tx
            .update(paradas)
            // Dos teléfonos: vale la llegada más temprana, llegue en el orden que llegue.
            .set({ estado: 'en_destino', llegadaReal: p.llegadaReal && p.llegadaReal <= ts ? p.llegadaReal : ts, ...coords(op) })
            .where(eq(paradas.id, p.id))
          // Si había otra "en camino", ya no.
          await tx.update(paradas).set({ estado: 'pendiente' }).where(and(eq(paradas.jornadaId, jornadaId), eq(paradas.estado, 'en_camino'), ne(paradas.id, p.id)))
          ef.paradas.push({ paradaId: p.id, estado: 'en_destino', ts, nombre: p.nombre })
        }
        await bitacora(tx, jornadaId, 'chofer.llegue', 'parada', p.id, { ts, ...coords(op) })
        resultado = { ok: true, repetida: false, estado: estaCerrada(p.estado) ? p.estado : 'en_destino', paradaId: p.id }
        break
      }
      case 'entregada': {
        j = await iniciarSiHaceFalta(tx, j, ts, ef)
        const p = await paradaDeJornada(tx, jornadaId, op.paradaId)
        if (await hayMarcaMasNueva(tx, jornadaId, p.id, op.id, ts)) {
          await bitacora(tx, jornadaId, 'chofer.marca_vieja', 'parada', p.id, { ts, tipo: op.tipo, receptor: op.receptor ?? null, quedo: p.estado })
          resultado = { ok: true, repetida: false, estado: p.estado, paradaId: p.id }
          break
        }
        // Lo que Odoo anuló no se entrega ni cuenta: queda anulado.
        const remitos = await tx
          .select({ id: pedidos.id, bultos: pedidos.bultos })
          .from(pedidos)
          .where(and(eq(pedidos.paradaId, p.id), ne(pedidos.estado, 'anulado')))
        const noEntregados = new Set((op.remitosNoEntregados ?? []).filter((id) => remitos.some((r) => r.id === id)))
        if (remitos.length && noEntregados.size === remitos.length) throw new ErrorChofer(422, 'Marcaste todos los remitos como no entregados: usá "No pude entregar".')
        const total = remitos.reduce((s, r) => s + r.bultos, 0)
        const deLosEntregados = remitos.filter((r) => !noEntregados.has(r.id)).reduce((s, r) => s + r.bultos, 0)
        const bultos = Math.max(0, op.bultosEntregados ?? deLosEntregados)
        const estado: EstadoParadaChofer = noEntregados.size > 0 || bultos < total - 0.01 ? 'parcial' : 'entregada'
        const archivo = foto ? await guardarFoto(ctx, jornadaId, `parada-${p.id}-${op.id}`, foto) : null
        const yaCerrada = estaCerrada(p.estado)
        const llegada = p.llegadaReal && p.llegadaReal <= ts ? p.llegadaReal : ts
        await tx
          .update(paradas)
          .set({
            estado,
            llegadaReal: llegada,
            salidaReal: ts,
            receptor: op.receptor?.trim() || null,
            nota: op.nota?.trim() || null,
            motivo: null,
            bultosEntregados: bultos,
            ...(archivo ? { foto: archivo } : {}),
            ...coords(op),
          })
          .where(eq(paradas.id, p.id))
        const entregados = remitos.filter((r) => !noEntregados.has(r.id)).map((r) => r.id)
        if (entregados.length) await tx.update(pedidos).set({ estado: 'entregado', actualizado: new Date() }).where(inArray(pedidos.id, entregados))
        if (noEntregados.size) await tx.update(pedidos).set({ estado: 'no_entregado', actualizado: new Date() }).where(inArray(pedidos.id, [...noEntregados]))
        // Aprende cuánto se tarda en este destino (sólo con llegada marcada aparte y la primera vez que se cierra).
        if (!yaCerrada && p.llegadaReal && p.llegadaReal < ts) {
          const nuevo = aprenderAtencion(p.atencionAprendidaMin, minutosEntre(p.llegadaReal, ts))
          if (nuevo !== p.atencionAprendidaMin) await tx.update(destinos).set({ atencionAprendidaMin: nuevo, actualizado: new Date() }).where(eq(destinos.id, p.destinoId))
        }
        await marcarProxima(tx, jornadaId)
        await bitacora(tx, jornadaId, 'chofer.entregada', 'parada', p.id, { ts, estado, bultos, receptor: op.receptor, noEntregados: [...noEntregados], foto: archivo })
        ef.paradas.push({ paradaId: p.id, estado, ts, nombre: p.nombre })
        ef.odooParadas.push(p.id)
        resultado = { ok: true, repetida: false, estado, paradaId: p.id }
        break
      }
      case 'no_entregada': {
        j = await iniciarSiHaceFalta(tx, j, ts, ef)
        const p = await paradaDeJornada(tx, jornadaId, op.paradaId)
        if (await hayMarcaMasNueva(tx, jornadaId, p.id, op.id, ts)) {
          await bitacora(tx, jornadaId, 'chofer.marca_vieja', 'parada', p.id, { ts, tipo: op.tipo, motivo: op.motivo, quedo: p.estado })
          resultado = { ok: true, repetida: false, estado: p.estado, paradaId: p.id }
          break
        }
        const archivo = foto ? await guardarFoto(ctx, jornadaId, `parada-${p.id}-${op.id}`, foto) : null
        await tx
          .update(paradas)
          .set({
            estado: 'no_entregada',
            llegadaReal: p.llegadaReal && p.llegadaReal <= ts ? p.llegadaReal : ts,
            salidaReal: ts,
            motivo: op.motivo,
            nota: op.nota?.trim() || null,
            receptor: null,
            bultosEntregados: 0,
            ...(archivo ? { foto: archivo } : {}),
            ...coords(op),
          })
          .where(eq(paradas.id, p.id))
        await tx
          .update(pedidos)
          .set({ estado: 'no_entregado', actualizado: new Date() })
          .where(and(eq(pedidos.paradaId, p.id), ne(pedidos.estado, 'anulado')))
        await marcarProxima(tx, jornadaId)
        await bitacora(tx, jornadaId, 'chofer.no_entregada', 'parada', p.id, { ts, motivo: op.motivo, nota: op.nota, foto: archivo })
        ef.paradas.push({ paradaId: p.id, estado: 'no_entregada', ts, nombre: p.nombre, motivo: op.motivo })
        ef.odooParadas.push(p.id)
        resultado = { ok: true, repetida: false, estado: 'no_entregada', paradaId: p.id }
        break
      }
      case 'gasto': {
        // El peaje vive sólo en `gastos` (lo que leen Costos, lo real y el cierre en Odoo): `jornadas.peajes` es el
        // de la citación de Odoo o el que carga el analista. Sumarlo a los dos lo contaba dos veces.
        const archivo = foto ? await guardarFoto(ctx, jornadaId, `gasto-${op.id}`, foto) : null
        const [g] = await tx
          .insert(gastos)
          .values({ jornadaId, tipo: op.gasto, importe: op.importe, nota: op.nota?.trim() || null, comprobante: archivo, creado: ts, porChofer: true })
          .returning({ id: gastos.id })
        await bitacora(tx, jornadaId, 'chofer.gasto', 'gasto', g.id, { ts, tipo: op.gasto, importe: op.importe })
        resultado = { ok: true, repetida: false, gastoId: g.id }
        break
      }
      case 'terminar': {
        if (j.estado !== 'terminada') {
          j = await iniciarSiHaceFalta(tx, j, ts, ef)
          // Lo que quedó sin visitar: no se entregó.
          const abiertas = await tx
            .select({ id: paradas.id, nombre: destinos.nombre })
            .from(paradas)
            .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
            .where(and(eq(paradas.jornadaId, jornadaId), notInArray(paradas.estado, [...CERRADAS])))
          if (abiertas.length) {
            const ids = abiertas.map((a) => a.id)
            await tx
              .update(paradas)
              .set({ estado: 'no_entregada', motivo: 'sin_tiempo', nota: sql`coalesce(${paradas.nota}, 'Quedó sin visitar: la jornada terminó antes.')`, bultosEntregados: 0 })
              .where(inArray(paradas.id, ids))
            // Lo que Odoo anuló o ya entregó no se toca.
            await tx
              .update(pedidos)
              .set({ estado: 'no_entregado', actualizado: new Date() })
              .where(and(inArray(pedidos.paradaId, ids), notInArray(pedidos.estado, ['anulado', 'entregado'])))
            for (const a of abiertas) {
              ef.paradas.push({ paradaId: a.id, estado: 'no_entregada', ts, nombre: a.nombre, motivo: 'sin_tiempo' })
              ef.odooParadas.push(a.id)
            }
          }
          await tx.update(jornadas).set({ estado: 'terminada', finReal: ts }).where(eq(jornadas.id, jornadaId))
          // ¿Terminaron todas las del día? El plan queda cerrado.
          const [{ vivas }] = await tx
            .select({ vivas: sql<number>`count(*)::int` })
            .from(jornadas)
            .where(and(eq(jornadas.planId, j.planId), inArray(jornadas.estado, ['confirmada', 'en_curso'])))
          if (vivas === 0) await tx.update(planes).set({ estado: 'cerrado' }).where(and(eq(planes.id, j.planId), inArray(planes.estado, ['confirmado', 'en_curso'])))
          ef.jornada = { estado: 'terminada', ts }
          ef.cerrarOdoo = true
          await bitacora(tx, jornadaId, 'chofer.terminar', 'jornada', jornadaId, { ts, ...coords(op), sinVisitar: abiertas.length })
        }
        const real = await recalcularReal(tx, jornadaId)
        resultado = { ok: true, repetida: false, estado: 'terminada', real }
        break
      }
    }
    // Llegó tarde algo de una jornada ya terminada (estaba sin señal): lo real se rehace.
    if (op.tipo !== 'terminar' && j.estado === 'terminada') await recalcularReal(tx, jornadaId)
    // Lo que va a Odoo se anota acá, con la marca: si la marca se guardó, la escritura queda pendiente.
    ef.odooAnotado = await anotarEscrituras(tx, ctx, jornadaId, ef.odooParadas, ef.cerrarOdoo)
    await tx.update(operacionesChofer).set({ resultado }).where(eq(operacionesChofer.id, op.id))
    return resultado
  })

  if (!salida.repetida) publicarEfectos(ctx, jornadaId, ef)
  return salida
}

function publicarEfectos(ctx: Contexto, jornadaId: number, ef: Efectos) {
  if (ef.jornada) ctx.bus.publicar({ canal: 'vivo', tipo: 'jornada', datos: { jornadaId, estado: ef.jornada.estado, ts: ef.jornada.ts.toISOString() } })
  for (const p of ef.paradas) {
    ctx.bus.publicar({ canal: 'vivo', tipo: 'parada', datos: { jornadaId, paradaId: p.paradaId, estado: p.estado, ts: p.ts.toISOString() } })
    if (p.estado === 'no_entregada') {
      ctx.bus.publicar({ canal: 'vivo', tipo: 'alerta', datos: { jornadaId, nivel: 'info', texto: `No pudo entregar en ${p.nombre}: ${textoMotivo(p.motivo)}`, ts: p.ts.toISOString() } })
    }
  }
  if (ef.odooAnotado) enSegundoPlano(ctx, 'Odoo: lo que marcó el chofer', escribirPendientesEnOdoo(ctx))
}

// ───────────────────────────── Posiciones ─────────────────────────────

/** Guarda un lote de posiciones (las repetidas se ignoran) y avisa la más nueva al mapa en vivo. */
export async function guardarPosiciones(ctx: Contexto, jornadaId: number, lote: PosicionChofer[]): Promise<{ recibidas: number; nuevas: number }> {
  const db = ctx.database.db
  const ahora = Date.now()
  const validas = lote
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 && !(p.lat === 0 && p.lng === 0))
    .map((p) => ({ ...p, ts: horaDispositivo(p.ts, ahora).getTime() }))
  if (!validas.length) return { recibidas: lote.length, nuevas: 0 }
  const [{ ultima }] = await db.select({ ultima: max(posiciones.ts) }).from(posiciones).where(eq(posiciones.jornadaId, jornadaId))
  const filas = await db
    .insert(posiciones)
    .values(
      validas.map((p) => ({
        jornadaId,
        ts: new Date(p.ts),
        lat: p.lat,
        lng: p.lng,
        precision: p.precision ?? null,
        velocidad: p.velocidad ?? null,
        rumbo: p.rumbo ?? null,
        bateria: p.bateria ?? null,
      })),
    )
    .onConflictDoNothing()
    .returning({ ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng, precision: posiciones.precision, velocidad: posiciones.velocidad, rumbo: posiciones.rumbo, bateria: posiciones.bateria, recibido: posiciones.recibido })
  const masNueva = validas.reduce((a, b) => (b.ts > a.ts ? b : a))
  if (!ultima || masNueva.ts > ultima.getTime()) {
    ctx.bus.publicar({
      canal: 'vivo',
      tipo: 'posicion',
      datos: { jornadaId, lat: masNueva.lat, lng: masNueva.lng, ts: new Date(masNueva.ts).toISOString(), velocidad: masNueva.velocidad ?? null, rumbo: masNueva.rumbo ?? null, precision: masNueva.precision ?? null, bateria: masNueva.bateria ?? null, recibido: new Date(ahora).toISOString() },
    })
  }
  // Al seguimiento automático (geocercas, estados, ETA en vivo).
  if (filas.length) seguimiento(ctx).posiciones(jornadaId, filas.map((f) => ({ ...f, ts: f.ts.getTime(), recibido: f.recibido.getTime() })))
  return { recibidas: lote.length, nuevas: filas.length }
}

/** El latido del teléfono (cada ~60 s, aunque esté quieto): batería, red, GPS y si la app está adelante. */
export async function guardarLatido(
  ctx: Contexto,
  jornadaId: number,
  l: { ts: number; bateria?: number | null; cargando?: boolean | null; red?: string | null; gps?: boolean | null; primerPlano?: boolean | null; app?: string | null; version?: string | null },
) {
  const ts = horaDispositivo(l.ts)
  await ctx.database.db.insert(latidos).values({ jornadaId, ts, bateria: l.bateria ?? null, cargando: l.cargando ?? null, red: l.red ?? null, gps: l.gps ?? null, primerPlano: l.primerPlano ?? null, app: l.app ?? null, version: l.version ?? null })
  const datos = { jornadaId, ts: ts.toISOString(), bateria: l.bateria ?? null, cargando: l.cargando ?? null, red: l.red ?? null, gps: l.gps ?? null, primerPlano: l.primerPlano ?? null, app: l.app ?? null }
  ctx.bus.publicar({ canal: 'vivo', tipo: 'latido', datos })
  seguimiento(ctx).latido(jornadaId, { ts: ts.getTime(), gps: l.gps ?? null, primerPlano: l.primerPlano ?? null, bateria: l.bateria ?? null, red: l.red ?? null, app: l.app ?? null, cargando: l.cargando ?? null })
}

// ───────────────────────────── Lo real ─────────────────────────────

/** Recalcula lo real de la jornada (tiempo pago, extra con el redondeo, entregas, km del GPS) y lo guarda. */
export async function recalcularReal(db: Executor, jornadaId: number, ahora = new Date()): Promise<JornadaReal | null> {
  const [f] = await db.select({ j: jornadas, fecha: planes.fecha }).from(jornadas).innerJoin(planes, eq(planes.id, jornadas.planId)).where(eq(jornadas.id, jornadaId))
  if (!f) return null
  const { j } = f
  const ps = await db
    .select({ id: paradas.id, estado: paradas.estado, llegadaReal: paradas.llegadaReal, salidaReal: paradas.salidaReal, bultosEntregados: paradas.bultosEntregados })
    .from(paradas)
    .where(eq(paradas.jornadaId, jornadaId))
  // Los bultos de cada parada, aparte (una subconsulta correlacionada dentro del select de una sola tabla sale sin el
  // nombre de la tabla y compara el id del pedido). Lo que Odoo anuló no cuenta.
  const bultosDe = new Map<number, number>()
  if (ps.length) {
    const filas = await db
      .select({ paradaId: pedidos.paradaId, bultos: sql<number>`coalesce(sum(${pedidos.bultos}), 0)::float8` })
      .from(pedidos)
      .where(
        and(
          inArray(
            pedidos.paradaId,
            ps.map((p) => p.id),
          ),
          ne(pedidos.estado, 'anulado'),
        ),
      )
      .groupBy(pedidos.paradaId)
    for (const x of filas) bultosDe.set(x.paradaId!, Number(x.bultos))
  }
  const gs = await db.select({ tipo: gastos.tipo, importe: gastos.importe }).from(gastos).where(eq(gastos.jornadaId, jornadaId))
  const filtroPos = [eq(posiciones.jornadaId, jornadaId)]
  if (j.inicioReal) filtroPos.push(gte(posiciones.ts, new Date(j.inicioReal.getTime() - 10 * 60_000)))
  if (j.finReal) filtroPos.push(lte(posiciones.ts, j.finReal))
  const pos = await db
    .select({ ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng, precision: posiciones.precision, velocidad: posiciones.velocidad })
    .from(posiciones)
    .where(and(...filtroPos))
    .orderBy(asc(posiciones.ts))
  const real = calcularReal(
    {
      fecha: f.fecha,
      inicioMin: j.inicioMin,
      pagasMin: j.pagasMin,
      finModo: j.finModo,
      costoServicio: j.costoServicio,
      costoHoraExtra: j.costoHoraExtra,
      redondeo: j.redondeo,
      costoRegresoOperario: j.costoRegresoOperario,
      inicioReal: j.inicioReal,
      finReal: j.finReal,
      paradas: ps.map((p) => ({ estado: p.estado, llegadaReal: p.llegadaReal, salidaReal: p.salidaReal, bultosEntregados: p.bultosEntregados, bultos: bultosDe.get(p.id) ?? 0 })),
      gastos: gs,
      // Con la misma cuenta que el seguimiento: dos teléfonos en la cabina no duplican los km.
      metrosGps: metrosRecorridos(pos.map((p) => ({ ...p, ts: p.ts.getTime() }))),
      plan: j.plan ? { pagoMin: j.plan.pagoMin, extraPagaMin: j.plan.extraPagaMin, regresoNoPagoMin: j.plan.regresoNoPagoMin } : null,
    },
    ahora,
  )
  await db.update(jornadas).set({ real }).where(eq(jornadas.id, jornadaId))
  return real
}

/** Último contacto de los teléfonos de cada jornada. */
export async function ultimoContacto(db: Executor, jornadaIds: number[]): Promise<Map<number, Date>> {
  if (!jornadaIds.length) return new Map()
  const filas = await db
    .select({ jornadaId: dispositivos.jornadaId, ultimo: max(dispositivos.ultimo) })
    .from(dispositivos)
    .where(inArray(dispositivos.jornadaId, jornadaIds))
    .groupBy(dispositivos.jornadaId)
  return new Map(filas.filter((f) => f.ultimo).map((f) => [f.jornadaId, f.ultimo!]))
}

/** Posiciones de una jornada, ordenadas (para dibujar el recorrido real). */
export async function recorridoReal(db: Executor, jornadaId: number, hasta?: Date | null) {
  const filas = await db
    .select({ ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng, velocidad: posiciones.velocidad, precision: posiciones.precision })
    .from(posiciones)
    .where(and(eq(posiciones.jornadaId, jornadaId), ...(hasta ? [lte(posiciones.ts, hasta)] : [])))
    .orderBy(asc(posiciones.ts))
  return filas
}

