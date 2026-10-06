/**
 * TMS → Odoo. Lo llaman el planificador (al confirmar un plan) y la app del chofer (al entregar /
 * terminar). Si la escritura está apagada no hace nada y lo dice: el TMS funciona igual.
 *
 *  - escribirPlanEnOdoo: una citación por jornada y su hoja de ruta con un renglón por remito
 *    (`in_ruta` = vuelta). Idempotente: si la jornada ya tiene `odooCitacionId`, la actualiza.
 *  - registrarParadaEnOdoo: el delivery_state de los remitos de una parada (+ chatter).
 *  - cerrarJornadaEnOdoo: hora de llegada (liberación), horas extra y peajes; la citación pasa a
 *    "Despachado".
 *  Estas dos no se llaman sueltas: lo que marca el chofer se anota en una cola (server/chofer/odoo.ts) que las
 *  llama en orden, de a una, y reintenta cuando devuelven `reintentar`.
 *
 * Qué se escribe exactamente y por qué: docs/odoo.md.
 */
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { fechaBA, minutoBA } from '../../shared/tiempo'
import type { Contexto } from '../contexto'
import { destinos, eventos, gastos, jornadas, paradas, pedidos, planes, transportistas, vehiculos } from '../db/schema'
import { citacionDelError, ErrorOdooDefinitivo } from './escrituraRpc'
import type { JornadaParaOdoo, OdooTms, RemitoParaOdoo } from './tipos'

/**
 * `reintentar`: hay que volver a intentarlo más tarde (`caido`: porque Odoo falló —caído, timeout, clave vencida—; si
 * no, porque falta algo que va a aparecer, como la citación). `definitivo`: Odoo lo rechazó y no lo va a aceptar
 * nunca (el remito o la citación no existen, la citación está cancelada): no se reintenta.
 */
export type ResultadoOdoo = { escrito: boolean; motivo?: string; detalle?: unknown; reintentar?: boolean; caido?: boolean; definitivo?: boolean }

/** Cómo quedó cada jornada al escribir un plan. */
export type JornadaEscrita = {
  jornadaId: number
  vehiculo: string
  citacionId?: number
  citacion?: string
  hojasRuta?: number[]
  remitos?: number
  cancelada?: boolean
  avisos: string[]
  error?: string
}

function apagada(ctx: Contexto): string | null {
  if (!ctx.config.odoo.escritura) return 'La escritura en Odoo está apagada: allá no se creó ni se cambió nada (la prende quien administra el servidor).'
  if (!ctx.odoo.escribe) return `Odoo en modo ${ctx.odoo.modo}: no escribe.`
  return null
}

/** ¿El TMS escribe en Odoo? (La escritura está prendida y el modo lo permite.) */
export function escribeEnOdoo(ctx: Contexto): boolean {
  return apagada(ctx) == null
}

const mensaje = (err: unknown) => String((err as Error)?.message ?? err)

/**
 * Lo que se está escribiendo en Odoo de cada plan: una cosa a la vez por plan. Dos clics seguidos en "Confirmar"
 * esperan la misma escritura (no crean dos citaciones); una cancelación de camiones sacados espera a lo anterior.
 */
type EnCurso = Map<number, { tipo: 'plan' | 'cancelaciones'; tarea: Promise<ResultadoOdoo> }>
/** Por Odoo (el real y el del modo demo tienen cada uno sus planes: el plan 5 de uno no es el 5 del otro). */
const enCurso = new Map<OdooTms, EnCurso>()

function enFila(odoo: OdooTms, planId: number, tipo: 'plan' | 'cancelaciones', hacer: () => Promise<ResultadoOdoo>): Promise<ResultadoOdoo> {
  let delOdoo = enCurso.get(odoo)
  if (!delOdoo) enCurso.set(odoo, (delOdoo = new Map()))
  const fila = delOdoo
  const previa = fila.get(planId)
  if (previa && previa.tipo === tipo) return previa.tarea
  const tarea = (previa?.tarea ?? Promise.resolve()).catch(() => undefined).then(hacer)
  const registro = { tipo, tarea }
  fila.set(planId, registro)
  void tarea
    .finally(() => {
      if (fila.get(planId) === registro) fila.delete(planId)
      if (!fila.size && enCurso.get(odoo) === fila) enCurso.delete(odoo)
    })
    .catch(() => undefined)
  return tarea
}

/**
 * ¿Se está escribiendo ese plan en Odoo? Mientras tanto el plan no vuelve a borrador (planes/confirmar.ts): la
 * escritura en curso leyó el plan al empezar, y lo que se cambie en el medio no le llegaría a Odoo. Sin `odoo`, en
 * cualquiera.
 */
