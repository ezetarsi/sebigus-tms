import { describe, expect, it, vi } from 'vitest'
import { cumpleRequisitos } from '../requisitos'
import { costoObjetivo, evaluarAsignacion, evaluarJornada } from './evaluar'
import { factible, optimizar, optimizarOrden } from './optimizar'
import { jornadaPrueba, matrizDePuntos, problemaPrueba } from './problemas-prueba'
import type { AsignacionManual, JornadaOpt, JornadaPlan, ParadaOpt, ProblemaRuteo, SolucionRuteo } from './tipos'

/** La versión inicial del optimizador (inserción más barata, las más lejanas primero): la vara mínima. */
function greedyInicial(problema: ProblemaRuteo): SolucionRuteo {
  const porId = new Map(problema.paradas.map((p) => [p.id, p]))
  const rutas = new Map<string, ParadaOpt[][]>(problema.jornadas.map((j) => [j.id, [[]]]))
  const libres = problema.paradas.slice().sort((a, b) => problema.matriz.duracion[0][b.nodo] - problema.matriz.duracion[0][a.nodo] || b.prioridad - a.prioridad)
  const sinAsignar: { id: string; motivo: string }[] = []
  const actual = new Map(problema.jornadas.map((j) => [j.id, evaluarJornada(problema, j, rutas.get(j.id)!)]))
  for (const p of libres) {
    let mejor: { j: JornadaOpt; vi: number; pos: number; delta: number; plan: JornadaPlan } | null = null
    for (const j of problema.jornadas) {
      if (!cumpleRequisitos(p.requiere, j.habilidades)) continue
      const r = rutas.get(j.id)!
      const antes = actual.get(j.id)!.costo.total + (actual.get(j.id)!.metros / 1000) * problema.objetivo.pesoKm
      for (let vi = 0; vi < Math.min(j.vueltasMax, r.length + 1); vi++) {
        for (let pos = 0; pos <= (r[vi] ?? []).length; pos++) {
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
      sinAsignar.push({ id: p.id, motivo: '' })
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
    iteraciones: 0,
    ms: 0,
  }
}

/** Todo lo que tiene que cumplir cualquier respuesta del optimizador. */
function verificar(p: ProblemaRuteo, s: SolucionRuteo, estricto = true): Map<string, string | null> {
  const donde = new Map<string, string | null>()
  for (const plan of s.jornadas) {
    for (const v of plan.vueltas) {
      for (const pp of v.paradas) {
        expect(donde.has(pp.id), `la parada ${pp.id} está dos veces`).toBe(false)
        donde.set(pp.id, plan.jornadaId)
      }
    }
  }
  for (const x of s.sinAsignar) {
    expect(donde.has(x.id)).toBe(false)
    expect(x.motivo.length).toBeGreaterThan(0)
    donde.set(x.id, null)
  }
  expect(donde.size).toBe(p.paradas.length)
  const porId = new Map(p.paradas.map((x) => [x.id, x]))
  s.jornadas.forEach((plan, i) => {
    const j = p.jornadas[i]
    expect(plan.jornadaId).toBe(j.id)
    if (estricto) expect(factible(plan, j), plan.avisos.join('; ')).toBe(true)
    // Sale de evaluarJornada: reevaluar la misma secuencia da lo mismo.
    const otra = evaluarJornada(p, j, plan.vueltas.map((v) => v.paradas.map((pp) => porId.get(pp.id)!)))
    expect(otra.costo.total).toBeCloseTo(plan.costo.total, 6)
    expect(otra.fin).toBeCloseTo(plan.fin, 9)
  })
  expect(s.objetivo).toBeCloseTo(costoObjetivo(p, s.jornadas, s.sinAsignar.map((x) => porId.get(x.id)!)), 3)
  return donde
}

const usadas = (s: SolucionRuteo) => s.jornadas.filter((j) => j.paradas > 0)

describe('optimizar', () => {
  it('siempre devuelve un plan factible, sin paradas repetidas y que sale de evaluarJornada', () => {
    const variantes: Partial<JornadaOpt>[] = [
      {},
      { finModo: 'deposito' },
      { citada: false, vueltasMax: 1 },
      { capacidadBultos: 120, vueltasMax: 3, extraMaxMin: 0 },
      { cargaMinPorBulto: 0.2, redondeoExtra: { tipo: 'hora_arriba', toleranciaMin: 10 } },
      { redondeoExtra: { tipo: 'exacto' }, costoKm: 150 },
    ]
    variantes.forEach((jornada, i) => {
      const p = problemaPrueba({ paradas: 35, jornadas: 3, semilla: i + 1, conVentanas: 0.4, jornada, iteracionesMax: 250, tiempoLimiteMs: 20_000 })
      verificar(p, optimizar(p))
    })
  })

  it('respeta lo fijado: jornada, vuelta y orden (aunque no entre sin violar algo)', () => {
    const p = problemaPrueba({ paradas: 30, jornadas: 3, semilla: 3, iteracionesMax: 300, tiempoLimiteMs: 20_000 })
    const fijar = (id: string, c: Partial<ParadaOpt>) => Object.assign(p.paradas.find((x) => x.id === id)!, c)
    fijar('p1', { fijaJornada: 'j2' })
    fijar('p2', { fijaJornada: 'j2' })
    fijar('p3', { fijaJornada: 'j3', fijaVuelta: 2 })
    fijar('p4', { fijaJornada: 'j1', fijaVuelta: 1, fijaOrden: 3 })
    fijar('p5', { fijaJornada: 'j1', fijaVuelta: 1, fijaOrden: 1 })
    fijar('p6', { fijaJornada: 'j1', fijaVuelta: 1, fijaOrden: 2 })
    // Una fijada a un vehículo que no tiene lo que pide: se queda igual (manda el analista).
    fijar('p7', { fijaJornada: 'j3', requiere: ['semi'] })
    const s = optimizar(p)
    const donde = verificar(p, s, false)
    expect(donde.get('p1')).toBe('j2')
    expect(donde.get('p2')).toBe('j2')
    expect(donde.get('p3')).toBe('j3')
    expect(donde.get('p7')).toBe('j3')
    const j3 = s.jornadas[2]
    // La vuelta 2 fijada es la segunda vuelta con paradas (o la única, si la primera quedó vacía).
    const vueltaP3 = j3.vueltas.find((v) => v.paradas.some((x) => x.id === 'p3'))!
    expect(vueltaP3.numero).toBe(j3.vueltas.length)
    const v1 = s.jornadas[0].vueltas[0].paradas.map((x) => x.id)
    const ordenFijas = v1.filter((id) => ['p4', 'p5', 'p6'].includes(id))
    expect(ordenFijas).toEqual(['p5', 'p6', 'p4'])
    // Lo único que viola algo es la fijada sin habilidad.
    for (const plan of s.jornadas) {
      for (const a of plan.avisos) expect(a).toContain('p7')
    }
  })

  it('con un plan inicial, las fijadas quedan en el orden del analista y nunca da algo peor que ese plan', () => {
    const p = problemaPrueba({ paradas: 25, jornadas: 3, semilla: 5, iteracionesMax: 0, tiempoLimiteMs: 20_000 })
    const base = optimizar({ ...p, iteracionesMax: 200 })
    const inicial: AsignacionManual[] = base.jornadas.map((j) => ({ jornadaId: j.jornadaId, vueltas: j.vueltas.map((v) => v.paradas.map((x) => x.id)) }))
    const manual = evaluarAsignacion(p, inicial)
    const s = optimizar(p, inicial)
    verificar(p, s)
    expect(s.objetivo).toBeLessThanOrEqual(manual.objetivo + 1e-6)
  })

  it('es determinístico: mismo problema, misma semilla, misma respuesta', () => {
    const p = problemaPrueba({ paradas: 40, jornadas: 4, semilla: 11, conVentanas: 0.3, jornada: { citada: false }, iteracionesMax: 400, tiempoLimiteMs: 60_000 })
    const a = optimizar(p)
    const b = optimizar(p)
    expect(JSON.stringify({ ...a, ms: 0 })).toBe(JSON.stringify({ ...b, ms: 0 }))
    expect(a.iteraciones).toBe(400)
  })

  it('el reloj no cambia la respuesta si se completan las iteraciones antes del límite de tiempo', () => {
    // Una máquina rápida (el reloj no avanza) y una cargada (desde el arranque ya va por el 90 % del
    // límite, pero nunca lo alcanza): las dos hacen todas las iteraciones y tienen que coincidir.
    const conReloj = <T>(fraccion: number, limite: number, f: () => T): T => {
      let llamadas = 0
      const reloj = vi.spyOn(Date, 'now').mockImplementation(() => 1_000_000 + (llamadas++ === 0 ? 0 : fraccion * limite))
      try {
        return f()
      } finally {
        reloj.mockRestore()
      }
    }
    const firma = (s: SolucionRuteo) => ({ rutas: s.jornadas.map((j) => j.vueltas.map((v) => v.paradas.map((x) => x.id).join(' '))), sinAsignar: s.sinAsignar, objetivo: s.objetivo })
    // Con 3 s entran las 300 iteraciones; con 50 ms se estima que no, y enfría antes (sigue igual de fijo).
    for (const limite of [3000, 50]) {
      for (const semilla of [1, 2, 5, 7]) {
        const p = problemaPrueba({ paradas: 30, jornadas: 3, semilla, conVentanas: 0.3, iteracionesMax: 300, tiempoLimiteMs: limite })
        const rapida = conReloj(0, limite, () => optimizar(p))
        const lenta = conReloj(0.9, limite, () => optimizar(p))
        expect(rapida.iteraciones).toBe(300)
        expect(lenta.iteraciones).toBe(300)
        expect(firma(lenta), `límite ${limite} ms, semilla ${semilla}`).toEqual(firma(rapida))
      }
    }
  })

  it('es mejor o igual que el greedy de la versión inicial', () => {
    for (let semilla = 1; semilla <= 5; semilla++) {
      for (const jornada of [{}, { citada: false }, { finModo: 'deposito' as const, extraMaxMin: 0 }]) {
        const p = problemaPrueba({ paradas: 30, jornadas: 3, semilla, conVentanas: 0.3, bultos: [5, 30], jornada, iteracionesMax: 200, tiempoLimiteMs: 20_000 })
        const g = greedyInicial(p)
        const s = optimizar(p)
        expect(s.objetivo).toBeLessThanOrEqual(g.objetivo + 1e-6)
      }
    }
  })

  it('150 paradas y 8 jornadas: termina dentro del tiempo y entra todo', () => {
    const p = problemaPrueba({ paradas: 150, jornadas: 8, semilla: 2, radioKm: 12, bultos: [5, 20], jornada: { vueltasMax: 3 }, tiempoLimiteMs: 2500 })
    const s = optimizar(p)
    verificar(p, s)
    expect(s.ms).toBeLessThan(2500 + 400)
    expect(s.sinAsignar).toEqual([])
    expect(s.iteraciones).toBeGreaterThan(50)
  })

  it('no usa camiones no citados si con los citados alcanza', () => {
    const p = problemaPrueba({ paradas: 20, jornadas: 4, semilla: 4, radioKm: 8, iteracionesMax: 300, tiempoLimiteMs: 20_000 })
    p.jornadas[2].citada = false
    p.jornadas[3].citada = false
    const s = optimizar(p)
    verificar(p, s)
    expect(s.jornadas[2].paradas + s.jornadas[3].paradas).toBe(0)
    expect(s.costoTotal).toBeLessThan(3 * 676_141)
  })

  it('sin citar ninguno, decide cuántos camiones hacen falta', () => {
    const p = problemaPrueba({ paradas: 12, jornadas: 4, semilla: 6, radioKm: 3, bultos: [5, 12], jornada: { citada: false }, iteracionesMax: 300, tiempoLimiteMs: 20_000 })
    const s = optimizar(p)
    verificar(p, s)
    expect(usadas(s)).toHaveLength(1)
  })

  it('prefiere terminar dentro de las 8 horas: reparte antes que pagar extra', () => {
    // 14 entregas de 30 minutos cerca del depósito: un camión solo necesita más de 1 h extra.
    const puntos: [number, number][] = [[0, 0]]
    const paradas: ParadaOpt[] = []
    for (let i = 0; i < 14; i++) {
      puntos.push([Math.cos(i) * 4, Math.sin(i) * 4])
      paradas.push({ id: `p${i + 1}`, nodo: i + 1, bultos: 5, atencionMin: 30, ventanas: [], requiere: [], prioridad: 1 })
    }
    const p: ProblemaRuteo = {
      jornadas: [jornadaPrueba('j1'), jornadaPrueba('j2')],
      paradas,
      matriz: matrizDePuntos(puntos),
      trafico: [],
      objetivo: { penalidadSinAsignar: 1e8, pesoKm: 100, pesoBalance: 0 },
      tiempoLimiteMs: 20_000,
      iteracionesMax: 300,
      semilla: 1,
    }
    const uno = evaluarJornada(p, p.jornadas[0], [paradas])
    expect(uno.extraMin).toBeGreaterThan(60)
    const s = optimizar(p)
    verificar(p, s)
    expect(s.jornadas.every((j) => j.extraPagaMin === 0)).toBe(true)
    expect(usadas(s)).toHaveLength(2)
  })

  it('con fin en la última entrega no paga el regreso: termina antes que con fin en el depósito', () => {
    const base = { paradas: 30, jornadas: 3, semilla: 8, iteracionesMax: 300, tiempoLimiteMs: 20_000 }
    const ult = optimizar(problemaPrueba({ ...base, jornada: { finModo: 'ultima_entrega' } }))
    const dep = optimizar(problemaPrueba({ ...base, jornada: { finModo: 'deposito' } }))
    const pago = (s: SolucionRuteo) => s.jornadas.reduce((a, j) => a + j.pagoMin, 0)
    expect(pago(ult)).toBeLessThan(pago(dep))
    for (const j of usadas(ult)) {
      const ultima = j.vueltas[j.vueltas.length - 1]
      expect(ultima.regreso).toBeNull()
      expect(j.fin).toBeCloseTo(ultima.paradas[ultima.paradas.length - 1].salida, 9)
    }
  })

  it('usa una segunda vuelta cuando la carga no entra en una', () => {
    const p = problemaPrueba({ paradas: 12, jornadas: 1, semilla: 9, radioKm: 6, bultos: [12, 18], jornada: { capacidadBultos: 100, vueltasMax: 2 }, iteracionesMax: 200, tiempoLimiteMs: 20_000 })
    const total = p.paradas.reduce((a, x) => a + x.bultos, 0)
    expect(total).toBeGreaterThan(100)
    const s = optimizar(p)
    verificar(p, s)
    expect(s.sinAsignar).toEqual([])
    expect(s.jornadas[0].vueltas).toHaveLength(2)
    for (const v of s.jornadas[0].vueltas) expect(v.bultos).toBeLessThanOrEqual(100)
  })

  it('habilidades: va sólo en el vehículo que la tiene; si ninguno, queda afuera con el motivo', () => {
    const p = problemaPrueba({ paradas: 10, jornadas: 2, semilla: 10, iteracionesMax: 100, tiempoLimiteMs: 20_000 })
    p.jornadas[1].habilidades = ['semi']
    p.paradas[0].requiere = ['semi']
    p.paradas[1].requiere = ['once']
    const s = optimizar(p)
    const donde = verificar(p, s)
    expect(donde.get('p1')).toBe('j2')
    expect(s.sinAsignar).toEqual([{ id: 'p2', motivo: 'Ningún vehículo tiene lo que pide (once)' }])
  })

  it('los requisitos "no_*" piden que el vehículo NO tenga eso: "no entra semi" va en cualquiera que no sea semi', () => {
    const p = problemaPrueba({ paradas: 8, jornadas: 2, semilla: 15, iteracionesMax: 100, tiempoLimiteMs: 20_000 })
    p.jornadas[0].habilidades = ['semi']
    p.jornadas[1].habilidades = ['entra_caba']
    p.paradas[0].requiere = ['no_semi']
    p.paradas[1].requiere = ['no_semi', 'entra_caba']
    // Ninguno es semi: cualquiera sirve (antes ninguno, porque nadie "tenía" no_semi).
    p.paradas[2].requiere = ['no_once']
    const s = optimizar(p)
    const donde = verificar(p, s)
    expect(s.sinAsignar).toEqual([])
    expect(donde.get('p1')).toBe('j2')
    expect(donde.get('p2')).toBe('j2')
    // Si todos son semi, no hay a dónde mandarla.
    p.jornadas[1].habilidades = ['semi', 'entra_caba']
    const t = optimizar(p)
    verificar(p, t)
    expect(t.sinAsignar).toEqual([
      { id: 'p1', motivo: 'Ningún vehículo tiene lo que pide (no_semi)' },
      { id: 'p2', motivo: 'Ningún vehículo tiene lo que pide (no_semi, entra_caba)' },
    ])
  })

  it('una ventana a la tarde no deja el camión horas esperando en la puerta: hace antes las entregas de al lado', () => {
    // NUEVA ROMA (14 a 17 h) y tres vecinos a 100–200 m, sobre la misma calle. Por km da lo mismo ir primero a la de
    // la ventana y esperar; con el minuto pago en el objetivo, la de la ventana va última y el día termina antes.
    const puntos: [number, number][] = [[0, 0], [3, 0], [3, -0.1], [3, 0.15], [3, 0.25]]
    const pa = (id: string, nodo: number, c: Partial<ParadaOpt> = {}): ParadaOpt => ({ id, nodo, bultos: 20, atencionMin: 16, ventanas: [], requiere: [], prioridad: 1, ...c })
    const problema: ProblemaRuteo = {
      jornadas: [jornadaPrueba('A', { vueltasMax: 1 })],
      paradas: [pa('roma', 2, { ventanas: [{ desde: 14 * 60, hasta: 17 * 60 }] }), pa('chen', 1), pa('goods', 3), pa('medina', 4)],
      matriz: matrizDePuntos(puntos),
      trafico: [],
      objetivo: { penalidadSinAsignar: 1e8, pesoKm: 150, pesoBalance: 0, pesoMinuto: 20 },
      tiempoLimiteMs: 20_000,
      iteracionesMax: 400,
      semilla: 1,
    }
    const s = optimizar(problema)
    verificar(problema, s)
    const plan = s.jornadas[0]
    const orden = plan.vueltas.flatMap((v) => v.paradas.map((x) => x.id))
    expect(orden).toHaveLength(4)
    expect(orden.at(-1)).toBe('roma')
    expect(plan.fin).toBeLessThanOrEqual(14 * 60 + 16 + 1)
    // El objetivo del optimizador y el de evaluar dicen lo mismo (con el minuto pago).
    expect(s.objetivo).toBeCloseTo(costoObjetivo(problema, s.jornadas, []), 3)
  })

  it('una sobrecarga que fijó el analista no le abre la puerta a más bultos: lo libre va a otra vuelta o a otro camión', () => {
    // A: f1 + f2 + f3 fijadas en la vuelta 1 con orden (210 bultos, entran 200). B lleva g1 (50).
    // x1 y x2 quedan al lado de las de A: antes se colaban en la vuelta ya sobrecargada (285 bultos).
    const puntos: [number, number][] = [[0, 0], [5, 0], [5.5, 0.5], [6, 0], [5.2, 0.2], [5.8, 0.3], [-5, 0]]
    const pa = (id: string, nodo: number, bultos: number, c: Partial<ParadaOpt> = {}): ParadaOpt => ({ id, nodo, bultos, atencionMin: 15, ventanas: [], requiere: [], prioridad: 1, ...c })
    const problema = (jornada: Partial<JornadaOpt>, fijas: ParadaOpt[], libres: ParadaOpt[]): ProblemaRuteo => ({
      jornadas: [jornadaPrueba('A', jornada), jornadaPrueba('B', jornada)],
      paradas: [...fijas, ...libres],
      matriz: matrizDePuntos(puntos),
      trafico: [],
      objetivo: { penalidadSinAsignar: 1e8, pesoKm: 100, pesoBalance: 0 },
      tiempoLimiteMs: 20_000,
      iteracionesMax: 300,
      semilla: 1,
    })
    /** Las vueltas sobrecargadas sólo pueden tener paradas fijadas a esa jornada. */
    const sinLibresEnSobrecarga = (p: ProblemaRuteo, s: SolucionRuteo) => {
      const fija = new Map(p.paradas.map((x) => [x.id, x.fijaJornada]))
      for (const plan of s.jornadas) {
        for (const v of plan.vueltas) {
          if (!v.sobrecarga) continue
          for (const pp of v.paradas) expect(fija.get(pp.id), `${pp.id} es libre y está en la vuelta ${v.numero} de ${plan.jornadaId} (${v.bultos} bultos)`).toBe(plan.jornadaId)
        }
      }
    }
    const fijas = [
      pa('f1', 1, 80, { fijaJornada: 'A', fijaVuelta: 1, fijaOrden: 1 }),
      pa('f2', 2, 70, { fijaJornada: 'A', fijaVuelta: 1, fijaOrden: 2 }),
      pa('f3', 3, 60, { fijaJornada: 'A', fijaVuelta: 1, fijaOrden: 3 }),
      pa('g1', 6, 50, { fijaJornada: 'B', fijaVuelta: 1, fijaOrden: 1 }),
    ]
    const libres = [pa('x1', 4, 40), pa('x2', 5, 35)]
    const p1 = problema({}, fijas, libres)
    const s1 = optimizar(p1)
    const d1 = verificar(p1, s1, false)
    sinLibresEnSobrecarga(p1, s1)
    expect(s1.sinAsignar).toEqual([])
    expect(s1.jornadas[0].vueltas.find((v) => v.paradas.some((x) => x.id === 'f1'))!.bultos).toBe(210)
    expect([d1.get('x1'), d1.get('x2')]).not.toContain(null)
    // Con una sola vuelta y capacidad 100: f1 + f2 (120) fijadas en A; la libre va a B, que está vacía.
    const p2 = problema({ vueltasMax: 1, capacidadBultos: 100 }, [pa('f1', 1, 60, { fijaJornada: 'A' }), pa('f2', 2, 60, { fijaJornada: 'A' })], [pa('x', 4, 30)])
    const s2 = optimizar(p2)
    const d2 = verificar(p2, s2, false)
    sinLibresEnSobrecarga(p2, s2)
    expect(d2.get('x')).toBe('B')
    // Con un plan inicial que ya las traía adentro, el sugerido las saca de la vuelta sobrecargada.
    const s3 = optimizar(p1, [{ jornadaId: 'A', vueltas: [['f1', 'x1', 'f2', 'x2', 'f3']] }, { jornadaId: 'B', vueltas: [['g1']] }])
    verificar(p1, s3, false)
    sinLibresEnSobrecarga(p1, s3)
    // Al azar: 6 fijadas que se pasan de la vuelta 1 de j1 (antes la jornada entera dejaba de controlar
    // la capacidad y se llenaba de libres hasta 400–500 bultos).
    for (let semilla = 1; semilla <= 4; semilla++) {
      const p = problemaPrueba({ paradas: 24, jornadas: 3, semilla, bultos: [20, 50], jornada: { capacidadBultos: 150 }, iteracionesMax: 150, tiempoLimiteMs: 20_000 })
      for (const x of p.paradas.slice(0, 6)) Object.assign(x, { fijaJornada: 'j1', fijaVuelta: 1 })
      const s = optimizar(p)
      verificar(p, s, false)
      sinLibresEnSobrecarga(p, s)
    }
  })

  it('vueltas de más fijadas por el analista: lo libre no abre otra vuelta en ese camión', () => {
    // A sale una sola vez, pero el analista fijó paradas (llenas) en sus vueltas 2 y 3. La libre x, al
    // lado del depósito, no tiene que sumarle una tercera vuelta a A: va en la segunda vuelta de B,
    // aunque eso obligue a B a volver a cargar.
    const puntos: [number, number][] = [[0, 0], [4, 0], [4, 1], [0.5, 0.5], [-6, 0]]
    const pa = (id: string, nodo: number, bultos: number, c: Partial<ParadaOpt> = {}): ParadaOpt => ({ id, nodo, bultos, atencionMin: 15, ventanas: [], requiere: [], prioridad: 1, ...c })
    const p: ProblemaRuteo = {
      jornadas: [jornadaPrueba('A', { vueltasMax: 1 }), jornadaPrueba('B', { vueltasMax: 2 })],
      paradas: [pa('f1', 1, 200, { fijaJornada: 'A', fijaVuelta: 2 }), pa('f2', 2, 200, { fijaJornada: 'A', fijaVuelta: 3 }), pa('x', 3, 10), pa('g1', 4, 200, { fijaJornada: 'B', fijaVuelta: 1 })],
      matriz: matrizDePuntos(puntos),
      trafico: [],
      objetivo: { penalidadSinAsignar: 1e8, pesoKm: 100, pesoBalance: 0 },
      tiempoLimiteMs: 20_000,
      iteracionesMax: 200,
      semilla: 1,
    }
    const s = optimizar(p)
    const donde = verificar(p, s, false)
    expect(s.jornadas[0].vueltas).toHaveLength(2)
    expect(donde.get('x')).toBe('B')
    expect(s.jornadas[1].vueltas).toHaveLength(2)
  })

  it('explica por qué queda afuera una parada imposible', () => {
    const p = problemaPrueba({ paradas: 6, jornadas: 1, semilla: 12, iteracionesMax: 50, tiempoLimiteMs: 20_000 })
    p.paradas[0].ventanas = [{ desde: 420, hasta: 440 }] // la carga sola ya termina 7:45
    p.paradas[1].bultos = 500
    const s = optimizar(p)
    verificar(p, s)
    const motivos = Object.fromEntries(s.sinAsignar.map((x) => [x.id, x.motivo]))
    expect(motivos.p1).toBe('No se llega a tiempo a su horario de recepción')
    expect(motivos.p2).toBe('Lleva 500 bultos y no entra en ningún vehículo')
  })

  it('si no entran todas, deja afuera la de menor prioridad', () => {
    const p = problemaPrueba({ paradas: 2, jornadas: 1, semilla: 13, bultos: [80, 80], jornada: { capacidadBultos: 100, vueltasMax: 1 }, iteracionesMax: 50, tiempoLimiteMs: 20_000 })
    p.paradas[1].prioridad = 3
    const s = optimizar(p)
    expect(s.sinAsignar.map((x) => x.id)).toEqual(['p1'])
  })

  it('con peso de balance, reparte mejor las horas entre jornadas', () => {
    const p = problemaPrueba({ paradas: 24, jornadas: 3, semilla: 14, iteracionesMax: 300, tiempoLimiteMs: 20_000 })
    const desvio = (s: SolucionRuteo) => {
      const h = s.jornadas.map((j) => j.pagoMin)
      const media = h.reduce((a, b) => a + b, 0) / h.length
      return Math.sqrt(h.reduce((a, x) => a + (x - media) ** 2, 0) / h.length)
    }
    const sin = optimizar(p)
    const conBalance = { ...p, objetivo: { ...p.objetivo, pesoBalance: 5000 } }
    const con = optimizar(conBalance)
    verificar(conBalance, con)
    expect(desvio(con)).toBeLessThanOrEqual(desvio(sin) + 1e-6)
  })

  it('sin jornadas o sin paradas no se rompe', () => {
    const p = problemaPrueba({ paradas: 3, jornadas: 0, semilla: 1, tiempoLimiteMs: 1000 })
    const s = optimizar(p)
    expect(s.sinAsignar.map((x) => x.motivo)).toEqual(['No hay jornadas para asignarla', 'No hay jornadas para asignarla', 'No hay jornadas para asignarla'])
    const q = problemaPrueba({ paradas: 0, jornadas: 2, semilla: 1, tiempoLimiteMs: 1000 })
    const t = optimizar(q)
    expect(t.jornadas.every((j) => j.paradas === 0)).toBe(true)
    expect(t.costoTotal).toBe(2 * 676_141)
  })
})

describe('optimizarOrden', () => {
  // Puntos en fila: el mejor orden saliendo del depósito es de cerca a lejos.
  const puntos: [number, number][] = [[0, 0]]
  for (let i = 1; i <= 10; i++) puntos.push([i * 2, (i % 2) * 0.3])
  const paradas: ParadaOpt[] = Array.from({ length: 10 }, (_, i) => ({ id: `p${i + 1}`, nodo: i + 1, bultos: 5, atencionMin: 10, ventanas: [], requiere: [], prioridad: 1 }))
  const problema = (ps: ParadaOpt[] = paradas): ProblemaRuteo => ({
    jornadas: [jornadaPrueba('j1')],
    paradas: ps,
    matriz: matrizDePuntos(puntos),
    trafico: [],
    objetivo: { penalidadSinAsignar: 1e8, pesoKm: 100, pesoBalance: 0 },
    tiempoLimiteMs: 1000,
    semilla: 1,
  })

  it('ordena una vuelta corta probando todas las permutaciones', () => {
    const r = optimizarOrden(problema(), { jornadaId: 'j1', vueltas: [['p5', 'p1', 'p3', 'p2', 'p4']] })
    expect(r.vueltas).toEqual([['p1', 'p2', 'p3', 'p4', 'p5']])
  })

  it('ordena una vuelta larga con búsqueda local y no cambia qué lleva cada vuelta', () => {
    const r = optimizarOrden(problema(), { jornadaId: 'j1', vueltas: [['p10', 'p3', 'p7', 'p1', 'p9', 'p5', 'p2', 'p8', 'p6', 'p4'], ['x-no-existe']] })
    expect(r.vueltas[0]).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10'])
    expect(r.vueltas[1]).toEqual([])
  })

  it('respeta el orden fijo de las fijadas', () => {
    const ps = paradas.map((p) => (p.id === 'p4' ? { ...p, fijaJornada: 'j1', fijaOrden: 1 } : p.id === 'p2' ? { ...p, fijaJornada: 'j1', fijaOrden: 2 } : p))
    const r = optimizarOrden(problema(ps), { jornadaId: 'j1', vueltas: [['p1', 'p2', 'p3', 'p4', 'p5']] })
    const v = r.vueltas[0]
    expect(v.indexOf('p4')).toBeLessThan(v.indexOf('p2'))
    expect(v.slice().sort()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'])
  })

  it('una jornada que no existe vuelve igual', () => {
    const a = { jornadaId: 'nada', vueltas: [['p1']] }
    expect(optimizarOrden(problema(), a)).toBe(a)
  })
})
