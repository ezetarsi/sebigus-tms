/**
 * El sugerido: arma el problema, corre el optimizador y devuelve una PROPUESTA (no la guarda) con sus
 * números y la diferencia contra lo actual. Aplicarla es guardar la asignación (PUT).
 */
import { eq } from 'drizzle-orm'
import { optimizar, optimizarOrden } from '../../shared/optimizador/optimizar'
import type { JornadaPlan } from '../../shared/optimizador/tipos'
import { destinosAsignados, resumir } from '../../shared/planes/armar'
import type { AsignacionJornada, ItemAsignacion, PedidoSugerir, Propuesta } from '../../shared/planes/tipos'
import type { Contexto } from '../contexto'
import { planes } from '../db/schema'
import { prepararAsignacion } from './asignacion'
import { evaluar, matrizDelPlan } from './calculo'
import { exigirBorrador, type Autor } from './comun'
import { asignacionGuardada, cargarDia } from './dia'
import { armarProblema } from './problema'

function deVueltas(jornadaId: number, vueltas: string[][], items: Map<number, ItemAsignacion>): AsignacionJornada {
  return {
    jornadaId,
    vueltas: vueltas
      .map((v) =>
        v.map((id) => {
          const destinoId = Number(id)
          const antes = items.get(destinoId)
          return { destinoId, fija: !!antes?.fija, ordenFijo: !!antes?.ordenFijo }
        }),
      )
      .filter((v) => v.length),
  }
}

const vueltasDePlan = (p: JornadaPlan | undefined) => (p?.vueltas ?? []).map((v) => v.paradas.map((x) => x.id))

export async function sugerir(ctx: Contexto, fecha: string, pedido: PedidoSugerir, autor: Autor): Promise<Propuesta> {
  const t0 = Date.now()
  const db = ctx.database.db
  const { dto, plan, parametros } = await cargarDia(db, fecha, autor.usuario.id)
  exigirBorrador(plan)
  const base = prepararAsignacion(dto, pedido.asignacion ?? asignacionGuardada(dto)).asignacion
  const matriz = await matrizDelPlan(ctx, dto)
  const armado = armarProblema({
    dto,
    matriz,
    asignacion: base,
    modo: pedido.modo,
    jornadaIds: pedido.jornadaIds,
    destinoIds: pedido.destinoIds,
    tiempoLimiteMs: parametros.optimizarMs,
  })

  ctx.bus.publicar({ canal: `plan:${fecha}`, tipo: 'plan-optimizando', datos: { planId: plan.id, por: autor.usuario.nombre }, origen: autor.pestana })

  let nueva: AsignacionJornada[]
  let iteraciones = 0
  let msOpt = 0
  const motivos = new Map<number, string>()
  if (pedido.modo === 'orden') {
    const t = Date.now()
    nueva = base.map((a) => {
      if (!armado.jornadas.has(a.jornadaId)) return a
      const inicial = armado.inicial.find((x) => x.jornadaId === String(a.jornadaId))
      if (!inicial) return a
      return deVueltas(a.jornadaId, optimizarOrden(armado.problema, inicial).vueltas, armado.items)
    })
    msOpt = Date.now() - t
  } else {
    const sol = optimizar(armado.problema, armado.inicial)
    iteraciones = sol.iteraciones
    msOpt = sol.ms
    for (const s of sol.sinAsignar) motivos.set(Number(s.id), s.motivo)
    nueva = base.map((a) =>
      armado.jornadas.has(a.jornadaId) ? deVueltas(a.jornadaId, vueltasDePlan(sol.jornadas.find((p) => p.jornadaId === String(a.jornadaId))), armado.items) : a,
    )
  }

  // Lo que estaba en juego: los pendientes ofrecidos y lo que ya tenían los camiones incluidos.
  const enJuego = new Set([...armado.pendientes, ...armado.items.keys()])
  const asignadosAntes = destinosAsignados(base)
  const asignadosDespues = destinosAsignados(nueva)
  const sinAntes = [...enJuego].filter((id) => !asignadosAntes.has(id)).length
  const sinDespues = [...enJuego].filter((id) => !asignadosDespues.has(id))
  const pagas = (id: string) => dto.jornadas.find((j) => String(j.id) === id)?.pagasMin ?? dto.parametros.pagasMin

  const antes = resumir(evaluar(dto, matriz, base).values(), sinAntes, pagas)
  const despues = resumir(evaluar(dto, matriz, nueva).values(), sinDespues.length, pagas)

  await db
    .update(planes)
    .set({ ultimaOptimizacion: { modo: pedido.modo, cuando: new Date().toISOString(), por: autor.usuario.nombre, ms: msOpt, costo: despues.costo, sinAsignar: despues.sinAsignar } })
    .where(eq(planes.id, plan.id))

  ctx.log.info(`Sugerido (${pedido.modo}) del ${fecha}: ${armado.problema.paradas.length} paradas, ${armado.problema.jornadas.length} camiones, ${msOpt} ms`)
  return {
    modo: pedido.modo,
    asignacion: nueva,
    antes,
    despues,
    sinAsignar: sinDespues.map((destinoId) => ({ destinoId, motivo: motivos.get(destinoId) ?? 'No entra en ningún camión sin pasarse de horas, capacidad u horario' })),
    ms: Date.now() - t0,
    iteraciones,
  }
}