export function escribiendoEnOdoo(planId: number, odoo?: OdooTms): boolean {
  if (odoo) return enCurso.get(odoo)?.has(planId) ?? false
  return [...enCurso.values()].some((m) => m.has(planId))
}

/** Al confirmar el plan: una citación por jornada y su hoja de ruta. */
export async function escribirPlanEnOdoo(ctx: Contexto, planId: number): Promise<ResultadoOdoo> {
  const motivo = apagada(ctx)
  if (motivo) return { escrito: false, motivo }
  return enFila(ctx.odoo, planId, 'plan', () => escribirPlan(ctx, planId))
}

/**
 * Cancela ya, sin esperar a confirmar, las citaciones de los camiones que se sacaron de un plan (jornadas canceladas
 * que tienen citación). La usa planes/jornadas.ts cuando el plan se queda sin camiones: así no se puede confirmar y la
 * citación quedaría viva en Odoo (el camión citado y pago).
 */
export async function cancelarSacadosEnOdoo(ctx: Contexto, planId: number): Promise<ResultadoOdoo> {
  const motivo = apagada(ctx)
  if (motivo) return { escrito: false, motivo }
  return enFila(ctx.odoo, planId, 'cancelaciones', async () => {
    const filas = await ctx.database.db
      .select({ jornada: jornadas, vehiculo: vehiculos.nombre })
      .from(jornadas)
      .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
      .where(and(eq(jornadas.planId, planId), eq(jornadas.origen, 'tms'), eq(jornadas.estado, 'cancelada'), isNotNull(jornadas.odooCitacionId)))
      .orderBy(asc(jornadas.id))
    const resultados: JornadaEscrita[] = []
    for (const f of filas) {
      const r: JornadaEscrita = { jornadaId: f.jornada.id, vehiculo: f.vehiculo, citacionId: f.jornada.odooCitacionId!, avisos: [] }
      resultados.push(r)
      try {
        r.cancelada = await cancelarSacada(ctx, f.jornada.id)
      } catch (err) {
        r.error = mensaje(err)
        ctx.log.error(`Odoo: no pude cancelar la citación de ${f.vehiculo}`, r.error)
      }
    }
    const errores = resultados.filter((r) => r.error)
    return {
      escrito: errores.length === 0,
      motivo: errores.length ? `No se pudo cancelar en Odoo: ${errores.map((e) => `${e.vehiculo} (${e.error})`).join('; ')}` : undefined,
      detalle: { jornadas: resultados },
    }
  })
}

/**
 * Cancela en Odoo la citación de un camión que el analista sacó del plan (planes/jornadas.ts, quitarJornada): Odoo
 * suelta sus remitos al borrar los renglones del TMS. La jornada queda cancelada en el TMS (el plan, la validación y
 * Costos la ignoran; si se lo vuelve a sumar, revive con su citación). Cancelar otra vez no hace nada. Devuelve si
 * la canceló (false: el camión volvió al plan mientras tanto).
 */
async function cancelarSacada(ctx: Contexto, jornadaId: number): Promise<boolean> {
  const db = ctx.database.db
  // Se mira de nuevo: el camión pudo volver al plan mientras se esperaba el turno.
  const [j] = await db.select({ estado: jornadas.estado, odooCitacionId: jornadas.odooCitacionId }).from(jornadas).where(eq(jornadas.id, jornadaId))
  if (!j || j.estado !== 'cancelada' || j.odooCitacionId == null) return false
  if (!ctx.odoo.cancelarCitacion) throw new Error(`Odoo en modo ${ctx.odoo.modo} no sabe cancelar citaciones.`)
  await ctx.odoo.cancelarCitacion(j.odooCitacionId)
  if (!(await citacionCanceladaPorElTms(db, jornadaId, j.odooCitacionId))) {
    await db.insert(eventos).values({ jornadaId, tipo: 'odoo.citacion_cancelada', entidad: 'jornada', entidadId: String(jornadaId), datos: { citacionId: j.odooCitacionId } })
  }
  return true
}

/** ¿El TMS ya canceló en Odoo esa citación de esa jornada? (queda en la bitácora). */
export async function citacionCanceladaPorElTms(db: Contexto['database']['db'], jornadaId: number, citacionId: number): Promise<boolean> {
  const [ev] = await db
    .select({ id: eventos.id })
    .from(eventos)
    .where(and(eq(eventos.jornadaId, jornadaId), eq(eventos.tipo, 'odoo.citacion_cancelada'), sql`(${eventos.datos} ->> 'citacionId')::int = ${citacionId}`))
    .limit(1)
  return !!ev
}

