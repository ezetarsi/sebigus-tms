/**
 * Del plan del día al ProblemaRuteo del optimizador, según lo que pidió el analista:
 *
 *  - completar:   lo que ya está asignado queda donde está (jornada, vuelta y orden relativo) y se
 *                 suman los pendientes.
 *  - reoptimizar: sólo se respeta lo que el analista fijó; todo lo demás se puede mover.
 *  - menos:       como reoptimizar, pero los camiones no se dan por citados: el sugerido trata de
 *                 dejar alguno sin usar.
 *  - orden:       mismas paradas en cada vuelta, mejor orden (respeta el orden fijado).
 *
 * Paradas = destinos (sus remitos sumados); atención = la del destino o la estimada; ventanas y
 * requisitos del destino. Puro: sin base ni red.
 */
import type { AsignacionManual, ParadaOpt, ProblemaRuteo } from '../../shared/optimizador/tipos'
import { destinosAsignados, indiceNodos, paradaOpt } from '../../shared/planes/armar'
import type { AsignacionJornada, ItemAsignacion, MatrizPlan, ModoSugerir, PlanDia } from '../../shared/planes/tipos'

export type EntradaProblema = {
  dto: PlanDia
  matriz: MatrizPlan
  /** La asignación de partida (la que se ve en pantalla o la guardada). */
  asignacion: AsignacionJornada[]
  modo: ModoSugerir
  jornadaIds?: number[]
  /** Pendientes a considerar (por defecto todos los que tienen punto). */
  destinoIds?: number[]
  tiempoLimiteMs: number
  semilla?: number
}

export type ProblemaArmado = {
  problema: ProblemaRuteo
  inicial: AsignacionManual[]
  /** Jornadas que entran en el sugerido (las demás quedan como están). */
  jornadas: Set<number>
  /** Destinos pendientes que se ofrecieron al optimizador. */
  pendientes: number[]
  /** Cómo estaba cada destino asignado (para conservar fija/ordenFijo al aplicar). */
  items: Map<number, ItemAsignacion>
}

export const OBJETIVO = {
  /** Dejar un destino sin asignar cuesta como ~7 días de un camión: se asigna todo lo que entre. */
  penalidadSinAsignar: 5_000_000,
  /** Desempate por kilómetro. */
  pesoKm: 150,
  pesoBalance: 0,
  /**
   * Desempate por minuto pago (~1,5 % de lo que cuesta un minuto de camión): con la misma plata, termina antes. Así no
   * deja un camión horas esperando una ventana en la puerta cuando puede hacer antes las entregas de al lado.
   */
  pesoMinuto: 20,
}

export function armarProblema(e: EntradaProblema): ProblemaArmado {
  const { dto, matriz, modo } = e
  const nodos = indiceNodos(matriz)
  const porId = new Map(dto.destinos.map((d) => [d.id, d]))
  const incluidas = new Set((e.jornadaIds?.length ? e.jornadaIds : dto.jornadas.map((j) => j.id)).filter((id) => dto.jornadas.some((j) => j.id === id)))
  const items = new Map<number, ItemAsignacion>()
  const paradas: ParadaOpt[] = []
  const inicial: AsignacionManual[] = []

  for (const a of e.asignacion) {
    if (!incluidas.has(a.jornadaId)) continue
    const jid = String(a.jornadaId)
    const vueltas: string[][] = []
    a.vueltas
      .filter((v) => v.length)
      .forEach((v, vi) => {
        const lista: string[] = []
        v.forEach((it, oi) => {
          const d = porId.get(it.destinoId)
          const nodo = nodos.get(it.destinoId)
          if (!d || nodo == null || d.remitos === 0) return
          items.set(it.destinoId, it)
          let fij: Partial<Pick<ParadaOpt, 'fijaJornada' | 'fijaVuelta' | 'fijaOrden'>> = {}
          if (modo === 'completar') fij = { fijaJornada: jid, fijaVuelta: vi + 1, fijaOrden: oi + 1 }
          else if (modo === 'orden') fij = { fijaJornada: jid, fijaVuelta: vi + 1, ...(it.ordenFijo ? { fijaOrden: oi + 1 } : {}) }
          else if (it.ordenFijo) fij = { fijaJornada: jid, fijaVuelta: vi + 1, fijaOrden: oi + 1 }
          else if (it.fija) fij = { fijaJornada: jid }
          paradas.push(paradaOpt(d, nodo, fij))
          lista.push(String(d.id))
        })
        vueltas.push(lista)
      })
    inicial.push({ jornadaId: jid, vueltas })
  }

  // Lo asignado a camiones que no entran en el sugerido no se toca ni se ofrece.
  const asignados = destinosAsignados(e.asignacion)
  const filtro = e.destinoIds ? new Set(e.destinoIds) : null
  const pendientes: number[] = []
  if (modo !== 'orden') {
    for (const d of dto.destinos) {
      if (asignados.has(d.id) || d.remitos === 0) continue
      if (filtro && !filtro.has(d.id)) continue
      const nodo = nodos.get(d.id)
      if (nodo == null) continue
      paradas.push(paradaOpt(d, nodo))
      pendientes.push(d.id)
    }
  }

  const jornadas = dto.jornadas
    .filter((j) => incluidas.has(j.id))
    .map((j) => ({ ...j.opt, citada: modo === 'menos' ? false : true }))

  return {
    problema: {
      jornadas,
      paradas,
      matriz: { duracion: matriz.duracion, distancia: matriz.distancia },
      trafico: dto.parametros.trafico,
      objetivo: { ...OBJETIVO },
      tiempoLimiteMs: e.tiempoLimiteMs,
      semilla: e.semilla ?? 20261005,
    },
    inicial,
    jornadas: incluidas,
    pendientes,
    items,
  }
}
