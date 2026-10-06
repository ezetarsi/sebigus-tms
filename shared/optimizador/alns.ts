/**
 * ALNS (búsqueda adaptativa de vecindario grande) para el ruteo de Sebigus. Ver docs/optimizador.md.
 *
 *  1. Base: lo fijado por el analista en su lugar (y, si vino un plan inicial, sus paradas libres
 *     como punto de partida).
 *  2. Construcción: el mejor de regret-3, inserción en orden (las más lejanas primero, como la
 *     versión inicial) y el plan inicial completado. Se pule con búsqueda local.
 *  3. Iteraciones: destruir (azar, peores, relacionadas, vuelta, jornada, cluster) + reparar
 *     (greedy, greedy con ruido, regret-2, regret-3, en orden al azar), 2-opt/or-opt en las rutas
 *     tocadas, aceptación por recocido simulado y pesos adaptativos de los operadores. Cada nuevo
 *     mejor se pule con relocate, swap, 2-opt* y permutación de vueltas.
 *
 * Todo lo que es azar sale de la semilla; el enfriamiento se mide en iteraciones (ver tipos.ts).
 */
import { barajar, crearAzar, entero } from './azar'
import { INSERTAR, QUITAR, REEMPLAZAR, noEmpeora, nuevaRuta, probarCambio, probarSlots, simVacia, simularCompleto, slotsConCambio, type Modelo, type Ruta, type Sim } from './modelo'
import type { AsignacionManual } from './tipos'

export type Sol = { rutas: Ruta[]; libres: number[] }

type Ctx = {
  m: Modelo
  azar: () => number
  tmp: Sim
  tmp2: Sim
  /** Resultado de mejorInsercion: dónde y cuánto cambian el objetivo y la forma. */
  slot: number
  pos: number
  insObj: number
  insForma: number
  /** Resultado de deltaUna/deltaDos. */
  dObj: number
  dForma: number
  /** Jornada en la que no se puede insertar (la que se está intentando cerrar), o -1. */
  prohibida: number
  /** Arreglos chicos para elegir las posiciones de menos rodeo. */
  rodeos: Float64Array
  posiciones: Int32Array
  /** Date.now() en que hay que cortar. */
  fin: number
  /** Dónde está cada parada (lo llena ubicar). */
  rutaDe: Int32Array
  slotDe: Int32Array
  posDe: Int32Array
}

type Valor = { obj: number; forma: number; total: number }

const EPS = 1e-6
/** Cuántas posiciones por vuelta se simulan al insertar una parada sin ventanas (las de menos rodeo). */
const POSICIONES = 5

function clonar(s: Sol): Sol {
  return { rutas: s.rutas.slice(), libres: s.libres.slice() }
}

/** Balance entre jornadas (como costoObjetivo), con hasta dos rutas reemplazadas por otras simulaciones. */
function balanceCon(m: Modelo, rutas: Ruta[], a: number, sa: Sim | null, b: number, sb: Sim | null): number {
  if (m.pesoBalance <= 0) return 0
  let n = 0
  let suma = 0
  for (let i = 0; i < rutas.length; i++) {
    const s = i === a && sa ? sa : i === b && sb ? sb : rutas[i].sim
    if (s.usada) {
      n++
      suma += s.pagoMin
    }
  }
  if (n < 2) return 0
  const media = suma / n
  let v = 0
  for (let i = 0; i < rutas.length; i++) {
    const s = i === a && sa ? sa : i === b && sb ? sb : rutas[i].sim
    if (s.usada) v += (s.pagoMin - media) ** 2
  }
  return m.pesoBalance * Math.sqrt(v / n)
}

export function valorar(m: Modelo, sol: Sol): Valor {
  let obj = 0
  let forma = 0
  for (const r of sol.rutas) {
    obj += r.sim.obj
    forma += r.sim.forma
  }
  for (const x of sol.libres) obj += m.P * m.prioridad[x]
  obj += balanceCon(m, sol.rutas, -1, null, -1, null)
  return { obj, forma, total: obj + forma }
}

function mejorQue(a: Valor, b: Valor): boolean {
  const tol = EPS * Math.max(1, Math.abs(b.obj)) * 1e-3
  if (a.obj < b.obj - tol) return true
  if (a.obj > b.obj + tol) return false
  return a.forma < b.forma - EPS
}

/** Cuánto cambian objetivo y forma si la ruta ri pasa a tener la simulación `s` (deja dObj/dForma en c). */
function deltaUna(c: Ctx, sol: Sol, ri: number, s: Sim): number {
  const r = sol.rutas[ri]
  c.dObj = s.obj - r.sim.obj
  c.dForma = s.forma - r.sim.forma
  if (c.m.pesoBalance > 0) c.dObj += balanceCon(c.m, sol.rutas, ri, s, -1, null) - balanceCon(c.m, sol.rutas, -1, null, -1, null)
  return c.dObj + c.dForma
}

function deltaDos(c: Ctx, sol: Sol, ri: number, si: Sim, rj: number, sj: Sim): number {
  const a = sol.rutas[ri]
  const b = sol.rutas[rj]
  c.dObj = si.obj - a.sim.obj + sj.obj - b.sim.obj
  c.dForma = si.forma - a.sim.forma + sj.forma - b.sim.forma
  if (c.m.pesoBalance > 0) c.dObj += balanceCon(c.m, sol.rutas, ri, si, rj, sj) - balanceCon(c.m, sol.rutas, -1, null, -1, null)
  return c.dObj + c.dForma
}

/**
 * La búsqueda local acepta un cambio sólo si baja el objetivo de verdad, o si lo deja igual y
 * mejora el desempate: así pulir nunca empeora el costo.
 */
function esMejora(dObj: number, dForma: number): boolean {
  return dObj < -EPS || (dObj <= EPS && dForma < -EPS)
}

function ubicar(c: Ctx, sol: Sol): void {
  c.rutaDe.fill(-1)
  sol.rutas.forEach((r, ri) => {
    r.slots.forEach((seq, s) => {
      for (let k = 0; k < seq.length; k++) {
        const x = seq[k]
        c.rutaDe[x] = ri
        c.slotDe[x] = s
        c.posDe[x] = k
      }
    })
  })
}

function cambiarRuta(c: Ctx, sol: Sol, ri: number, slots: number[][]): void {
  sol.rutas[ri] = nuevaRuta(c.m, sol.rutas[ri].jc, slots)
}

// ─── Inserción ─────────────────────────────────────────────────────────────────────────────────

/**
 * Mejor posición (estricta) para la parada x en la ruta ri. Devuelve el delta (Infinity si no entra)
 * y deja slot/pos/insObj/insForma en c. Con `soloObj` decide sólo por el costo de verdad (en un
 * empate, la primera), como la versión inicial.
 */