async function escribirPlan(ctx: Contexto, planId: number): Promise<ResultadoOdoo> {
  const db = ctx.database.db
  const [plan] = await db.select().from(planes).where(eq(planes.id, planId))
  if (!plan) return { escrito: false, motivo: 'No existe ese plan.' }
  if (plan.estado === 'borrador') return { escrito: false, motivo: 'El plan volvió a borrador: se escribe en Odoo cuando se confirme.' }

  const filas = await db
    .select({ jornada: jornadas, vehiculo: vehiculos, transportista: transportistas })
    .from(jornadas)
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(and(eq(jornadas.planId, planId), eq(jornadas.origen, 'tms')))
    .orderBy(asc(jornadas.id))
  if (!filas.length) return { escrito: false, motivo: 'El plan no tiene jornadas.' }
  // Primero las canceladas: sus remitos quedan libres en Odoo antes de entrar en la citación de otro camión.
  filas.sort((a, b) => Number(b.jornada.estado === 'cancelada') - Number(a.jornada.estado === 'cancelada'))

  const idsJornadas = filas.map((f) => f.jornada.id)
  const filasParadas = await db
    .select({ parada: paradas, destino: destinos })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(inArray(paradas.jornadaId, idsJornadas))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))
  const idsParadas = filasParadas.map((f) => f.parada.id)
  const filasPedidos = idsParadas.length ? await db.select().from(pedidos).where(inArray(pedidos.paradaId, idsParadas)).orderBy(asc(pedidos.id)) : []

  // Las citaciones de las otras jornadas del mismo plan: si un remito "está en otra citación" pero
  // es una de estas, es sólo que cambió de camión (lo resuelve la escritura de esa otra jornada).
  const citacionesDelPlan = new Set(filas.map((f) => f.jornada.odooCitacionId).filter((x): x is number => x != null))

  const resultados: JornadaEscrita[] = []
  for (const f of filas) {
    const j = f.jornada
    const r: JornadaEscrita = { jornadaId: j.id, vehiculo: f.vehiculo.nombre, avisos: [] }
    resultados.push(r)
    const susParadas = filasParadas.filter((x) => x.parada.jornadaId === j.id)
    const susPedidos = filasPedidos.filter((p) => susParadas.some((x) => x.parada.id === p.paradaId))
    try {
      if (j.estado === 'cancelada') {
        // El analista sacó el camión del plan: se cancela su citación (ver cancelarSacada).
        if (j.odooCitacionId) {
          r.citacionId = j.odooCitacionId
          await cancelarSacada(ctx, j.id)
        }
        r.cancelada = true
        continue
      }
      if (!f.vehiculo.odooId) throw new Error(`El vehículo ${f.vehiculo.nombre} no existe en Odoo: cargalo allá y volvé a leer Odoo.`)
      if (!f.transportista?.odooId) throw new Error(`El vehículo ${f.vehiculo.nombre} no tiene empresa transportista de Odoo.`)

      const porVuelta = new Map<number, RemitoParaOdoo[]>()
      const pedidosPorVuelta = new Map<number, number[]>()
      const conservar: number[] = []
      for (const { parada, destino } of susParadas) {
        const lista = porVuelta.get(parada.vuelta) ?? []
        const ids = pedidosPorVuelta.get(parada.vuelta) ?? []
        for (const p of susPedidos.filter((x) => x.paradaId === parada.id)) {
          // Lo que Odoo anuló o que ya se entregó no entra en la hoja de ruta. Si sigue en una parada es porque ya viajó
          // (la sincronización suelta lo de un camión que todavía no salió): su renglón, si lo tiene, queda como está.
          if (p.estado === 'anulado' || p.estado === 'entregado') {
            if (p.odooId) conservar.push(p.odooId)
            continue
          }
          if (!p.odooId) {
            r.avisos.push(`El remito ${p.nombre} no viene de Odoo: no va en la hoja de ruta.`)
            continue
          }
          lista.push({ remitoOdooId: p.odooId, partnerOdooId: p.clienteOdooId, bultos: p.bultos, direccion: destino.direccion })
          ids.push(p.id)
        }
        porVuelta.set(parada.vuelta, lista)
        pedidosPorVuelta.set(parada.vuelta, ids)
      }
      const datos: JornadaParaOdoo = {
        fecha: plan.fecha,
        citacionId: j.odooCitacionId,
        transportistaOdooId: f.transportista.odooId,
        vehiculoOdooId: f.vehiculo.odooId,
        servicioOdooId: null,
        area: 'pg',
        horaCitacion: j.inicioMin,
        vueltas: [...porVuelta].sort((a, b) => a[0] - b[0]).map(([numero, remitos]) => ({ numero, remitos })),
        ...(conservar.length ? { conservar } : {}),
        ayudantes: j.acompanantes,
        ...(j.notas ? { observaciones: j.notas } : {}),
      }
      const escrito = await ctx.odoo.escribirJornada(datos)
      if (escrito.citacionId !== j.odooCitacionId) await db.update(jornadas).set({ odooCitacionId: escrito.citacionId }).where(eq(jornadas.id, j.id))
      for (const [vuelta, ids] of pedidosPorVuelta) {
        const hoja = escrito.hojaPorVuelta[vuelta]
        if (ids.length && hoja) await db.update(pedidos).set({ odooHojaRutaId: hoja }).where(inArray(pedidos.id, ids))
      }
      r.citacionId = escrito.citacionId
      r.citacion = escrito.citacion
      r.hojasRuta = escrito.hojasRuta
      r.remitos = datos.vueltas.reduce((s, v) => s + v.remitos.length, 0)
      r.avisos.push(...(escrito.avisos ?? []))
      for (const o of escrito.enOtraCitacion ?? []) {
        if (!citacionesDelPlan.has(o.citacionId)) r.avisos.push(`El remito ${o.remito} también está en la citación ${o.citacion} de Odoo: revisalo allá.`)
      }
      ctx.log.info(`Odoo: ${f.vehiculo.nombre} → ${escrito.citacion ?? escrito.citacionId} (${r.remitos} remitos)`)
    } catch (err) {
      r.error = mensaje(err)
      ctx.log.error(`Odoo: no pude escribir la jornada de ${f.vehiculo.nombre}`, r.error)
      // Falló con la citación ya creada (o adoptada): se guarda igual. Si después se saca ese camión del plan, la
      // jornada se cancela (y su citación con ella) en vez de borrarse y dejar la citación viva en Odoo.
      const citacion = j.estado === 'cancelada' ? null : citacionDelError(err)
      if (citacion != null) {
        r.citacionId = citacion
        if (citacion !== j.odooCitacionId) {
          await db
            .update(jornadas)
            .set({ odooCitacionId: citacion })
            .where(eq(jornadas.id, j.id))
            .catch((e) => ctx.log.error(`No pude guardar la citación ${citacion} de ${f.vehiculo.nombre}`, mensaje(e)))
        }
      }
    }
  }

  const errores = resultados.filter((r) => r.error)
  await db.insert(eventos).values({ tipo: 'odoo.plan_escrito', entidad: 'plan', entidadId: String(planId), datos: { jornadas: resultados } })
  return {
    escrito: errores.length === 0,
    motivo: errores.length ? `No se pudo escribir en Odoo: ${errores.map((e) => `${e.vehiculo} (${e.error})`).join('; ')}` : undefined,
    detalle: { jornadas: resultados },
  }
}

