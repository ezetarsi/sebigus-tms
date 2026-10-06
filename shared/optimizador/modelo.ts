/**
 * Modelo interno del optimizador: el problema "compilado" (matriz plana en minutos, tráfico por
 * minuto, los datos de cada parada en arreglos) y la evaluación RÁPIDA de una jornada.
 *
 * Replica exactamente las cuentas de `evaluarJornada` (mismo orden de operaciones) pero sin armar
 * objetos, y guarda cachés por posición (hora y metros al salir de cada parada, hora de arranque de
 * cada vuelta) para evaluar una inserción o una quita simulando sólo desde el punto que cambia.
 * El resultado que devuelve `optimizar` sale siempre de `evaluarJornada`: los tests comparan los dos.
 *
 * Vocabulario interno: una "ruta" es la jornada de un vehículo dentro de una solución; un "slot" es
 * el lugar de una vuelta (hay `vueltasMax` slots; los vacíos no cuentan, igual que en evaluar).
 */
import { cumpleRequisitos } from '../requisitos'
import { factorTrafico, penalidadSobrecarga, penalidadTarde, penalidadVueltas, redondearExtra } from './evaluar'
import type { JornadaOpt, ProblemaRuteo, Ventana } from './tipos'

export type JornadaC = {
  idx: number
  j: JornadaOpt
  /** Cantidad de slots de vuelta (vueltasMax, o más si el analista fijó una vuelta posterior). */
  nSlots: number
  cap: number
  capKg: number
  /** Termina en el depósito (el regreso de la última vuelta se paga). */
  vuelve: boolean
  /** Tiene paradas con vuelta u orden fijos: no se le permutan las vueltas. */
  rigida: boolean
  /** Peso de la forma (desempate interno) por minuto, según su hora extra. */
  pesoMin: number
}

export type Modelo = {
  problema: ProblemaRuteo
  /** Paradas, jornadas y nodos de la matriz. */
  n: number
  J: number
  N: number
  durMin: Float64Array
  dist: Float64Array
  factorMin: Float64Array | null
  nodo: Int32Array
  bultos: Float64Array
  kg: Float64Array
  atencion: Float64Array
  prioridad: Float64Array
  ventanas: Ventana[][]
  maxHasta: Float64Array
  /** puede[x * J + r]: el vehículo de la jornada r tiene lo que pide la parada x. */
  puede: Uint8Array
  /** Jornada fijada (índice) o -1. */
  fijaJ: Int32Array
  /** Slot fijado o -1. */
  fijaV: Int32Array
  /** Orden fijado o NaN (sólo con jornada fijada). */
  fijaO: Float64Array
  jornadas: JornadaC[]
  P: number
  pesoKm: number
  pesoBalance: number
  /** Pesos por minuto pago de una jornada usada (ver ProblemaRuteo.objetivo.pesoMinuto). */
  pesoMinuto: number
  /** Las k paradas más cercanas (ida + vuelta) de cada parada. */
  vecinos: Int32Array[]
  /** Tiempo de ida y vuelta entre paradas (para relacionarlas). */
  durMax: number
}

/** El resultado de simular una jornada. */
export type Sim = {
  usada: boolean
  fin: number
  pagoMin: number
  extraMin: number
  metros: number
  /** costo.total de evaluarJornada. */
  costo: number
  /** Penalidades por violaciones (0 en todo lo que arma el optimizador por su cuenta). */
  penal: number
  /** Lo que aporta a costoObjetivo (sin el balance, que es entre jornadas). */
  obj: number
  /** Desempate interno: un poco por minuto de extra, menos por minuto pago y por km. */
  forma: number
}

export function simVacia(): Sim {
  return { usada: false, fin: 0, pagoMin: 0, extraMin: 0, metros: 0, costo: 0, penal: 0, obj: 0, forma: 0 }
}