function mejorInsercion(c: Ctx, sol: Sol, ri: number, x: number, soloObj = false): number {
  const m = c.m
  if (ri === c.prohibida) return Infinity
  const r = sol.rutas[ri]
  const jc = r.jc
  const fj = m.fijaJ[x]
  if (fj >= 0 && fj !== jc.idx) return Infinity
  if (fj < 0 && !m.puede[x * m.J + jc.idx]) return Infinity
  const bal0 = m.pesoBalance > 0 ? balanceCon(m, sol.rutas, -1, null, -1, null) : 0
  const fv = m.fijaV[x]
  const estricta = r.sim.penal <= 0
  const N = m.N
  const nx = m.nodo[x]
  // Sin ventanas en juego, sólo se simulan las posiciones con menos rodeo en calle libre.
  const filtrar = !soloObj && m.ventanas[x].length === 0
  let mejor = Infinity
  const S = r.slots.length
  for (let s = 0; s < S; s++) {
    if (fv >= 0 && s !== fv) continue
    const seq = r.slots[s]
    const len = seq.length
    // Dos slots vacíos seguidos dan la misma secuencia: basta probar el primero.
    if (len === 0 && fv < 0 && s > 0 && r.slots[s - 1].length === 0) continue
    if (estricta && (r.bultos[s] + m.bultos[x] > jc.cap + 1e-9 || r.kg[s] + m.kg[x] > jc.capKg + 1e-9)) continue
    let k = len + 1
    if (filtrar && len >= POSICIONES) {
      let conVentanas = false
      for (let i = 0; i < len; i++) if (m.ventanas[seq[i]].length) conVentanas = true
      if (!conVentanas) {
        const vuelveAlFinal = s < Math.max(r.ultimo, s) || jc.vuelve
        k = 0
        for (let p = 0; p <= len; p++) {
          const a = p === 0 ? 0 : m.nodo[seq[p - 1]]
          let rodeo = m.durMin[a * N + nx]
          if (p < len) {
            const b = m.nodo[seq[p]]
            rodeo += m.durMin[nx * N + b] - m.durMin[a * N + b]
          } else if (vuelveAlFinal) rodeo += m.durMin[nx * N] - m.durMin[a * N]
          // Las POSICIONES de menor rodeo (inserción ordenada en un arreglo chico).
          let i = Math.min(k, POSICIONES - 1)
          if (k < POSICIONES) k++
          else if (rodeo >= c.rodeos[POSICIONES - 1]) continue
          while (i > 0 && c.rodeos[i - 1] > rodeo) {
            c.rodeos[i] = c.rodeos[i - 1]
            c.posiciones[i] = c.posiciones[i - 1]
            i--
          }
          c.rodeos[i] = rodeo
          c.posiciones[i] = p
        }
      }
    }
    for (let i = 0; i < k; i++) {
      const p = k === len + 1 ? i : c.posiciones[i]
      if (!probarCambio(m, r, s, INSERTAR, p, x, null, c.tmp)) continue
      let dObj = c.tmp.obj - r.sim.obj
      if (m.pesoBalance > 0) dObj += balanceCon(m, sol.rutas, ri, c.tmp, -1, null) - bal0
      const dForma = c.tmp.forma - r.sim.forma
      const d = soloObj ? dObj : dObj + dForma
      if (d < mejor || (d === mejor && c.slot === s && p < c.pos)) {
        mejor = d
        c.slot = s
        c.pos = p
        c.insObj = dObj
        c.insForma = dForma
      }
    }
  }
  return mejor
}


function insertar(c: Ctx, sol: Sol, ri: number, x: number, s: number, p: number): void {
  cambiarRuta(c, sol, ri, slotsConCambio(sol.rutas[ri], s, INSERTAR, p, x, null))
}

/** Una parada fijada a una jornada: en su mejor lugar, y si no entra sin violar nada, donde menos penalice. */
function insertarFija(c: Ctx, sol: Sol, x: number): void {
  const m = c.m
  const ri = m.fijaJ[x]
  if (mejorInsercion(c, sol, ri, x) < Infinity) {
    insertar(c, sol, ri, x, c.slot, c.pos)
    return
  }
  const r = sol.rutas[ri]
  const fv = m.fijaV[x]
  let mejor = Infinity
  let ms = fv >= 0 ? fv : 0
  let mp = 0
  for (let s = 0; s < r.slots.length; s++) {
    if (fv >= 0 && s !== fv) continue
    for (let p = 0; p <= r.slots[s].length; p++) {
      simularCompleto(m, r.jc, slotsConCambio(r, s, INSERTAR, p, x, null), c.tmp, null)
      const v = c.tmp.obj + c.tmp.forma
      if (v < mejor) {
        mejor = v
        ms = s
        mp = p
      }
    }
  }
  insertar(c, sol, ri, x, ms, mp)
}

/** Inserta en el orden dado, cada una en su mejor lugar (con `soloObj`, exactamente lo que hacía la versión inicial). */
function insertarEnOrden(c: Ctx, sol: Sol, xs: number[], soloObj = false): void {
  for (const x of xs) {
    let mejor = Infinity
    let mr = -1
    let ms = 0
    let mp = 0
    for (let ri = 0; ri < sol.rutas.length; ri++) {
      const d = mejorInsercion(c, sol, ri, x, soloObj)
      if (d < mejor) {
        mejor = d
        mr = ri
        ms = c.slot
        mp = c.pos
      }
    }
    if (mr >= 0 && mejor < c.m.P * c.m.prioridad[x]) insertar(c, sol, mr, x, ms, mp)
    else sol.libres.push(x)
  }
}

/** Inserción por arrepentimiento (k = 1 es greedy: la más barata primero). */
function regret(c: Ctx, sol: Sol, pend: number[], k: number, ruido: number): void {
  const m = c.m
  const R = sol.rutas.length
  const q = pend.length
  if (!q) return
  if (!R) {
    sol.libres.push(...pend)
    return
  }
  const d = new Float64Array(q * R)
  const sl = new Int32Array(q * R)
  const po = new Int32Array(q * R)
  const calc = (i: number, r: number) => {
    let v = mejorInsercion(c, sol, r, pend[i])
    if (ruido > 0 && v > 0 && v < Infinity) v *= 1 + ruido * (2 * c.azar() - 1)
    d[i * R + r] = v
    sl[i * R + r] = c.slot
    po[i * R + r] = c.pos
  }
  for (let i = 0; i < q; i++) for (let r = 0; r < R; r++) calc(i, r)
  const vivo = new Uint8Array(q).fill(1)
  let quedan = q
  while (quedan > 0) {
    let elegido = -1
    let eReg = -Infinity
    let eC0 = Infinity
    let eR = -1
    for (let i = 0; i < q; i++) {
      if (!vivo[i]) continue
      let c0 = Infinity
      let c1 = Infinity
      let c2 = Infinity
      let r0 = -1
      for (let r = 0; r < R; r++) {
        const v = d[i * R + r]
        if (v < c0) {
          c2 = c1
          c1 = c0
          c0 = v
          r0 = r
        } else if (v < c1) {
          c2 = c1
          c1 = v
        } else if (v < c2) c2 = v
      }
      const grande = m.P * m.prioridad[pend[i]]
      if (c0 === Infinity || c0 >= grande) {
        vivo[i] = 0
        quedan--
        sol.libres.push(pend[i])
        continue
      }
      if (k <= 1) {
        if (c0 < eC0) {
          elegido = i
          eC0 = c0
          eR = r0
        }
        continue
      }
      let reg = Math.min(c1, grande) - c0
      if (k >= 3) reg += Math.min(c2, grande) - c0
      if (reg > eReg + EPS || (reg >= eReg - EPS && c0 < eC0)) {
        elegido = i
        eReg = reg
        eC0 = c0
        eR = r0
      }
    }
    if (elegido < 0) break
    insertar(c, sol, eR, pend[elegido], sl[elegido * R + eR], po[elegido * R + eR])
    vivo[elegido] = 0
    quedan--
    for (let i = 0; i < q; i++) if (vivo[i]) calc(i, eR)
  }
}