/**
 * Cuando el chofer marca una parada: el delivery_state de sus remitos, según cómo está la parada AHORA (si se marcó
 * dos veces, va lo último). Si Odoo falla con alguno, devuelve `reintentar` (al reintentar se vuelve a pasar por
 * todos, pero marcarEntrega primero lee el remito y no escribe ni comenta lo que ya está así: no se duplica nada en
 * Odoo, y si la parada cambió mientras tanto, va lo nuevo). Un remito que Odoo no tiene (lo borraron) es `definitivo`:
 * no frena a los demás ni se reintenta.
 */
export async function registrarParadaEnOdoo(ctx: Contexto, paradaId: number): Promise<ResultadoOdoo> {
  const motivo = apagada(ctx)
  if (motivo) return { escrito: false, motivo }
  const db = ctx.database.db
  const [p] = await db.select().from(paradas).where(eq(paradas.id, paradaId))
  if (!p) return { escrito: false, motivo: 'No existe esa parada.' }
  const lista = await db.select().from(pedidos).where(eq(pedidos.paradaId, paradaId)).orderBy(asc(pedidos.id))
  const cuando = p.salidaReal ?? p.llegadaReal ?? new Date()
  const escritos: { remito: string; estado: string }[] = []
  const errores: string[] = []
  const rechazados: string[] = []
  for (const ped of lista) {
    if (!ped.odooId || ped.estado === 'anulado') continue
    // Lo que diga el remito manda (el chofer puede entregar uno y devolver otro en la misma parada).
    const estado: 'delivered' | 'returned' | 'no' =
      ped.estado === 'entregado'
        ? 'delivered'
        : ped.estado === 'no_entregado'
          ? 'returned'
          : p.estado === 'entregada' || p.estado === 'parcial'
            ? 'delivered'
            : p.estado === 'no_entregada'
              ? 'returned'
              : 'no'
    const nota = [p.nota, p.estado === 'parcial' && p.bultosEntregados != null ? `Entrega parcial en la parada: ${p.bultosEntregados} bultos.` : null].filter(Boolean).join(' ') || null
    try {
      await ctx.odoo.marcarEntrega(ped.odooId, estado, cuando, { receptor: p.receptor, motivo: estado === 'returned' ? p.motivo : null, nota })
      escritos.push({ remito: ped.nombre, estado })
    } catch (err) {
      ;(err instanceof ErrorOdooDefinitivo ? rechazados : errores).push(`${ped.nombre}: ${mensaje(err)}`)
    }
  }
  if (escritos.length) {
    await db.insert(eventos).values({ jornadaId: p.jornadaId, tipo: 'odoo.entrega_escrita', entidad: 'parada', entidadId: String(paradaId), datos: { escritos, errores, rechazados } })
  }
  const todos = [...errores, ...rechazados]
  return {
    escrito: todos.length === 0 && escritos.length > 0,
    motivo: todos.length ? todos.join('; ') : escritos.length ? undefined : 'La parada no tiene remitos de Odoo.',
    detalle: { escritos, errores, rechazados },
    ...(errores.length ? { reintentar: true, caido: true } : rechazados.length ? { definitivo: true } : {}),
  }
}