export function copiarSim(de: Sim, a: Sim): void {
  a.usada = de.usada
  a.fin = de.fin
  a.pagoMin = de.pagoMin
  a.extraMin = de.extraMin
  a.metros = de.metros
  a.costo = de.costo
  a.penal = de.penal
  a.obj = de.obj
  a.forma = de.forma
}

/** Una jornada dentro de una solución, con sus cachés. Inmutable: cambiarla es crear otra. */
export type Ruta = {
  jc: JornadaC
  slots: number[][]
  bultos: Float64Array
  kg: Float64Array
  /** Hora y metros al arrancar cada slot (antes de cargar), suponiendo que lo anterior volvió al depósito. */
  tIni: Float64Array
  mIni: Float64Array
  /** Por slot y posición: hora al terminar de atender esa parada, y metros acumulados al llegar. */
  tSal: Float64Array[]
  mSal: Float64Array[]
  /** Último slot con paradas (-1 si la jornada no se usa). */
  ultimo: number
  nVueltas: number
  sim: Sim
}

const VACIO = new Float64Array(0)

export function compilar(problema: ProblemaRuteo): Modelo {
  const { jornadas, paradas, matriz } = problema
  const n = paradas.length
  const J = jornadas.length
  const N = matriz.duracion.length
  for (const p of paradas) {
    if (!(p.nodo >= 1 && p.nodo < N)) throw new Error(`La parada ${p.id} apunta al nodo ${p.nodo} y la matriz tiene ${N}`)
  }
  const durMin = new Float64Array(N * N)
  const dist = new Float64Array(N * N)
  for (let i = 0; i < N; i++) {
    const di = matriz.duracion[i]
    const mi = matriz.distancia[i]
    for (let k = 0; k < N; k++) {
      durMin[i * N + k] = di[k] / 60
      dist[i * N + k] = mi?.[k] ?? 0
    }
  }
  // Tráfico: tabla por minuto entero si las franjas arrancan y terminan en minutos enteros
  // (entonces da lo mismo que factorTrafico con minutos fraccionarios).
  const enteras = problema.trafico.every((f) => Number.isInteger(f.desde) && Number.isInteger(f.hasta))
  let factorMin: Float64Array | null = null
  if (enteras) {
    factorMin = new Float64Array(1440)
    for (let i = 0; i < 1440; i++) factorMin[i] = factorTrafico(problema.trafico, i)
  }

  const idxJornada = new Map(jornadas.map((j, i) => [j.id, i]))
  const nodo = new Int32Array(n)
  const bultos = new Float64Array(n)
  const kg = new Float64Array(n)
  const atencion = new Float64Array(n)
  const prioridad = new Float64Array(n)
  const maxHasta = new Float64Array(n)
  const fijaJ = new Int32Array(n).fill(-1)
  const fijaV = new Int32Array(n).fill(-1)
  const fijaO = new Float64Array(n).fill(NaN)
  const puede = new Uint8Array(n * J)
  const ventanas: Ventana[][] = []
  const nSlots = jornadas.map((j) => Math.max(1, j.vueltasMax))
  const rigida = jornadas.map(() => false)
  paradas.forEach((p, x) => {
    nodo[x] = p.nodo
    bultos[x] = p.bultos
    kg[x] = p.kg ?? 0
    atencion[x] = p.atencionMin
    prioridad[x] = p.prioridad
    ventanas.push(p.ventanas)
    maxHasta[x] = p.ventanas.reduce((a, v) => Math.max(a, v.hasta), -Infinity)
    jornadas.forEach((j, r) => {
      puede[x * J + r] = cumpleRequisitos(p.requiere, j.habilidades) ? 1 : 0
    })
    const r = p.fijaJornada != null ? idxJornada.get(p.fijaJornada) : undefined
    if (r != null) {
      fijaJ[x] = r
      if (p.fijaVuelta != null && p.fijaVuelta >= 1) {
        fijaV[x] = Math.floor(p.fijaVuelta) - 1
        nSlots[r] = Math.max(nSlots[r], fijaV[x] + 1)
        rigida[r] = true
      }
      if (p.fijaOrden != null && Number.isFinite(p.fijaOrden)) {
        fijaO[x] = p.fijaOrden
        rigida[r] = true
      }
    }
  })

  const jcs: JornadaC[] = jornadas.map((j, idx) => ({
    idx,
    j,
    nSlots: nSlots[idx],
    cap: j.capacidadBultos ?? Infinity,
    capKg: j.capacidadKg ?? Infinity,
    vuelve: j.finModo === 'deposito',
    rigida: rigida[idx],
    pesoMin: j.costoHoraExtra / 60,
  }))

  // Vecinos: las k más cercanas por ida + vuelta.
  const k = Math.min(15, Math.max(0, n - 1))
  const vecinos: Int32Array[] = []
  let durMax = 1
  const orden = Array.from({ length: n }, (_, i) => i)
  for (let a = 0; a < n; a++) {
    const na = nodo[a]
    const d = (b: number) => durMin[na * N + nodo[b]] + durMin[nodo[b] * N + na]
    for (let b = 0; b < n; b++) if (b !== a) durMax = Math.max(durMax, d(b))
    const cand = orden.filter((b) => b !== a).sort((x, y) => d(x) - d(y) || x - y)
    vecinos.push(Int32Array.from(cand.slice(0, k)))
  }

  return {
    problema,
    n,
    J,
    N,
    durMin,
    dist,
    factorMin,
    nodo,
    bultos,
    kg,
    atencion,
    prioridad,
    ventanas,
    maxHasta,
    puede,
    fijaJ,
    fijaV,
    fijaO,
    jornadas: jcs,
    P: problema.objetivo.penalidadSinAsignar,
    pesoKm: problema.objetivo.pesoKm,
    pesoBalance: problema.objetivo.pesoBalance,
    pesoMinuto: problema.objetivo.pesoMinuto ?? 0,
    vecinos,
    durMax,
  }
}