// 0 = greedy (la más barata primero)
const GREEDY_RUIDO = 1
const REGRET2 = 2
const REGRET3 = 3
const AL_AZAR = 4
const REPARACIONES = ['greedy', 'greedy con ruido', 'regret-2', 'regret-3', 'en orden al azar']

function reparar(c: Ctx, sol: Sol, pend: number[], modo: number): void {
  const m = c.m
  const todas = pend.concat(sol.libres)
  sol.libres = []
  const libres: number[] = []
  for (const x of todas) {
    if (m.fijaJ[x] >= 0) insertarFija(c, sol, x)
    else libres.push(x)
  }
  if (modo === AL_AZAR) insertarEnOrden(c, sol, barajar(c.azar, libres))
  else regret(c, sol, libres, modo === REGRET3 ? 3 : modo === REGRET2 ? 2 : 1, modo === GREEDY_RUIDO ? 0.2 : 0)
}

// ─── Destrucción ───────────────────────────────────────────────────────────────────────────────

/** Paradas que se pueden sacar: asignadas y sin orden fijo. */
function removibles(c: Ctx, sol: Sol): number[] {
  const xs: number[] = []
  for (const r of sol.rutas) for (const seq of r.slots) for (const x of seq) if (Number.isNaN(c.m.fijaO[x])) xs.push(x)
  return xs.sort((a, b) => a - b)
}

function quitar(c: Ctx, sol: Sol, xs: number[]): void {
  if (!xs.length) return
  const fuera = new Uint8Array(c.m.n)
  for (const x of xs) fuera[x] = 1
  sol.rutas.forEach((r, ri) => {
    let toca = false
    for (const seq of r.slots) for (const x of seq) if (fuera[x]) toca = true
    if (toca) cambiarRuta(c, sol, ri, r.slots.map((seq) => seq.filter((x) => !fuera[x])))
  })
}

function elegirConSesgo(c: Ctx, lista: number[], potencia: number): number {
  const i = Math.min(lista.length - 1, Math.floor(Math.pow(c.azar(), potencia) * lista.length))
  return lista.splice(i, 1)[0]
}

function quitarAzar(c: Ctx, rem: number[], q: number): number[] {
  return barajar(c.azar, rem.slice()).slice(0, q)
}

function quitarPeores(c: Ctx, sol: Sol, rem: number[], q: number): number[] {
  const m = c.m
  ubicar(c, sol)
  const ganancia = new Map<number, number>()
  for (const x of rem) {
    const r = sol.rutas[c.rutaDe[x]]
    let g = -Infinity
    if (probarCambio(m, r, c.slotDe[x], QUITAR, c.posDe[x], -1, null, c.tmp)) g = r.sim.obj + r.sim.forma - c.tmp.obj - c.tmp.forma
    ganancia.set(x, g)
  }
  const lista = rem.slice().sort((a, b) => (ganancia.get(b) ?? 0) - (ganancia.get(a) ?? 0) || a - b)
  const out: number[] = []
  while (out.length < q && lista.length) out.push(elegirConSesgo(c, lista, 4))
  return out
}

/** Relación entre paradas (Shaw): cerca en el mapa, en la hora y en el tamaño. Menor = más relacionadas. */
function relacionadas(c: Ctx, sol: Sol, rem: number[], q: number): number[] {
  const m = c.m
  const N = m.N
  ubicar(c, sol)
  const eta = new Float64Array(m.n)
  let tMin = Infinity
  let tMax = -Infinity
  let bMax = 1
  for (const x of rem) {
    const r = sol.rutas[c.rutaDe[x]]
    eta[x] = r.tSal[c.slotDe[x]][c.posDe[x]] - m.atencion[x]
    tMin = Math.min(tMin, eta[x])
    tMax = Math.max(tMax, eta[x])
    bMax = Math.max(bMax, m.bultos[x])
  }
  const tRango = Math.max(1, tMax - tMin)
  const rel = (a: number, b: number) =>
    (9 * (m.durMin[m.nodo[a] * N + m.nodo[b]] + m.durMin[m.nodo[b] * N + m.nodo[a]])) / m.durMax +
    (3 * Math.abs(eta[a] - eta[b])) / tRango +
    (2 * Math.abs(m.bultos[a] - m.bultos[b])) / bMax +
    (c.rutaDe[a] === c.rutaDe[b] ? 0 : 1)
  const resto = rem.slice()
  const out = [resto.splice(entero(c.azar, resto.length), 1)[0]]
  while (out.length < q && resto.length) {
    const ref = out[entero(c.azar, out.length)]
    resto.sort((a, b) => rel(ref, a) - rel(ref, b) || a - b)
    out.push(elegirConSesgo(c, resto, 6))
  }
  return out
}

function quitarVuelta(c: Ctx, sol: Sol): number[] {
  const opciones: [number, number][] = []
  sol.rutas.forEach((r, ri) => r.slots.forEach((seq, s) => seq.some((x) => Number.isNaN(c.m.fijaO[x])) && opciones.push([ri, s])))
  if (!opciones.length) return []
  const [ri, s] = opciones[entero(c.azar, opciones.length)]
  return sol.rutas[ri].slots[s].filter((x) => Number.isNaN(c.m.fijaO[x]))
}