/** Días entre dos fechas YYYY-MM-DD. */
function diasEntre(desde: string, hasta: string): number {
  const d = (s: string) => {
    const [y, m, dd] = s.split('-').map(Number)
    return Date.UTC(y, m - 1, dd)
  }
  return Math.round((d(hasta) - d(desde)) / 86400_000)
}

/** Cuando termina la jornada: hora de llegada/liberación y horas extra en la citación. */
export async function cerrarJornadaEnOdoo(ctx: Contexto, jornadaId: number): Promise<ResultadoOdoo> {
  const motivo = apagada(ctx)
  if (motivo) return { escrito: false, motivo }
  const db = ctx.database.db
  const [fila] = await db.select({ jornada: jornadas, fecha: planes.fecha }).from(jornadas).innerJoin(planes, eq(planes.id, jornadas.planId)).where(eq(jornadas.id, jornadaId))
  if (!fila) return { escrito: false, motivo: 'No existe esa jornada.' }
  const j = fila.jornada
  // Puede aparecer después (la escritura del plan se reintenta): se vuelve a probar.
  if (!j.odooCitacionId) return { escrito: false, motivo: 'La jornada todavía no tiene citación en Odoo (se crea al confirmar el plan).', reintentar: true }

  // Hora de liberación: la real (el chofer tocó "terminé" o llegó al depósito) o, si no, la del plan.
  let horaFin: number | null = null
  if (j.finReal) horaFin = minutoBA(j.finReal) + 1440 * diasEntre(fila.fecha, fechaBA(j.finReal))
  else if (j.plan?.fin != null) horaFin = j.plan.fin
  if (horaFin == null) return { escrito: false, motivo: 'La jornada no tiene hora de fin.' }
  const extraMin = Math.max(0, horaFin - j.inicioMin - j.pagasMin)

  const peajes = await db.select().from(gastos).where(and(eq(gastos.jornadaId, jornadaId), eq(gastos.tipo, 'peaje')))
  const peajesTotales = peajes.length
    ? { cantidad: peajes.length, importe: Math.round(peajes.reduce((s, g) => s + g.importe, 0) * 100) / 100 }
    : j.peajes > 0
      ? { cantidad: 0, importe: j.peajes }
      : null

  const cierre = {
    citacionId: j.odooCitacionId,
    horaFin,
    extraMin,
    peajes: peajesTotales,
    importeServicio: j.costoRealServicio,
    importeExtra: j.costoRealExtra,
  }
  try {
    await ctx.odoo.cerrarCitacion(cierre)
  } catch (err) {
    ctx.log.error(`Odoo: no pude cerrar la citación ${j.odooCitacionId}`, mensaje(err))
    // La citación no existe o está cancelada en Odoo: no se va a poder cerrar nunca.
    if (err instanceof ErrorOdooDefinitivo) return { escrito: false, motivo: mensaje(err), definitivo: true }
    return { escrito: false, motivo: mensaje(err), reintentar: true, caido: true }
  }
  await db.insert(eventos).values({ jornadaId, tipo: 'odoo.citacion_cerrada', entidad: 'jornada', entidadId: String(jornadaId), datos: cierre })
  return { escrito: true, detalle: cierre }
}