export function factor(m: Modelo, minuto: number): number {
  if (m.factorMin) {
    const x = ((minuto % 1440) + 1440) % 1440
    return m.factorMin[x | 0]
  }
  return factorTrafico(m.problema.trafico, minuto)
}

/** Inicio de la atención según las ventanas (como inicioAtencion); NaN si llega fuera de todas. */
function inicioAt(llegada: number, vs: Ventana[]): number {
  if (!vs.length) return llegada
  let mejor = Infinity
  for (const v of vs) {
    if (llegada <= v.hasta) {
      const ini = Math.max(llegada, v.desde)
      if (ini < mejor) mejor = ini
    }
  }
  return mejor === Infinity ? NaN : mejor
}

/** Costos, penalidades y forma de una jornada simulada (las mismas cuentas que evaluar/costoObjetivo). */
function cerrar(m: Modelo, jc: JornadaC, usada: boolean, fin: number, metros: number, nV: number, tarde: number, sobre: number, sinHab: number, out: Sim): void {
  const j = jc.j
  const pagoMin = fin - j.inicio
  const extraMin = Math.max(0, pagoMin - j.pagasMin)
  const extraPagaMin = redondearExtra(extraMin, j.redondeoExtra)
  const servicio = usada || j.citada ? j.costoServicio : 0
  const extra = (extraPagaMin / 60) * j.costoHoraExtra
  const km = (metros / 1000) * j.costoKm
  const regreso = usada && j.finModo === 'ultima_entrega' ? j.costoRegresoOperario : 0
  const costo = servicio + extra + km + regreso
  let penal = tarde + sinHab * m.P
  const exceso = extraMin - j.extraMaxMin
  if (exceso > 1e-6) penal += exceso * m.P * 0.01
  penal += sobre + penalidadVueltas(m.P, nV, j.vueltasMax)
  out.usada = usada
  out.fin = fin
  out.pagoMin = pagoMin
  out.extraMin = extraMin
  out.metros = metros
  out.costo = costo
  out.penal = penal
  out.obj = costo + (metros / 1000) * m.pesoKm + (usada ? pagoMin * m.pesoMinuto : 0) + penal
  // Desempate: dentro de un mismo escalón de extra conviene la que termina antes y anda menos.
  out.forma = usada ? jc.pesoMin * (0.02 * extraMin + 0.002 * pagoMin) + (metros / 1000) * 0.2 : 0
}