/** Una jornada entera (más probable cuanto menos lleva): es lo que permite cerrar un camión. */
function quitarJornada(c: Ctx, sol: Sol): number[] {
  const pesos: number[] = []
  const cuales: number[] = []
  sol.rutas.forEach((r, ri) => {
    let k = 0
    for (const seq of r.slots) for (const x of seq) if (Number.isNaN(c.m.fijaO[x])) k++
    if (k > 0) {
      pesos.push(1 / k)
      cuales.push(ri)
    }
  })
  if (!cuales.length) return []
  let u = c.azar() * pesos.reduce((a, b) => a + b, 0)
  let elegida = cuales[cuales.length - 1]
  for (let i = 0; i < cuales.length; i++) {
    u -= pesos[i]
    if (u <= 0) {
      elegida = cuales[i]
      break
    }
  }
  const out: number[] = []
  for (const seq of sol.rutas[elegida].slots) for (const x of seq) if (Number.isNaN(c.m.fijaO[x])) out.push(x)
  return out
}

/** Cluster: la mitad más cercana de una vuelta, y saltando a vecinos de otras vueltas hasta juntar q. */
function quitarCluster(c: Ctx, sol: Sol, q: number): number[] {
  const m = c.m
  const N = m.N
  ubicar(c, sol)
  const fuera = new Uint8Array(m.n)
  const out: number[] = []
  const vueltas: [number, number][] = []
  sol.rutas.forEach((r, ri) => r.slots.forEach((seq, s) => seq.length >= 1 && vueltas.push([ri, s])))
  if (!vueltas.length) return out
  let [ri, s] = vueltas[entero(c.azar, vueltas.length)]
  let semilla = -1
  for (let guarda = 0; guarda < 20 && out.length < q; guarda++) {
    const seq = sol.rutas[ri].slots[s].filter((x) => !fuera[x] && Number.isNaN(m.fijaO[x]))
    if (seq.length) {
      const a = semilla >= 0 && seq.includes(semilla) ? semilla : seq[entero(c.azar, seq.length)]
      const d = (b: number) => m.durMin[m.nodo[a] * N + m.nodo[b]] + m.durMin[m.nodo[b] * N + m.nodo[a]]
      const orden = seq.slice().sort((x, y) => d(x) - d(y) || x - y)
      for (const x of orden.slice(0, Math.max(1, Math.ceil(orden.length / 2)))) {
        if (out.length >= q) break
        fuera[x] = 1
        out.push(x)
      }
    }
    // Saltar a un vecino de otra vuelta.
    const z = out[entero(c.azar, out.length)]
    if (z == null) break
    const vec = Array.from(m.vecinos[z]).filter((w) => c.rutaDe[w] >= 0 && !fuera[w] && Number.isNaN(m.fijaO[w]) && !(c.rutaDe[w] === ri && c.slotDe[w] === s))
    if (!vec.length) break
    const w = vec[entero(c.azar, Math.min(5, vec.length))]
    ri = c.rutaDe[w]
    s = c.slotDe[w]
    semilla = w
  }
  return out
}

/**
 * Cerrar una jornada contratada (no citada): se sacan todas sus paradas y las vecinas de otras
 * jornadas (para hacer lugar), y la reparación no puede volver a usarla. Si todo entra en las
 * demás, el camión se ahorra; si no, la solución queda con paradas afuera y se descarta.
 */
function cerrarJornada(c: Ctx, sol: Sol, q: number): number[] {
  const m = c.m
  const pesos: number[] = []
  const cuales: number[] = []
  sol.rutas.forEach((r, ri) => {
    if (!r.sim.usada || r.jc.j.citada) return
    let k = 0
    for (const seq of r.slots) {
      for (const x of seq) {
        if (m.fijaJ[x] >= 0) return
        k++
      }
    }
    pesos.push(1 / k)
    cuales.push(ri)
  })
  if (!cuales.length) return quitarJornada(c, sol)
  let u = c.azar() * pesos.reduce((a, b) => a + b, 0)
  let elegida = cuales[cuales.length - 1]
  for (let i = 0; i < cuales.length; i++) {
    u -= pesos[i]
    if (u <= 0) {
      elegida = cuales[i]
      break
    }
  }
  ubicar(c, sol)
  const fuera = new Uint8Array(m.n)
  const out: number[] = []
  for (const seq of sol.rutas[elegida].slots) {
    for (const x of seq) {
      fuera[x] = 1
      out.push(x)
    }
  }
  const vecinas: number[] = []
  for (const x of out) {
    for (const y of m.vecinos[x]) {
      if (fuera[y] || c.rutaDe[y] < 0 || !Number.isNaN(m.fijaO[y])) continue
      fuera[y] = 1
      vecinas.push(y)
    }
  }
  out.push(...barajar(c.azar, vecinas).slice(0, q))
  c.prohibida = elegida
  return out
}

const DESTRUCCIONES = ['azar', 'peores', 'relacionadas', 'vuelta', 'jornada', 'cluster', 'cerrar jornada']

function destruir(c: Ctx, sol: Sol, op: number): number[] {
  const rem = removibles(c, sol)
  if (!rem.length) return []
  const qMin = Math.min(rem.length, 2)
  const qMax = Math.min(rem.length, Math.max(4, Math.min(50, Math.ceil(0.35 * rem.length))))
  const q = qMin + entero(c.azar, qMax - qMin + 1)
  let xs: number[]
  if (op === 0) xs = quitarAzar(c, rem, q)
  else if (op === 1) xs = quitarPeores(c, sol, rem, q)
  else if (op === 2) xs = relacionadas(c, sol, rem, q)
  else if (op === 3) xs = quitarVuelta(c, sol)
  else if (op === 4) xs = quitarJornada(c, sol)
  else if (op === 5) xs = quitarCluster(c, sol, q)
  else xs = cerrarJornada(c, sol, q)
  quitar(c, sol, xs)
  return xs
}

// ─── Búsqueda local ────────────────────────────────────────────────────────────────────────────

