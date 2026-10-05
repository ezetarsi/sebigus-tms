/**
 * Optimizador de rutas: `optimizar` (el "Sugerir" del planificador: completa u optimiza respetando lo
 * fijado) y `optimizarOrden` (el "Optimizar orden" del modo manual: mejor orden de una jornada sin
 * cambiar qué lleva). El algoritmo está en alns.ts y el modelo rápido en modelo.ts; todo lo que
 * se devuelve sale de `evaluarJornada` (un solo modelo de costos). Ver docs/optimizador.md.
 */
import { resolver } from './alns'
import { barajar, crearAzar } from './azar'
import { costoObjetivo, evaluarJornada } from './evaluar'
import { compilar, nuevaRuta, simVacia, simularCompleto, type Modelo } from './modelo'
import type { AsignacionManual, JornadaOpt, JornadaPlan, ProblemaRuteo, SolucionRuteo } from './tipos'

export function factible(plan: JornadaPlan, j: JornadaOpt): boolean {
  if (plan.extraMin > j.extraMaxMin + 1e-6) return false
  if (plan.vueltas.length > j.vueltasMax) return false
  for (const v of plan.vueltas) {
    if (v.sobrecarga) return false
    for (const p of v.paradas) if (p.fueraDeVentana) return false
  }
  return !plan.avisos.some((a) => a.startsWith('El vehículo no puede'))
}

/** Por qué una parada quedó afuera, en palabras del analista. */
function motivo(m: Modelo, x: number): string {
  const p = m.problema.paradas[x]
  if (!m.J) return 'No hay jornadas para asignarla'
  const conHabilidad = m.jornadas.filter((jc) => m.puede[x * m.J + jc.idx])
  if (!conHabilidad.length) return `Ningún vehículo tiene lo que pide (${p.requiere.join(', ')})`
  const entra = conHabilidad.filter((jc) => m.bultos[x] <= jc.cap + 1e-9 && m.kg[x] <= jc.capKg + 1e-9)
  if (!entra.length) return `Lleva ${Math.round(m.bultos[x])} bultos y no entra en ningún vehículo`
  let aTiempo = false
  for (const jc of entra) {
    const sola = nuevaRuta(m, jc, [[x], ...Array.from({ length: jc.nSlots - 1 }, () => [])])
    if (sola.sim.penal <= 0) return 'No entra en ninguna jornada sin pasarse de horas, capacidad u horario'
    const llegada = sola.tSal[0][0] - m.atencion[x]
    if (!p.ventanas.length || p.ventanas.some((v) => llegada <= v.hasta)) aTiempo = true
  }
  return aTiempo ? 'Ni sola entra en las horas pagas (más la extra permitida)' : 'No se llega a tiempo a su horario de recepción'
}

export function optimizar(problema: ProblemaRuteo, inicial: AsignacionManual[] = []): SolucionRuteo {
  const t0 = Date.now()
  const m = compilar(problema)
  const { sol, iteraciones } = resolver(m, inicial, t0)
  const planes = problema.jornadas.map((j, ri) => evaluarJornada(problema, j, sol.rutas[ri].slots.map((v) => v.map((x) => problema.paradas[x]))))
  const libres = sol.libres.slice().sort((a, b) => a - b)
  const sinAsignar = libres.map((x) => ({ id: problema.paradas[x].id, motivo: motivo(m, x) }))
  return {
    jornadas: planes,
    sinAsignar,
    costoTotal: planes.reduce((s, x) => s + x.costo.total, 0),
    objetivo: costoObjetivo(
      problema,
      planes,
      libres.map((x) => problema.paradas[x]),
    ),
    iteraciones,
    ms: Date.now() - t0,
  }
}

// ─── Optimizar orden (una jornada, sin cambiar qué lleva cada vuelta) ───────────────────────────

/**
 * Mejor orden de las paradas de UNA jornada sin cambiar qué paradas lleva ni en qué vuelta va cada
 * una (botón "Optimizar orden" del modo manual). Respeta `fijaOrden` (las que lo tienen quedan en ese
 * orden relativo). Vueltas de hasta 8 paradas: todas las permutaciones; más largas: 2-opt + or-opt
 * desde varios arranques. Si el plan viola algo (es manual), minimiza también las violaciones.
 */