/**
 * Simulación completa (no estricta: calcula penalidades) de una jornada con estos slots. Si se pasa
 * `cache`, llena sus cachés (así se crea una Ruta).
 */
export function simularCompleto(m: Modelo, jc: JornadaC, slots: number[][], out: Sim, cache: Ruta | null): void {
  const j = jc.j
  const N = m.N
  const J = m.J
  const S = slots.length
  let ultimo = -1
  let nV = 0
  for (let s = 0; s < S; s++) {
    if (slots[s].length) {
      ultimo = s
      nV++
    }
  }
  let t = j.inicio
  let met = 0
  let tarde = 0
  let sinHab = 0
  /** Penalidad por sobrecarga: crece con cada vuelta que se pasa y con cuánto se pasa. */
  let sobre = 0
  let fin = j.inicio
  let metFin = 0
  for (let s = 0; s < S; s++) {
    const seq = slots[s]
    if (cache) {
      cache.tIni[s] = t
      cache.mIni[s] = met
    }
    if (!seq.length) {
      if (cache) {
        cache.bultos[s] = 0
        cache.kg[s] = 0
        cache.tSal[s] = VACIO
        cache.mSal[s] = VACIO
      }
      continue
    }
    let b = 0
    let kg = 0
    for (let k = 0; k < seq.length; k++) {
      b += m.bultos[seq[k]]
      kg += m.kg[seq[k]]
    }
    sobre += penalidadSobrecarga(m.P, b, kg, jc.cap, jc.capKg)
    t += j.cargaMin + j.cargaMinPorBulto * b
    let nodo = 0
    const ts = cache ? new Float64Array(seq.length) : null
    const ms = cache ? new Float64Array(seq.length) : null
    for (let k = 0; k < seq.length; k++) {
      const x = seq[k]
      const nx = m.nodo[x]
      let mins = 0
      if (nodo !== nx) {
        mins = m.durMin[nodo * N + nx] * factor(m, t)
        met += m.dist[nodo * N + nx]
      }
      const llegada = t + mins
      let ini = inicioAt(llegada, m.ventanas[x])
      if (ini !== ini) {
        tarde += penalidadTarde(m.P, llegada - m.maxHasta[x])
        ini = llegada
      }
      t = ini + m.atencion[x]
      if (ts && ms) {
        ts[k] = t
        ms[k] = met
      }
      if (!m.puede[x * J + jc.idx]) sinHab++
      nodo = nx
    }
    const minsReg = nodo === 0 ? 0 : m.durMin[nodo * N] * factor(m, t)
    const metReg = m.dist[nodo * N]
    if (s < ultimo || jc.vuelve) {
      t += minsReg
      met += metReg
      fin = t
      metFin = met
    } else {
      // Se libera acá; para los slots vacíos que siguen, la hora "si volviera".
      fin = t
      metFin = met
      t += minsReg
      met += metReg
    }
    if (cache && ts && ms) {
      cache.bultos[s] = b
      cache.kg[s] = kg
      cache.tSal[s] = ts
      cache.mSal[s] = ms
    }
  }
  const usada = nV > 0
  cerrar(m, jc, usada, usada ? fin : j.inicio, usada ? metFin : 0, nV, tarde, sobre, sinHab, out)
  if (cache) {
    cache.ultimo = ultimo
    cache.nVueltas = nV
  }
}