/** 2-opt y or-opt dentro de una vuelta (respetando el orden de las fijadas con orden). */
function mejorarSlot(c: Ctx, sol: Sol, ri: number, s: number): boolean {
  const m = c.m
  const fija = (x: number) => !Number.isNaN(m.fijaO[x])
  const N = m.N
  let mejoro = false
  for (let pasada = 0; pasada < 50; pasada++) {
    const r = sol.rutas[ri]
    const seq = r.slots[s]
    const L = seq.length
    if (L < 2) break
    // Sin ventanas, un cambio que alarga el recorrido en calle libre no se simula (casi nunca mejora).
    let filtrar = true
    for (let i = 0; i < L; i++) if (m.ventanas[seq[i]].length) filtrar = false
    const vuelve = s < r.ultimo || r.jc.vuelve
    const nd = (k: number) => (k < 0 ? 0 : m.nodo[seq[k]])
    const arco = (a: number, b: number) => m.durMin[a * N + b]
    // Arco hasta el que sigue en la secuencia (k = L es el final: el depósito si vuelve, nada si se libera).
    const hasta = (a: number, k: number) => (k < L ? arco(a, nd(k)) : vuelve ? arco(a, 0) : 0)
    const TOL = 0.5
    let cambio: number[] | null = null
    // 2-opt: invertir un tramo con a lo sumo una fijada con orden.
    for (let a = 0; a < L - 1 && !cambio; a++) {
      let fijos = fija(seq[a]) ? 1 : 0
      let internoViejo = 0
      let internoNuevo = 0
      for (let b = a + 1; b < L; b++) {
        if (fija(seq[b])) fijos++
        if (fijos >= 2) break
        internoViejo += arco(nd(b - 1), nd(b))
        internoNuevo += arco(nd(b), nd(b - 1))
        if (filtrar) {
          const viejo = arco(nd(a - 1), nd(a)) + internoViejo + hasta(nd(b), b + 1)
          const nuevo = arco(nd(a - 1), nd(b)) + internoNuevo + hasta(nd(a), b + 1)
          if (nuevo - viejo > TOL) continue
        }
        const cand = seq.slice()
        for (let i = a, k = b; i < k; i++, k--) {
          const t = cand[i]
          cand[i] = cand[k]
          cand[k] = t
        }
        if (probarCambio(m, r, s, REEMPLAZAR, 0, -1, cand, c.tmp)) {
          deltaUna(c, sol, ri, c.tmp)
          if (esMejora(c.dObj, c.dForma)) {
            cambio = cand
            break
          }
        }
      }
    }
    // or-opt: mover un tramo de 1 a 3 paradas libres a otra posición.
    for (let len = 1; len <= 3 && !cambio; len++) {
      for (let i = 0; i + len <= L && !cambio; i++) {
        let ok = true
        for (let k = i; k < i + len; k++) if (fija(seq[k])) ok = false
        if (!ok) continue
        const j = i + len - 1
        // Lo que se ahorra al sacar el tramo (en calle libre).
        const ahorro = arco(nd(i - 1), nd(i)) + hasta(nd(j), j + 1) - hasta(nd(i - 1), j + 1)
        let tramo: number[] | null = null
        let resto: number[] | null = null
        for (let p = 0; p <= L - len; p++) {
          if (p === i) continue
          if (filtrar) {
            // En el resto, la posición p queda entre resto[p-1] y resto[p] (índices de seq).
            const kAntes = p - 1 < i ? p - 1 : p - 1 + len
            const kDesp = p < i ? p : p + len
            const costo = arco(nd(kAntes), nd(i)) + hasta(nd(j), kDesp) - hasta(nd(kAntes), kDesp)
            if (costo - ahorro > TOL) continue
          }
          tramo ??= seq.slice(i, i + len)
          resto ??= seq.slice(0, i).concat(seq.slice(i + len))
          const cand = resto.slice(0, p).concat(tramo, resto.slice(p))
          if (probarCambio(m, r, s, REEMPLAZAR, 0, -1, cand, c.tmp)) {
            deltaUna(c, sol, ri, c.tmp)
            if (esMejora(c.dObj, c.dForma)) {
              cambio = cand
              break
            }
          }
        }
      }
    }
    if (!cambio) break
    const slots = r.slots.slice()
    slots[s] = cambio
    cambiarRuta(c, sol, ri, slots)
    mejoro = true
  }
  return mejoro
}

function mejorarRuta(c: Ctx, sol: Sol, ri: number): boolean {
  let mejoro = false
  for (let s = 0; s < sol.rutas[ri].slots.length; s++) if (mejorarSlot(c, sol, ri, s)) mejoro = true
  return mejoro
}

/** Relocate: cada parada a su mejor lugar en otra jornada o en otra vuelta de la misma. */
function relocate(c: Ctx, sol: Sol): boolean {
  const m = c.m
  let mejoro = false
  for (let x = 0; x < m.n; x++) {
    if (Date.now() >= c.fin) break
    if (!Number.isNaN(m.fijaO[x])) continue
    ubicar(c, sol)
    const ri = c.rutaDe[x]
    if (ri < 0) continue
    const r = sol.rutas[ri]
    const s = c.slotDe[x]
    if (!probarCambio(m, r, s, QUITAR, c.posDe[x], -1, null, c.tmp2)) continue
    deltaUna(c, sol, ri, c.tmp2)
    const qObj = c.dObj
    const qForma = c.dForma
    let mObj = 0
    let mForma = 0
    let destino = -1
    let ds = 0
    let dp = 0
    const anotar = (dObj: number, dForma: number, rj: number) => {
      if (!esMejora(dObj, dForma)) return false
      if (destino >= 0 && !esMejora(dObj - mObj, dForma - mForma)) return false
      mObj = dObj
      mForma = dForma
      destino = rj
      ds = c.slot
      dp = c.pos
      return true
    }
    if (m.fijaJ[x] < 0) {
      for (let rj = 0; rj < sol.rutas.length; rj++) {
        if (rj === ri) continue
        if (mejorInsercion(c, sol, rj, x) < Infinity) anotar(qObj + c.insObj, qForma + c.insForma, rj)
      }
    }
    // Otra vuelta de la misma jornada.
    let misma: Sol | null = null
    if (m.fijaV[x] < 0 && r.slots.length > 1) {
      const prueba = clonar(sol)
      cambiarRuta(c, prueba, ri, slotsConCambio(r, s, QUITAR, c.posDe[x], -1, null))
      const q2 = prueba.rutas[ri].sim
      if (mejorInsercion(c, prueba, ri, x) < Infinity && c.slot !== s) {
        if (anotar(q2.obj - r.sim.obj + c.insObj, q2.forma - r.sim.forma + c.insForma, ri)) misma = prueba
      }
    }
    if (destino < 0) continue
    if (destino !== ri) misma = null
    if (misma) {
      insertar(c, misma, ri, x, ds, dp)
      sol.rutas = misma.rutas
    } else {
      cambiarRuta(c, sol, ri, slotsConCambio(r, s, QUITAR, c.posDe[x], -1, null))
      insertar(c, sol, destino, x, ds, dp)
    }
    mejoro = true
  }
  return mejoro
}

/** Swap entre jornadas distintas, entre paradas vecinas. */
function intercambio(c: Ctx, sol: Sol): boolean {
  const m = c.m
  let mejoro = false
  ubicar(c, sol)
  for (let x = 0; x < m.n; x++) {
    if (Date.now() >= c.fin) break
    const ra = c.rutaDe[x]
    if (ra < 0 || m.fijaJ[x] >= 0) continue
    for (const y of m.vecinos[x]) {
      const rb = c.rutaDe[y]
      if (rb < 0 || rb === ra || m.fijaJ[y] >= 0) continue
      const A = sol.rutas[ra]
      const B = sol.rutas[rb]
      const sa = c.slotDe[x]
      const sb = c.slotDe[y]
      const na = A.slots[sa].slice()
      na[c.posDe[x]] = y
      const nb = B.slots[sb].slice()
      nb[c.posDe[y]] = x
      if (!probarCambio(m, A, sa, REEMPLAZAR, 0, -1, na, c.tmp)) continue
      if (!probarCambio(m, B, sb, REEMPLAZAR, 0, -1, nb, c.tmp2)) continue
      deltaDos(c, sol, ra, c.tmp, rb, c.tmp2)
      if (esMejora(c.dObj, c.dForma)) {
        const sa2 = A.slots.slice()
        sa2[sa] = na
        const sb2 = B.slots.slice()
        sb2[sb] = nb
        cambiarRuta(c, sol, ra, sa2)
        cambiarRuta(c, sol, rb, sb2)
        ubicar(c, sol)
        mejoro = true
        break
      }
    }
  }
  return mejoro
}