export function optimizarOrden(problema: ProblemaRuteo, asignacion: AsignacionManual): AsignacionManual {
  const ji = problema.jornadas.findIndex((x) => x.id === asignacion.jornadaId)
  if (ji < 0) return asignacion
  const m = compilar(problema)
  const jc = m.jornadas[ji]
  const porId = new Map(problema.paradas.map((p, i) => [p.id, i]))
  const vistas = new Set<number>()
  const slots = asignacion.vueltas.map((v) =>
    v
      .map((id) => porId.get(id))
      .filter((x): x is number => x != null && !vistas.has(x))
      .map((x) => (vistas.add(x), x)),
  )
  const orden = new Float64Array(m.n).fill(NaN)
  problema.paradas.forEach((p, x) => {
    if (p.fijaOrden != null && Number.isFinite(p.fijaOrden)) orden[x] = p.fijaOrden
  })
  const tmp = simVacia()
  const valor = (ss: number[][]) => {
    simularCompleto(m, jc, ss, tmp, null)
    return tmp.obj + tmp.forma
  }
  const azar = crearAzar(problema.semilla)
  // Si el plan trae las de orden fijo desordenadas, primero se acomodan entre ellas.
  for (const seq of slots) ordenarFijas(seq, orden)
  for (let pasada = 0; pasada < 2; pasada++) {
    for (let s = 0; s < slots.length; s++) {
      const seq = slots[s]
      if (seq.length < 2) continue
      slots[s] = seq.length <= 8 ? exhaustivo(slots, s, orden, valor) : busquedaLocal(slots, s, orden, valor, azar)
    }
  }
  return { jornadaId: asignacion.jornadaId, vueltas: slots.map((v) => v.map((x) => problema.paradas[x].id)) }
}

/** Las de orden fijo, en su orden, en los mismos lugares que ocupan. */
function ordenarFijas(seq: number[], orden: Float64Array): number[] {
  const lugares: number[] = []
  seq.forEach((x, i) => !Number.isNaN(orden[x]) && lugares.push(i))
  const fijas = lugares.map((i) => seq[i]).sort((a, b) => orden[a] - orden[b] || a - b)
  lugares.forEach((i, k) => (seq[i] = fijas[k]))
  return seq
}

/** Todas las permutaciones de la vuelta s (con las de orden fijo en su orden). */
function exhaustivo(slots: number[][], s: number, orden: Float64Array, valor: (ss: number[][]) => number): number[] {
  const seq = slots[s]
  const L = seq.length
  const prueba = slots.slice()
  let mejor = seq.slice()
  prueba[s] = mejor
  let mejorV = valor(prueba)
  const perm: number[] = []
  const usado = new Uint8Array(L)
  const recorrer = (ultimoOrden: number) => {
    if (perm.length === L) {
      prueba[s] = perm
      const v = valor(prueba)
      if (v < mejorV - 1e-9) {
        mejorV = v
        mejor = perm.slice()
      }
      return
    }
    for (let i = 0; i < L; i++) {
      if (usado[i]) continue
      const o = orden[seq[i]]
      if (!Number.isNaN(o) && o < ultimoOrden) continue
      usado[i] = 1
      perm.push(seq[i])
      recorrer(Number.isNaN(o) ? ultimoOrden : o)
      perm.pop()
      usado[i] = 0
    }
  }
  recorrer(-Infinity)
  return mejor
}

/** 2-opt + or-opt desde el orden actual y desde cuatro arranques al azar (con semilla). */
function busquedaLocal(slots: number[][], s: number, orden: Float64Array, valor: (ss: number[][]) => number, azar: () => number): number[] {
  const fija = (x: number) => !Number.isNaN(orden[x])
  const prueba = slots.slice()
  const v = (seq: number[]) => {
    prueba[s] = seq
    return valor(prueba)
  }
  const mejorar = (inicio: number[]): [number[], number] => {
    let seq = inicio
    let actual = v(seq)
    for (let guarda = 0; guarda < 500; guarda++) {
      let cambio: number[] | null = null
      const L = seq.length
      for (let a = 0; a < L - 1 && !cambio; a++) {
        let fijos = fija(seq[a]) ? 1 : 0
        for (let b = a + 1; b < L; b++) {
          if (fija(seq[b])) fijos++
          if (fijos >= 2) break
          const cand = seq.slice(0, a).concat(seq.slice(a, b + 1).reverse(), seq.slice(b + 1))
          const cv = v(cand)
          if (cv < actual - 1e-9) {
            cambio = cand
            actual = cv
            break
          }
        }
      }
      for (let len = 1; len <= 3 && !cambio; len++) {
        for (let i = 0; i + len <= L && !cambio; i++) {
          if (seq.slice(i, i + len).some(fija)) continue
          const tramo = seq.slice(i, i + len)
          const resto = seq.slice(0, i).concat(seq.slice(i + len))
          for (let p = 0; p <= resto.length; p++) {
            if (p === i) continue
            const cand = resto.slice(0, p).concat(tramo, resto.slice(p))
            const cv = v(cand)
            if (cv < actual - 1e-9) {
              cambio = cand
              actual = cv
              break
            }
          }
        }
      }
      if (!cambio) break
      seq = cambio
    }
    return [seq, actual]
  }
  let [mejor, mejorV] = mejorar(slots[s].slice())
  for (let k = 0; k < 4; k++) {
    // Arranque al azar, con las de orden fijo reacomodadas en orden en sus lugares.
    const [cand, cv] = mejorar(ordenarFijas(barajar(azar, slots[s].slice()), orden))
    if (cv < mejorV - 1e-9) {
      mejor = cand
      mejorV = cv
    }
  }
  return mejor
}