export function nuevaRuta(m: Modelo, jc: JornadaC, slots: number[][]): Ruta {
  const S = slots.length
  const r: Ruta = {
    jc,
    slots,
    bultos: new Float64Array(S),
    kg: new Float64Array(S),
    tIni: new Float64Array(S),
    mIni: new Float64Array(S),
    tSal: new Array<Float64Array>(S),
    mSal: new Array<Float64Array>(S),
    ultimo: -1,
    nVueltas: 0,
    sim: simVacia(),
  }
  simularCompleto(m, jc, slots, r.sim, r)
  return r
}

export const INSERTAR = 0
export const QUITAR = 1
export const REEMPLAZAR = 2

/**
 * Evaluación ESTRICTA y rápida de un cambio en un slot: insertar `ins` en `pos`, quitar la parada de
 * `pos`, o reemplazar el slot por `nuevo`. Devuelve false si el cambio viola algo (ventana,
 * capacidad, horas + extra máxima, vueltas de más, habilidad). Sólo para rutas sin violaciones
 * (sim.penal === 0): arranca desde las cachés y simula sólo lo que cambia.
 */
export function evaluarCambio(m: Modelo, r: Ruta, s0: number, op: number, pos: number, ins: number, nuevo: number[] | null, out: Sim): boolean {
  const jc = r.jc
  const j = jc.j
  const N = m.N
  const J = m.J
  const S = r.slots.length
  const base = r.slots[s0]
  let len0: number
  let b0: number
  let kg0: number
  if (op === INSERTAR) {
    if (!m.puede[ins * J + jc.idx]) return false
    len0 = base.length + 1
    b0 = r.bultos[s0] + m.bultos[ins]
    kg0 = r.kg[s0] + m.kg[ins]
  } else if (op === QUITAR) {
    len0 = base.length - 1
    b0 = r.bultos[s0] - m.bultos[base[pos]]
    kg0 = r.kg[s0] - m.kg[base[pos]]
  } else {
    const nv = nuevo as number[]
    len0 = nv.length
    b0 = 0
    kg0 = 0
    for (let k = 0; k < len0; k++) {
      const x = nv[k]
      if (!m.puede[x * J + jc.idx]) return false
      b0 += m.bultos[x]
      kg0 += m.kg[x]
    }
  }
  if (b0 > jc.cap + 1e-9 || kg0 > jc.capKg + 1e-9) return false
  const nV = r.nVueltas + (base.length === 0 && len0 > 0 ? 1 : 0) - (base.length > 0 && len0 === 0 ? 1 : 0)
  if (nV > j.vueltasMax) return false
  let ultimo = r.ultimo
  if (len0 > 0) {
    if (s0 > ultimo) ultimo = s0
  } else if (s0 === ultimo) {
    ultimo = -1
    for (let s = s0 - 1; s >= 0; s--) {
      if (r.slots[s].length) {
        ultimo = s
        break
      }
    }
  }
  if (ultimo < 0) {
    cerrar(m, jc, false, j.inicio, 0, 0, 0, 0, 0, out)
    return true
  }
  // Desde dónde simular.
  const sIni = len0 === 0 && s0 > ultimo ? ultimo : s0
  let t = r.tIni[sIni]
  let met = r.mIni[sIni]
  let nodo = 0
  let kIni = 0
  let enCurso = false
  if (sIni === s0 && op !== REEMPLAZAR && j.cargaMinPorBulto === 0 && len0 > 0 && pos > 0) {
    t = r.tSal[s0][pos - 1]
    met = r.mSal[s0][pos - 1]
    nodo = m.nodo[base[pos - 1]]
    kIni = pos
    enCurso = true
  }
  const tope = j.extraMaxMin + 1e-6
  let fin = t
  let metFin = met
  for (let s = sIni; s < S; s++) {
    const esS0 = s === s0
    const seq = r.slots[s]
    const len = esS0 ? len0 : seq.length
    if (len === 0) continue
    let k = 0
    if (esS0 && enCurso) {
      k = kIni
    } else {
      t += j.cargaMin + j.cargaMinPorBulto * (esS0 ? b0 : r.bultos[s])
      nodo = 0
    }
    for (; k < len; k++) {
      let x: number
      if (!esS0) x = seq[k]
      else if (op === INSERTAR) x = k < pos ? base[k] : k === pos ? ins : base[k - 1]
      else if (op === QUITAR) x = k < pos ? base[k] : base[k + 1]
      else x = (nuevo as number[])[k]
      const nx = m.nodo[x]
      let mins = 0
      if (nodo !== nx) {
        mins = m.durMin[nodo * N + nx] * factor(m, t)
        met += m.dist[nodo * N + nx]
      }
      const llegada = t + mins
      const ini = inicioAt(llegada, m.ventanas[x])
      if (ini !== ini) return false
      t = ini + m.atencion[x]
      if (t - j.inicio - j.pagasMin > tope) return false
      nodo = nx
    }
    if (s < ultimo || jc.vuelve) {
      t += nodo === 0 ? 0 : m.durMin[nodo * N] * factor(m, t)
      met += m.dist[nodo * N]
      if (t - j.inicio - j.pagasMin > tope) return false
    }
    fin = t
    metFin = met
    if (s === ultimo) break
  }
  cerrar(m, jc, true, fin, metFin, nV, 0, 0, 0, out)
  return true
}

