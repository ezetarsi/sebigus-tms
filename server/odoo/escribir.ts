/**
 * TMS → Odoo. Lo llaman el planificador (al confirmar un plan) y la app del chofer (al entregar /
 * terminar). Si la escritura está apagada no hace nada y lo dice: el TMS funciona igual.
 *
 *  - escribirPlanEnOdoo: una citación por jornada y su hoja de ruta con un renglón por remito
 *    (`in_ruta` = vuelta). Idempotente: si la jornada ya tiene `odooCitacionId`, la actualiza.
 *  - registrarParadaEnOdoo: el delivery_state de los remitos de una parada (+ chatter).
 *  - cerrarJornadaEnOdoo: hora de llegada (liberación), horas extra y peajes; la citación pasa a
 *    "Despachado".
 *
 * Qué se escribe exactamente y por qué: docs/odoo.md.
 */
import { and, asc, eq, inArray } from 'drizzle-orm'
import { fechaBA, minutoBA } from '../../shared/tiempo'
import type { Contexto } from '../contexto'
import { destinos, eventos, gastos, jornadas, paradas, pedidos, planes, transportistas, vehiculos } from '../db/schema'
import { citacionDelError } from './escrituraRpc'
import type { JornadaParaOdoo, RemitoParaOdoo } from './tipos'

export type ResultadoOdoo = { escrito: boolean; motivo?: string; detalle?: unknown }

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
  if (!ctx.config.odoo.escritura) return 'La escritura en Odoo está apagada (ODOO_ESCRITURA=1 la prende).'
  if (!ctx.odoo.escribe) return `Odoo en modo ${ctx.odoo.modo}: no escribe.`
  return null
}

const mensaje = (err: unknown) => String((err as Error)?.message ?? err)

/** Un plan a la vez (dos clics seguidos en "Confirmar" no tienen que crear dos citaciones). */
const enCurso = new Map<number, Promise<ResultadoOdoo>>()

/**
 * ¿Se está escribiendo ese plan en Odoo? Mientras tanto el plan no vuelve a borrador (planes/confirmar.ts): la
 * escritura en curso leyó el plan al empezar, y lo que se cambie en el medio no le llegaría a Odoo.
 */
export function escribiendoEnOdoo(planId: number): boolean {
  return enCurso.has(planId)
}

/** Al confirmar el plan: una citación por jornada y su hoja de ruta. */
export async function escribirPlanEnOdoo(ctx: Contexto, planId: number): Promise<ResultadoOdoo> {
  const motivo = apagada(ctx)
  if (motivo) return { escrito: false, motivo }
  const ya = enCurso.get(planId)
  if (ya) return ya
  const tarea = escribirPlan(ctx, planId).finally(() => enCurso.delete(planId))
  enCurso.set(planId, tarea)
  return tarea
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
        // El analista sacó el camión del plan (planes/jornadas.ts, quitarJornada): se cancela su citación y Odoo suelta
        // los remitos al borrar los renglones del TMS. La jornada queda cancelada en el TMS (el plan, la validación y
        // Costos la ignoran; la sincronización sabe que esa citación es del TMS). Cancelar otra vez no hace nada.
        if (j.odooCitacionId) {
          if (!ctx.odoo.cancelarCitacion) throw new Error(`Odoo en modo ${ctx.odoo.modo} no sabe cancelar citaciones.`)
          await ctx.odoo.cancelarCitacion(j.odooCitacionId)
          if (susPedidos.length) await db.update(pedidos).set({ odooHojaRutaId: null }).where(inArray(pedidos.id, susPedidos.map((p) => p.id)))
          r.citacionId = j.odooCitacionId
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

/** Cuando el chofer marca una parada: el delivery_state de sus remitos. */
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
      errores.push(`${ped.nombre}: ${mensaje(err)}`)
    }
  }
  if (escritos.length) {
    await db.insert(eventos).values({ jornadaId: p.jornadaId, tipo: 'odoo.entrega_escrita', entidad: 'parada', entidadId: String(paradaId), datos: { escritos, errores } })
  }
  return { escrito: errores.length === 0 && escritos.length > 0, motivo: errores.length ? errores.join('; ') : escritos.length ? undefined : 'La parada no tiene remitos de Odoo.', detalle: { escritos, errores } }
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
  if (!j.odooCitacionId) return { escrito: false, motivo: 'La jornada todavía no tiene citación en Odoo (se crea al confirmar el plan).' }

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
    return { escrito: false, motivo: mensaje(err) }
  }
  await db.insert(eventos).values({ jornadaId, tipo: 'odoo.citacion_cerrada', entidad: 'jornada', entidadId: String(jornadaId), datos: cierre })
  return { escrito: true, detalle: cierre }
}