/** 2-opt*: cruzar las colas de dos vueltas de jornadas distintas (x pasa a seguir con y). */
function dosOptEstrella(c: Ctx, sol: Sol): boolean {
  const m = c.m
  let mejoro = false
  ubicar(c, sol)
  const libre = (seq: number[], desde: number) => {
    for (let k = desde; k < seq.length; k++) if (m.fijaJ[seq[k]] >= 0) return false
    return true
  }
  for (let x = 0; x < m.n; x++) {
    if (Date.now() >= c.fin) break
    const ra = c.rutaDe[x]
    if (ra < 0) continue
    for (const y of m.vecinos[x]) {
      const rb = c.rutaDe[y]
      if (rb < 0 || rb === ra) continue
      const A = sol.rutas[ra]
      const B = sol.rutas[rb]
      const sa = c.slotDe[x]
      const sb = c.slotDe[y]
      const i = c.posDe[x]
      const j = c.posDe[y]
      const va = A.slots[sa]
      const vb = B.slots[sb]
      if (!libre(va, i + 1) || !libre(vb, j)) continue
      const na = va.slice(0, i + 1).concat(vb.slice(j))
      const nb = vb.slice(0, j).concat(va.slice(i + 1))
      if (!probarCambio(m, A, sa, REEMPLAZAR, 0, -1, na, c.tmp)) continue
      if (!probarCambio(m, B, sb, REEMPLAZAR, 0, -1, nb, c.tmp2)) continue
      deltaDos(c, sol, ra, c.tmp, rb, c.tmp2)
      if (esMejora(c.dObj, c.dForma)) {
        const sa2 = A.slots.slice()
        sa2[sa] = na
        const sb2 = B.slots.slice()
        sb2[sb] = nb
        cambiarRuta(c, sol, ra, sa2)
        cambiarRuta(c, sol, rb, sb2)
        ubicar(c, sol)
        mejoro = true
        break
      }
    }
  }
  return mejoro
}

function permutaciones<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs.slice()]
  const out: T[][] = []
  xs.forEach((x, i) => {
    for (const p of permutaciones(xs.filter((_, k) => k !== i))) out.push([x, ...p])
  })
  return out
}

/** Probar otro orden de las vueltas (cuál va última importa: con fin en la última entrega no vuelve). */
function permutarVueltas(c: Ctx, sol: Sol): boolean {
  const m = c.m
  let mejoro = false
  sol.rutas.forEach((r, ri) => {
    if (r.jc.rigida || r.nVueltas < 2 || r.nVueltas > 4) return
    const llenas = r.slots.filter((v) => v.length > 0)
    let mObj = 0
    let mForma = 0
    let elegida: number[][] | null = null
    for (const perm of permutaciones(llenas)) {
      const slots = r.slots.map((_, i) => perm[i] ?? [])
      if (!probarSlots(m, r, slots, c.tmp)) continue
      deltaUna(c, sol, ri, c.tmp)
      if (esMejora(c.dObj, c.dForma) && (!elegida || esMejora(c.dObj - mObj, c.dForma - mForma))) {
        mObj = c.dObj
        mForma = c.dForma
        elegida = slots
      }
    }
    if (elegida) {
      cambiarRuta(c, sol, ri, elegida)
      mejoro = true
    }
  })
  return mejoro
}

/** Búsqueda local completa (para cada nuevo mejor y al final). */
function pulir(c: Ctx, sol: Sol): void {
  for (let pasada = 0; pasada < 8; pasada++) {
    if (Date.now() >= c.fin) break
    let mejoro = false
    for (let ri = 0; ri < sol.rutas.length; ri++) if (mejorarRuta(c, sol, ri)) mejoro = true
    if (relocate(c, sol)) mejoro = true
    if (intercambio(c, sol)) mejoro = true
    if (dosOptEstrella(c, sol)) mejoro = true
    if (permutarVueltas(c, sol)) mejoro = true
    if (!mejoro) break
  }
  // Lo que quedó sin asignar: una última oportunidad.
  if (sol.libres.length) {
    const libres = sol.libres
    sol.libres = []
    regret(c, sol, libres, 3, 0)
  }
}

// ─── Construcción ──────────────────────────────────────────────────────────────────────────────

/**
 * Lo fijado en su lugar. Con `conLibres`, también las paradas libres del plan inicial (como punto de
 * partida; las que violan algo vuelven a quedar pendientes).
 */