/** Los slots con el cambio aplicado (copia sólo el slot que cambia). */
export function slotsConCambio(r: Ruta, s0: number, op: number, pos: number, ins: number, nuevo: number[] | null): number[][] {
  const slots = r.slots.slice()
  if (op === INSERTAR) {
    const v = r.slots[s0].slice()
    v.splice(pos, 0, ins)
    slots[s0] = v
  } else if (op === QUITAR) {
    const v = r.slots[s0].slice()
    v.splice(pos, 1)
    slots[s0] = v
  } else slots[s0] = nuevo as number[]
  return slots
}

/**
 * La penalidad `nueva` no es peor que `actual`, salvo ruido de redondeo. Las penalidades son del orden
 * de la de dejar una parada afuera (1e8) y suman varias cuentas con decimales: el último decimal
 * cambia según el orden en que se suman (por ejemplo, al permutar vueltas), y una tolerancia fija
 * de 1e-9 rechazaba cambios que en la cuenta dejan todo igual. La tolerancia relativa (1e-12) es
 * mucho menor que cualquier empeoramiento real: el más chico es un centésimo de kg de más (1e-4 de
 * la penalidad) o un segundo más de extra (≈ 2e-4).
 */
export function noEmpeora(nueva: number, actual: number): boolean {
  return nueva <= actual + 1e-9 + Math.abs(actual) * 1e-12
}

/**
 * Prueba un cambio: estricto si la ruta no tiene violaciones; si ya tiene (por algo fijado a la
 * fuerza), se acepta mientras no empeore las penalidades. Todas crecen con la violación (minutos
 * tarde, minutos de extra de más, bultos y kg de más en cada vuelta, vueltas de más, paradas sin la
 * habilidad): meter algo libre en una vuelta que ya se pasa, o abrirle otra vuelta de más, la sube.
 */
export function probarCambio(m: Modelo, r: Ruta, s0: number, op: number, pos: number, ins: number, nuevo: number[] | null, out: Sim): boolean {
  if (r.sim.penal <= 0) return evaluarCambio(m, r, s0, op, pos, ins, nuevo, out)
  if (op === INSERTAR && !m.puede[ins * m.J + r.jc.idx] && m.fijaJ[ins] !== r.jc.idx) return false
  simularCompleto(m, r.jc, slotsConCambio(r, s0, op, pos, ins, nuevo), out, null)
  return noEmpeora(out.penal, r.sim.penal)
}

/** Prueba una ruta con slots arbitrarios contra la actual (misma regla que probarCambio). */
export function probarSlots(m: Modelo, r: Ruta, slots: number[][], out: Sim): boolean {
  simularCompleto(m, r.jc, slots, out, null)
  if (r.sim.penal <= 0) return out.penal <= 0
  return noEmpeora(out.penal, r.sim.penal)
}
