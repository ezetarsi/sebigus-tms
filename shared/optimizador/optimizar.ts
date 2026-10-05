/**
 * Optimizador (versión inicial): inserción más barata factible, respetando lo fijado.
 * La reemplaza el ALNS (ver SPEC §4) con la MISMA firma.
 */
import { costoObjetivo, evaluarJornada } from './evaluar'
import type { AsignacionManual, JornadaOpt, JornadaPlan, ParadaOpt, ProblemaRuteo, SolucionRuteo } from './tipos'

export function factible(plan: JornadaPlan, j: JornadaOpt): boolean {
  if (plan.extraMin > j.extraMaxMin + 1e-6) return false
  if (plan.vueltas.length > j.vueltasMax) return false
  for (const v of plan.vueltas) {
    if (v.sobrecarga) return false
    for (const p of v.paradas) if (p.fueraDeVentana) return false
  }
  return !plan.avisos.some((a) => a.startsWith('El vehículo no puede'))
}

/**
 * Mejor orden de las paradas de UNA jornada sin cambiar qué paradas lleva ni en qué vuelta va cada
 * una (botón "Optimizar orden" del modo manual). Respeta `fijaOrden`. Versión inicial: 2-opt sobre
 * el costo de evaluarJornada; el ALNS la reemplaza con la misma firma.
 */
export function optimizarOrden(problema: ProblemaRuteo, asignacion: AsignacionManual): AsignacionManual {
  const j = problema.jornadas.find((x) => x.id === asignacion.jornadaId)
  if (!j) return asignacion
  const porId = new Map(problema.paradas.map((p) => [p.id, p]))
  const vueltas = asignacion.vueltas.map((v) => v.map((id) => porId.get(id)).filter((p): p is ParadaOpt => !!p))
  const costo = (vs: ParadaOpt[][]) => {
    const plan = evaluarJornada(problema, j, vs)
    const penal = plan.vueltas.some((v) => v.paradas.some((p) => p.fueraDeVentana)) ? problema.objetivo.penalidadSinAsignar : 0
    return plan.costo.total + (plan.metros / 1000) * Math.max(problema.objetivo.pesoKm, 1) + plan.fin * 0.01 + penal
  }
  for (let vi = 0; vi < vueltas.length; vi++) {
    let mejorCosto = costo(vueltas)
    let mejoro = true
    while (mejoro) {
      mejoro = false
      const v = vueltas[vi]
      for (let a = 0; a < v.length - 1; a++) {
        for (let b = a + 1; b < v.length; b++) {
          const tramo = v.slice(a, b + 1)
          if (tramo.some((p) => p.fijaOrden != null)) continue
          const nueva = [...v.slice(0, a), ...tramo.reverse(), ...v.slice(b + 1)]
          const prueba = vueltas.map((x, k) => (k === vi ? nueva : x))
          const c = costo(prueba)
          if (c < mejorCosto - 1e-6) {
            vueltas[vi] = nueva
            mejorCosto = c
            mejoro = true
          }
        }
      }
    }
  }
  return { jornadaId: j.id, vueltas: vueltas.map((v) => v.map((p) => p.id)) }
}

export function optimizar(problema: ProblemaRuteo, inicial: AsignacionManual[] = []): SolucionRuteo {
  const t0 = Date.now()
  const porId = new Map(problema.paradas.map((p) => [p.id, p]))
  const rutas = new Map<string, ParadaOpt[][]>(problema.jornadas.map((j) => [j.id, [[]]]))
  const asignadas = new Set<string>()

  // 1) Lo fijado por el analista va primero, en su lugar.
  for (const a of inicial) {
    const r = rutas.get(a.jornadaId)
    if (!r) continue
    a.vueltas.forEach((v, vi) => {
      while (r.length <= vi) r.push([])
      for (const id of v) {
        const p = porId.get(id)
        if (p && p.fijaJornada === a.jornadaId && !asignadas.has(id)) {
          r[vi].push(p)
          asignadas.add(id)
        }
      }
    })
  }
  for (const p of problema.paradas) {
    if (asignadas.has(p.id) || !p.fijaJornada) continue
    const r = rutas.get(p.fijaJornada)
    if (!r) continue
    const vi = Math.max(0, (p.fijaVuelta ?? 1) - 1)
    while (r.length <= vi) r.push([])
    r[vi].push(p)
    asignadas.add(p.id)
  }

  // 2) El resto: las más lejanas primero (son las que más condicionan), en la posición más barata factible.
  const libres = problema.paradas
    .filter((p) => !asignadas.has(p.id))
    .sort((a, b) => problema.matriz.duracion[0][b.nodo] - problema.matriz.duracion[0][a.nodo] || b.prioridad - a.prioridad)
  const sinAsignar: { id: string; motivo: string }[] = []
  let iteraciones = 0
  const actual = new Map(problema.jornadas.map((j) => [j.id, evaluarJornada(problema, j, rutas.get(j.id)!)]))

  for (const p of libres) {
    let mejor: { j: JornadaOpt; vi: number; pos: number; delta: number; plan: JornadaPlan } | null = null
    for (const j of problema.jornadas) {
      if (p.requiere.some((h) => !j.habilidades.includes(h))) continue
      const r = rutas.get(j.id)!
      const antes = actual.get(j.id)!.costo.total + (actual.get(j.id)!.metros / 1000) * problema.objetivo.pesoKm
      const vueltasPosibles = Math.min(j.vueltasMax, r.length + 1)
      for (let vi = 0; vi < vueltasPosibles; vi++) {
        const vuelta = r[vi] ?? []
        for (let pos = 0; pos <= vuelta.length; pos++) {
          iteraciones++
          const prueba = r.map((v) => v.slice())
          while (prueba.length <= vi) prueba.push([])
          prueba[vi].splice(pos, 0, p)
          const plan = evaluarJornada(problema, j, prueba)
          if (!factible(plan, j)) continue
          const delta = plan.costo.total + (plan.metros / 1000) * problema.objetivo.pesoKm - antes
          if (!mejor || delta < mejor.delta) mejor = { j, vi, pos, delta, plan }
        }
      }
    }
    if (!mejor) {
      sinAsignar.push({ id: p.id, motivo: 'No entra en ninguna jornada sin pasarse de horas, capacidad u horario' })
      continue
    }
    const r = rutas.get(mejor.j.id)!
    while (r.length <= mejor.vi) r.push([])
    r[mejor.vi].splice(mejor.pos, 0, p)
    actual.set(mejor.j.id, mejor.plan)
  }

  const planes = problema.jornadas.map((j) => actual.get(j.id)!)
  return {
    jornadas: planes,
    sinAsignar,
    costoTotal: planes.reduce((s, x) => s + x.costo.total, 0),
    objetivo: costoObjetivo(problema, planes, sinAsignar.map((s) => porId.get(s.id)!)),
    iteraciones,
    ms: Date.now() - t0,
  }
}