function base(c: Ctx, inicial: AsignacionManual[], conLibres: boolean): { sol: Sol; pend: number[] } {
  const m = c.m
  const p = m.problema
  const porId = new Map(p.paradas.map((x, i) => [x.id, i]))
  const idxJ = new Map(p.jornadas.map((j, i) => [j.id, i]))
  const slots = m.jornadas.map((jc) => Array.from({ length: jc.nSlots }, () => [] as number[]))
  const puesta = new Uint8Array(m.n)
  const libresIniciales = new Uint8Array(m.n)
  for (const a of inicial) {
    const r = idxJ.get(a.jornadaId)
    if (r == null) continue
    a.vueltas.forEach((v, vi) => {
      for (const id of v) {
        const x = porId.get(id)
        if (x == null || puesta[x]) continue
        if (m.fijaJ[x] === r) {
          const s = m.fijaV[x] >= 0 ? m.fijaV[x] : Math.min(vi, slots[r].length - 1)
          slots[r][s].push(x)
          puesta[x] = 1
        } else if (conLibres && m.fijaJ[x] < 0 && m.puede[x * m.J + r]) {
          slots[r][Math.min(vi, slots[r].length - 1)].push(x)
          puesta[x] = 1
          libresIniciales[x] = 1
        }
      }
    })
  }
  // Las de orden fijo que no vinieron en el plan: en su vuelta, en su orden relativo.
  const conOrden = Array.from({ length: m.n }, (_, x) => x)
    .filter((x) => !puesta[x] && !Number.isNaN(m.fijaO[x]))
    .sort((a, b) => m.fijaO[a] - m.fijaO[b] || a - b)
  for (const x of conOrden) {
    const seq = slots[m.fijaJ[x]][m.fijaV[x] >= 0 ? m.fijaV[x] : 0]
    let k = seq.findIndex((y) => !Number.isNaN(m.fijaO[y]) && m.fijaO[y] > m.fijaO[x])
    if (k < 0) k = seq.length
    seq.splice(k, 0, x)
    puesta[x] = 1
  }
  // Si el plan traía las de orden fijo desordenadas, se ordenan entre ellas (en sus mismos lugares).
  for (const rs of slots) {
    for (const seq of rs) {
      const lugares: number[] = []
      seq.forEach((x, k) => !Number.isNaN(m.fijaO[x]) && lugares.push(k))
      const ordenadas = lugares.map((k) => seq[k]).sort((a, b) => m.fijaO[a] - m.fijaO[b] || a - b)
      lugares.forEach((k, i) => (seq[k] = ordenadas[i]))
    }
  }
  const sol: Sol = { rutas: m.jornadas.map((jc, r) => nuevaRuta(m, jc, slots[r])), libres: [] }
  // Las libres del plan inicial que violan algo, afuera (de a una, la que más alivia).
  if (conLibres) {
    sol.rutas.forEach((r, ri) => {
      const soloFijas = r.slots.map((seq) => seq.filter((x) => !libresIniciales[x]))
      simularCompleto(m, r.jc, soloFijas, c.tmp, null)
      const tope = c.tmp.penal
      let actual = sol.rutas[ri]
      while (!noEmpeora(actual.sim.penal, tope)) {
        let mejor: number[][] | null = null
        let mejorV = Infinity
        let sacada = -1
        actual.slots.forEach((seq, s) =>
          seq.forEach((x, k) => {
            if (!libresIniciales[x]) return
            const prueba = slotsConCambio(actual, s, QUITAR, k, -1, null)
            simularCompleto(m, actual.jc, prueba, c.tmp, null)
            const v = c.tmp.penal * 1e6 + c.tmp.obj
            if (v < mejorV) {
              mejorV = v
              mejor = prueba
              sacada = x
            }
          }),
        )
        if (!mejor || sacada < 0) break
        actual = nuevaRuta(m, actual.jc, mejor)
        puesta[sacada] = 0
      }
      sol.rutas[ri] = actual
    })
  }
  const pend: number[] = []
  for (let x = 0; x < m.n; x++) if (!puesta[x]) pend.push(x)
  return { sol, pend }
}

/**
 * Fase 1: cerrar camiones. Si hay jornadas NO citadas en uso, se vacía la que menos lleva, se prohíbe
 * y se itera destruir/reparar en las demás hasta que sus paradas entren (el camión se ahorra) o se
 * acabe el presupuesto de esa intentona (y se prueba con la siguiente).
 */
function reducirFlota(c: Ctx, inicio: Sol, presupuesto: number, T: number): { sol: Sol; v: Valor; it: number } {
  const m = c.m
  let mejor = inicio
  let vMejor = valorar(m, mejor)
  let it = 0
  const descartadas = new Set<number>()
  while (it < presupuesto && Date.now() < c.fin) {
    let ri = -1
    let menos = Infinity
    mejor.rutas.forEach((r, i) => {
      if (!r.sim.usada || r.jc.j.citada || descartadas.has(i)) return
      let k = 0
      for (const seq of r.slots) {
        for (const x of seq) {
          if (m.fijaJ[x] >= 0) return
          k++
        }
      }
      if (k < menos) {
        menos = k
        ri = i
      }
    })
    if (ri < 0) break
    const cur0 = clonar(mejor)
    for (const seq of cur0.rutas[ri].slots) cur0.libres.push(...seq)
    cambiarRuta(c, cur0, ri, cur0.rutas[ri].slots.map(() => []))
    c.prohibida = ri
    reparar(c, cur0, [], REGRET3)
    let cur = cur0
    let vCur = valorar(m, cur)
    const tope = Math.min(presupuesto - it, Math.max(300, 8 * m.n))
    for (let k = 0; k < tope && cur.libres.length > 0 && Date.now() < c.fin; k++) {
      const cand = clonar(cur)
      const quitadas = destruir(c, cand, entero(c.azar, DESTRUCCIONES.length - 1))
      reparar(c, cand, quitadas, entero(c.azar, REPARACIONES.length))
      const v = valorar(m, cand)
      if (v.total <= vCur.total + EPS || c.azar() < Math.exp(-(v.total - vCur.total) / T)) {
        cur = cand
        vCur = v
      }
      it++
    }
    c.prohibida = -1
    if (cur.libres.length === 0) {
      pulir(c, cur)
      const v = valorar(m, cur)
      if (mejorQue(v, vMejor)) {
        mejor = cur
        vMejor = v
        descartadas.clear()
        continue
      }
    }
    descartadas.add(ri)
  }
  c.prohibida = -1
  return { sol: mejor, v: vMejor, it }
}

/** Iteraciones previstas si no vienen en el problema. */
export function iteracionesPorDefecto(n: number): number {
  return Math.max(1000, Math.min(8000, n * 80))
}

/**
 * Iteraciones que se estima que entran en `ms`: una cuenta fija por tamaño (en la máquina de desarrollo
 * una iteración tarda ~n/100 ms; se toma el 80 %), nunca el reloj, para que siga siendo determinístico.
 */
export function iteracionesEnTiempo(n: number, ms: number): number {
  return Math.max(1, Math.floor((80 * ms) / Math.max(1, n)))
}

export type Estadistica = { operador: string; peso: number; usos: number }

