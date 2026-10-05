/**
 * Piezas puras del planificador que usan igual el servidor y la web: de los datos del plan a lo que
 * entiende el optimizador (ParadaOpt), la evaluación de una asignación completa con evaluarJornada y
 * el resumen de los números del día. Así lo que ve el analista en vivo y lo que guarda el servidor
 * salen de la misma cuenta.
 */
import { evaluarJornada } from '../optimizador/evaluar'
import type { JornadaPlan, ParadaOpt } from '../optimizador/tipos'
import type { AsignacionJornada, DestinoPlan, ItemAsignacion, JornadaDia, MatrizPlan, ParadaDia, ParametrosPlan, ResumenPlan } from './tipos'

/** destinoId → nodo de la matriz (1..n). */
export function indiceNodos(matriz: Pick<MatrizPlan, 'nodos'>): Map<number, number> {
  return new Map(matriz.nodos.map((d, i) => [d, i + 1]))
}

/** Un destino como parada del optimizador. El id es el del destino (en texto). */
export function paradaOpt(d: DestinoPlan, nodo: number, fijacion: Partial<Pick<ParadaOpt, 'fijaJornada' | 'fijaVuelta' | 'fijaOrden'>> = {}): ParadaOpt {
  return {
    id: String(d.id),
    nodo,
    bultos: d.bultos,
    kg: d.kg || undefined,
    atencionMin: d.atencionMin,
    ventanas: d.ventanas,
    requiere: d.requiere,
    prioridad: d.prioridad,
    ...fijacion,
  }
}

/** Clave del recorrido de una vuelta (para no volver a pedir el dibujo por calle de lo mismo). */
export function claveVuelta(destinoIds: number[], vuelve: boolean): string {
  return `${vuelve ? 'v' : 'f'}:${destinoIds.join(',')}`
}

/** ¿Esta vuelta vuelve al depósito? Todas menos la última, salvo que el camión termine en el depósito. */
export function vuelveAlDeposito(j: Pick<JornadaDia, 'finModo'>, indice: number, totalConParadas: number): boolean {
  return indice < totalConParadas - 1 || j.finModo === 'deposito'
}

/** Vueltas con paradas (las vacías no cuentan para nada). */
export function vueltasConParadas<T>(vueltas: T[][]): T[][] {
  return vueltas.filter((v) => v.length > 0)
}

export type ContextoEvaluacion = {
  jornadas: JornadaDia[]
  destinos: Map<number, DestinoPlan>
  nodos: Map<number, number>
  matriz: Pick<MatrizPlan, 'duracion' | 'distancia'>
  parametros: Pick<ParametrosPlan, 'trafico'>
}

export function contextoEvaluacion(jornadas: JornadaDia[], destinos: DestinoPlan[], matriz: MatrizPlan, parametros: Pick<ParametrosPlan, 'trafico'>): ContextoEvaluacion {
  return { jornadas, destinos: new Map(destinos.map((d) => [d.id, d])), nodos: indiceNodos(matriz), matriz, parametros }
}

/**
 * Evalúa una jornada con las vueltas dadas (destinos en orden). Los destinos que no están en la
 * matriz (todavía sin punto) se saltean.
 */
export function evaluarJornadaDia(cx: ContextoEvaluacion, j: JornadaDia, vueltas: ItemAsignacion[][]): JornadaPlan {
  const paradas = vueltas.map((v) =>
    v.flatMap((it) => {
      const d = cx.destinos.get(it.destinoId)
      const nodo = cx.nodos.get(it.destinoId)
      return d && nodo != null ? [paradaOpt(d, nodo)] : []
    }),
  )
  return evaluarJornada({ matriz: cx.matriz, trafico: cx.parametros.trafico }, j.opt, paradas)
}

/** Evalúa todas las jornadas de una asignación. */
export function evaluarAsignacionDia(cx: ContextoEvaluacion, asignacion: AsignacionJornada[]): Map<number, JornadaPlan> {
  const porJornada = new Map(asignacion.map((a) => [a.jornadaId, a.vueltas]))
  const salida = new Map<number, JornadaPlan>()
  for (const j of cx.jornadas) salida.set(j.id, evaluarJornadaDia(cx, j, porJornada.get(j.id) ?? []))
  return salida
}

/**
 * Los números del día a partir de los planes de cada jornada. Horas pagas = las 8 h (o las que
 * tenga la jornada) más la extra que se paga, de cada camión usado.
 */
export function resumir(planes: Iterable<JornadaPlan>, sinAsignar: number, pagasDe: (jornadaId: string) => number): ResumenPlan {
  const r: ResumenPlan = { camiones: 0, paradas: 0, bultos: 0, metros: 0, pagoMin: 0, extraMin: 0, extraPagaMin: 0, costo: 0, productividad: 0, sinAsignar }
  let productivo = 0
  let base = 0
  for (const p of planes) {
    r.costo += p.costo.total
    if (!p.paradas) continue
    const pagas = pagasDe(p.jornadaId)
    r.camiones++
    r.paradas += p.paradas
    r.bultos += p.bultos
    r.metros += p.metros
    r.pagoMin += pagas + p.extraPagaMin
    r.extraMin += p.extraMin
    r.extraPagaMin += p.extraPagaMin
    const pagado = Math.max(p.pagoMin, pagas)
    productivo += p.productividad * pagado
    base += pagado
  }
  r.productividad = base > 0 ? productivo / base : 0
  return r
}

/** Destinos asignados en una asignación. */
export function destinosAsignados(asignacion: AsignacionJornada[]): Set<number> {
  const s = new Set<number>()
  for (const a of asignacion) for (const v of a.vueltas) for (const it of v) s.add(it.destinoId)
  return s
}

/** Asignación sin vueltas vacías ni destinos repetidos (gana la primera aparición). */
export function normalizarAsignacion(asignacion: AsignacionJornada[]): AsignacionJornada[] {
  const vistos = new Set<number>()
  return asignacion.map((a) => ({
    jornadaId: a.jornadaId,
    vueltas: a.vueltas
      .map((v) =>
        v.filter((it) => {
          if (vistos.has(it.destinoId)) return false
          vistos.add(it.destinoId)
          return true
        }),
      )
      .filter((v) => v.length > 0),
  }))
}

/** La asignación guardada (de las paradas), una entrada por jornada en el orden del plan. */
export function asignacionDeParadas(jornadas: Pick<JornadaDia, 'id'>[], paradas: ParadaDia[]): AsignacionJornada[] {
  return jornadas.map((j) => {
    const vueltas: ItemAsignacion[][] = []
    const propias = paradas.filter((p) => p.jornadaId === j.id).sort((a, b) => a.vuelta - b.vuelta || a.orden - b.orden)
    let numero = 0
    let actual: ItemAsignacion[] | null = null
    for (const p of propias) {
      if (p.vuelta !== numero) {
        numero = p.vuelta
        actual = []
        vueltas.push(actual)
      }
      actual!.push({ destinoId: p.destinoId, fija: p.fija, ordenFijo: p.ordenFijo })
    }
    return { jornadaId: j.id, vueltas }
  })
}
