/**
 * Cuentas del plan en el servidor: la matriz (depósito + destinos con punto) y la evaluación de una
 * asignación con las mismas piezas que usa la web (shared/planes/armar).
 */
import type { JornadaPlan } from '../../shared/optimizador/tipos'
import { contextoEvaluacion, evaluarAsignacionDia, type ContextoEvaluacion } from '../../shared/planes/armar'
import type { AsignacionJornada, JornadaDia, MatrizPlan, PlanDia } from '../../shared/planes/tipos'
import type { Contexto } from '../contexto'
import { cacheDe } from './matriz'

/** Destinos del plan que se pueden rutear (tienen punto y algo para entregar). */
export function planificables(dto: PlanDia): Set<number> {
  return new Set(dto.destinos.filter((d) => d.lat != null && d.lng != null && d.remitos > 0).map((d) => d.id))
}

/**
 * Matriz del plan. Nodo 0 = depósito; después los destinos con punto, por id. Con `soloDestinos`
 * se arma sólo con esos (para guardar rápido sin esperar destinos que no se usan).
 */
export async function matrizDelPlan(ctx: Contexto, dto: PlanDia, soloDestinos?: Set<number>): Promise<MatrizPlan> {
  const ds = dto.destinos
    .filter((d) => d.lat != null && d.lng != null && (!soloDestinos || soloDestinos.has(d.id)))
    .sort((a, b) => a.id - b.id)
  const m = await cacheDe(ctx.motor).matriz([{ lat: dto.deposito.lat, lng: dto.deposito.lng }, ...ds.map((d) => ({ lat: d.lat!, lng: d.lng! }))])
  // Si OSRM no respondió, la matriz (o parte) es la estimación por distancia: sale marcada (la web lo dice
  // y la vuelve a pedir) y no dice 'osrm'.
  if (m.estimada) return { nodos: ds.map((d) => d.id), duracion: m.duracion, distancia: m.distancia, motor: 'distancia', estimada: true }
  return { nodos: ds.map((d) => d.id), duracion: m.duracion, distancia: m.distancia, motor: ctx.motor.nombre }
}

export function contextoDelPlan(dto: PlanDia, matriz: MatrizPlan, jornadas: JornadaDia[] = dto.jornadas): ContextoEvaluacion {
  return contextoEvaluacion(jornadas, dto.destinos, matriz, dto.parametros)
}

export function evaluar(dto: PlanDia, matriz: MatrizPlan, asignacion: AsignacionJornada[], jornadas?: JornadaDia[]): Map<number, JornadaPlan> {
  return evaluarAsignacionDia(contextoDelPlan(dto, matriz, jornadas), asignacion)
}