export function resolver(m: Modelo, inicial: AsignacionManual[], t0: number): { sol: Sol; iteraciones: number; operadores: Estadistica[] } {
  const p = m.problema
  const limite = Math.max(1, p.tiempoLimiteMs)
  const c: Ctx = {
    m,
    azar: crearAzar(p.semilla),
    tmp: simVacia(),
    tmp2: simVacia(),
    slot: 0,
    pos: 0,
    insObj: 0,
    insForma: 0,
    dObj: 0,
    dForma: 0,
    prohibida: -1,
    rodeos: new Float64Array(POSICIONES),
    posiciones: new Int32Array(POSICIONES),
    fin: t0 + limite,
    rutaDe: new Int32Array(m.n),
    slotDe: new Int32Array(m.n),
    posDe: new Int32Array(m.n),
  }

  // Construcciones: regret-3, en orden (las más lejanas primero) y el plan inicial completado.
  const b = base(c, inicial, false)
  const candidatas: Sol[] = []
  const a1 = clonar(b.sol)
  reparar(c, a1, b.pend, REGRET3)
  candidatas.push(a1)
  const a2 = clonar(b.sol)
  const lejanas = b.pend.filter((x) => m.fijaJ[x] < 0).sort((x, y) => m.durMin[m.nodo[y]] - m.durMin[m.nodo[x]] || m.prioridad[y] - m.prioridad[x] || x - y)
  for (const x of b.pend) if (m.fijaJ[x] >= 0) insertarFija(c, a2, x)
  insertarEnOrden(c, a2, lejanas, true)
  candidatas.push(a2)
  const idsLibres = new Set(p.paradas.filter((_, x) => m.fijaJ[x] < 0).map((x) => x.id))
  const hayLibresIniciales = inicial.some((a) => a.vueltas.some((v) => v.some((id) => idsLibres.has(id))))
  if (hayLibresIniciales) {
    const w = base(c, inicial, true)
    reparar(c, w.sol, w.pend, REGRET3)
    candidatas.push(w.sol)
  }
  let mejor = candidatas[0]
  let vMejor = valorar(m, mejor)
  for (const s of candidatas.slice(1)) {
    const v = valorar(m, s)
    if (mejorQue(v, vMejor)) {
      mejor = s
      vMejor = v
    }
  }
  mejor = clonar(mejor)
  pulir(c, mejor)
  vMejor = valorar(m, mejor)

  const pesosD = new Float64Array(DESTRUCCIONES.length).fill(1)
  const pesosR = new Float64Array(REPARACIONES.length).fill(1)
  const usosTotD = new Float64Array(DESTRUCCIONES.length)
  const usosTotR = new Float64Array(REPARACIONES.length)
  const puntD = new Float64Array(DESTRUCCIONES.length)
  const puntR = new Float64Array(REPARACIONES.length)
  const usosD = new Float64Array(DESTRUCCIONES.length)
  const usosR = new Float64Array(REPARACIONES.length)
  const ruleta = (w: Float64Array) => {
    let u = c.azar() * w.reduce((x, y) => x + y, 0)
    for (let i = 0; i < w.length; i++) {
      u -= w[i]
      if (u <= 0) return i
    }
    return w.length - 1
  }

  let actual = mejor
  let vActual = vMejor
  let it = 0
  const itPlan = Math.max(0, Math.floor(p.iteracionesMax ?? iteracionesPorDefecto(m.n)))
  // Hasta dónde se enfría: las iteraciones previstas o, si se estima que no entran en el límite de
  // tiempo, las que entrarían (así, si corta el tiempo, ya buscó en frío alrededor del mejor). Después
  // sigue en frío hasta el tope. Es una cuenta fija: el reloj nunca cambia el camino de la búsqueda.
  const itFrio = Math.min(itPlan, iteracionesEnTiempo(m.n, limite))
  // Temperatura inicial: que un 3 % del costo variable (lo que no está pago de antemano) se acepte la mitad de las veces.
  let fijo = 0
  for (const r of mejor.rutas) if (r.jc.j.citada) fijo += r.jc.j.costoServicio
  let penal = 0
  for (const r of mejor.rutas) penal += r.sim.penal
  for (const x of mejor.libres) penal += m.P * m.prioridad[x]
  const variable = Math.max(0, vMejor.obj - fijo - penal)
  const servicioMedio = m.jornadas.reduce((s, jc) => s + jc.j.costoServicio, 0) / Math.max(1, m.J)
  const T0 = Math.max(0.03 * variable, 0.01 * servicioMedio, 100) / Math.LN2
  const Tf = T0 / 1000
  const hayQueBuscar = m.n > 0 && m.J > 0 && (removibles(c, mejor).length > 0 || mejor.libres.length > 0)

  // Fase 1: cerrar camiones contratados que sobran (hasta el 40 % de las iteraciones en que se enfría:
  // si no, en un día grande con el límite de tiempo no quedaba tiempo para la fase 2).
  if (hayQueBuscar) {
    const f = reducirFlota(c, mejor, Math.floor(itFrio * 0.4), T0 * 0.05)
    it += f.it
    if (mejorQue(f.v, vMejor)) {
      mejor = f.sol
      vMejor = f.v
      actual = clonar(mejor)
      vActual = vMejor
    }
  }
  const it1 = it

  // Fase 2: ALNS con recocido.
  while (hayQueBuscar && it < itPlan) {
    const ahora = Date.now()
    if (ahora >= c.fin) break
    // La temperatura sigue sólo a las iteraciones, nunca al reloj: si se completan antes del límite, la
    // respuesta es la misma en cualquier máquina y con cualquier carga.
    const progreso = (it - it1) / Math.max(1, itFrio - it1)
    const T = T0 * Math.pow(Tf / T0, Math.min(1, progreso))

    const d = ruleta(pesosD)
    const r = ruleta(pesosR)
    const cand = clonar(actual)
    const quitadas = destruir(c, cand, d)
    reparar(c, cand, quitadas, r)
    c.prohibida = -1
    let v = valorar(m, cand)
    // 2-opt / or-opt en las rutas tocadas, sólo si el candidato tiene chance de ser aceptado.
    if (v.total < vActual.total + 3 * T || v.obj < vMejor.obj + EPS) {
      for (let ri = 0; ri < cand.rutas.length; ri++) if (cand.rutas[ri] !== actual.rutas[ri]) mejorarRuta(c, cand, ri)
      v = valorar(m, cand)
    }
    let puntaje = 0
    if (mejorQue(v, vMejor)) {
      pulir(c, cand)
      v = valorar(m, cand)
      mejor = clonar(cand)
      vMejor = v
      actual = cand
      vActual = v
      puntaje = 33
    } else if (v.total < vActual.total - EPS) {
      actual = cand
      vActual = v
      puntaje = 9
    } else if (v.total <= vActual.total + EPS) {
      actual = cand
      vActual = v
    } else if (c.azar() < Math.exp(-(v.total - vActual.total) / T)) {
      actual = cand
      vActual = v
      puntaje = 13
    }
    puntD[d] += puntaje
    puntR[r] += puntaje
    usosD[d]++
    usosR[r]++
    usosTotD[d]++
    usosTotR[r]++
    it++
    if (it % 100 === 0) {
      for (let i = 0; i < pesosD.length; i++) {
        if (usosD[i] > 0) pesosD[i] = Math.max(0.05, 0.9 * pesosD[i] + (0.1 * puntD[i]) / usosD[i])
        puntD[i] = 0
        usosD[i] = 0
      }
      for (let i = 0; i < pesosR.length; i++) {
        if (usosR[i] > 0) pesosR[i] = Math.max(0.05, 0.9 * pesosR[i] + (0.1 * puntR[i]) / usosR[i])
        puntR[i] = 0
        usosR[i] = 0
      }
    }
  }
  pulir(c, mejor)
  const operadores: Estadistica[] = [
    ...DESTRUCCIONES.map((operador, i) => ({ operador: `quitar ${operador}`, peso: pesosD[i], usos: usosTotD[i] })),
    ...REPARACIONES.map((operador, i) => ({ operador: `reparar ${operador}`, peso: pesosR[i], usos: usosTotR[i] })),
  ]
  return { sol: mejor, iteraciones: it, operadores }
}
