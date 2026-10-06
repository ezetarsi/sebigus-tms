import { describe, expect, it } from 'vitest'
import { barajar, crearAzar, entero } from './azar'
import { costoObjetivo, evaluarJornada } from './evaluar'
import { INSERTAR, QUITAR, REEMPLAZAR, compilar, evaluarCambio, nuevaRuta, probarCambio, probarSlots, simVacia, simularCompleto, slotsConCambio } from './modelo'
import { jornadaPrueba, problemaPrueba } from './problemas-prueba'
import type { JornadaOpt, ProblemaRuteo } from './tipos'

/** Rutas al azar (pueden violar cosas: la simulación completa tiene que coincidir igual). */
function rutasAlAzar(semilla: number, cambios: Partial<JornadaOpt>) {
  const p = problemaPrueba({ paradas: 30, jornadas: 3, semilla, conVentanas: 0.5, jornada: { vueltasMax: 3, ...cambios } })
  const m = compilar(p)
  const azar = crearAzar(semilla * 31)
  const slots = m.jornadas.map((jc) => Array.from({ length: jc.nSlots }, () => [] as number[]))
  for (let x = 0; x < m.n; x++) {
    const r = entero(azar, m.J)
    slots[r][entero(azar, slots[r].length)].push(x)
  }
  return { p, m, slots, azar }
}

describe('modelo rápido = evaluarJornada', () => {
  for (const [nombre, cambios] of [
    ['fin en la última entrega', { finModo: 'ultima_entrega' as const }],
    ['fin en el depósito', { finModo: 'deposito' as const }],
    ['carga por bulto y redondeo exacto', { cargaMinPorBulto: 0.4, redondeoExtra: { tipo: 'exacto' as const } }],
    ['no citada, hora arriba y costo por km', { citada: false, redondeoExtra: { tipo: 'hora_arriba' as const, toleranciaMin: 5 }, costoKm: 120 }],
  ] as const) {
    it(`simulación completa: ${nombre}`, () => {
      for (let semilla = 1; semilla <= 5; semilla++) {
        const { p, m, slots } = rutasAlAzar(semilla, cambios)
        const planes = p.jornadas.map((j, r) => evaluarJornada(p, j, slots[r].map((v) => v.map((x) => p.paradas[x]))))
        let objetivo = 0
        m.jornadas.forEach((jc, r) => {
          const ruta = nuevaRuta(m, jc, slots[r])
          const plan = planes[r]
          expect(ruta.sim.fin).toBeCloseTo(plan.fin, 9)
          expect(ruta.sim.metros).toBeCloseTo(plan.metros, 6)
          expect(ruta.sim.extraMin).toBeCloseTo(plan.extraMin, 9)
          expect(ruta.sim.costo).toBeCloseTo(plan.costo.total, 6)
          objetivo += ruta.sim.obj
        })
        expect(objetivo).toBeCloseTo(costoObjetivo(p, planes, []), 3)
      }
    })
  }

  it('la evaluación incremental (insertar, quitar, reemplazar) da lo mismo que simular todo', () => {
    let comparadas = 0
    for (const finModo of ['ultima_entrega', 'deposito'] as const) {
      for (let semilla = 1; semilla <= 6; semilla++) {
        // Rutas sin violaciones: pocas paradas por jornada y holgura de sobra.
        const p = problemaPrueba({ paradas: 24, jornadas: 4, semilla, conVentanas: 0.4, jornada: { finModo, vueltasMax: 3, extraMaxMin: 600 } })
        const m = compilar(p)
        const azar = crearAzar(semilla)
        const slots = m.jornadas.map((jc) => Array.from({ length: jc.nSlots }, () => [] as number[]))
        const libres: number[] = []
        for (let x = 0; x < m.n; x++) {
          const r = entero(azar, m.J)
          const s = entero(azar, slots[r].length)
          const prueba = slots[r].map((v) => v.slice())
          prueba[s].splice(entero(azar, prueba[s].length + 1), 0, x)
          const sim = simVacia()
          simularCompleto(m, m.jornadas[r], prueba, sim, null)
          if (sim.penal === 0) slots[r] = prueba
          else libres.push(x)
        }
        const rutas = m.jornadas.map((jc, r) => nuevaRuta(m, jc, slots[r]))
        const rapida = simVacia()
        const completa = simVacia()
        for (const ruta of rutas) {
          expect(ruta.sim.penal).toBe(0)
          for (let s = 0; s < ruta.slots.length; s++) {
            const casos: [number, number, number, number[] | null][] = []
            for (const x of libres) for (let pos = 0; pos <= ruta.slots[s].length; pos++) casos.push([INSERTAR, pos, x, null])
            for (let pos = 0; pos < ruta.slots[s].length; pos++) casos.push([QUITAR, pos, -1, null])
            casos.push([REEMPLAZAR, 0, -1, ruta.slots[s].slice().reverse()])
            casos.push([REEMPLAZAR, 0, -1, []])
            for (const [op, pos, x, nuevo] of casos) {
              const ok = evaluarCambio(m, ruta, s, op, pos, x, nuevo, rapida)
              simularCompleto(m, ruta.jc, slotsConCambio(ruta, s, op, pos, x, nuevo), completa, null)
              expect(ok, `op ${op} slot ${s} pos ${pos}`).toBe(completa.penal === 0)
              if (ok) {
                expect(rapida.fin).toBeCloseTo(completa.fin, 9)
                expect(rapida.metros).toBeCloseTo(completa.metros, 6)
                expect(rapida.obj).toBeCloseTo(completa.obj, 6)
                expect(rapida.forma).toBeCloseTo(completa.forma, 6)
              }
              comparadas++
            }
          }
        }
      }
    }
    expect(comparadas).toBeGreaterThan(500)
  })
})

/**
 * Paradas en el mismo punto: el orden no cambia ni horarios ni km, así que en una jornada que ya viene
 * sobrecargada por kg la penalidad tiene que ser la misma en cualquier orden.
 */
function sobrecargadaPorKg(semilla: number, vueltas: number) {
  const azar = crearAzar(semilla)
  const n = 8 * vueltas
  const p: ProblemaRuteo = {
    jornadas: [jornadaPrueba('j1', { capacidadKg: 1000, capacidadBultos: 10_000, vueltasMax: vueltas, extraMaxMin: 10_000, cargaMin: 0 })],
    paradas: Array.from({ length: n }, (_, i) => ({
      id: `p${i + 1}`,
      nodo: 1,
      bultos: 1,
      // kg con dos decimales, como la suma de los remitos: 8 por vuelta, siempre más de 1000.
      kg: Math.round((130 + azar() * 120) * 100) / 100,
      atencionMin: 5,
      ventanas: [],
      requiere: [],
      prioridad: 1 as const,
    })),
    matriz: { duracion: [[0, 600], [600, 0]], distancia: [[0, 5000], [5000, 0]] },
    trafico: [],
    objetivo: { penalidadSinAsignar: 1e8, pesoKm: 100, pesoBalance: 0 },
    tiempoLimiteMs: 1000,
    semilla: 1,
  }
  const m = compilar(p)
  const slots = Array.from({ length: vueltas }, (_, v) => Array.from({ length: 8 }, (_, k) => v * 8 + k))
  return { m, azar, ruta: nuevaRuta(m, m.jornadas[0], slots) }
}

describe('una jornada sobrecargada por kg se puede reordenar', () => {
  it('invertir o barajar la vuelta no cambia la penalidad, y probarCambio/probarSlots lo aceptan', () => {
    // Antes la suma de kg con decimales daba distinta en el último decimal según el orden, la penalidad
    // (1 % de 1e8 por kg) cambiaba hasta 1e-7 y la tolerancia fija de 1e-9 rechazaba casi la mitad de
    // los 2-opt, or-opt y permutaciones de vueltas que no empeoraban nada.
    const out = simVacia()
    for (let semilla = 1; semilla <= 300; semilla++) {
      const { m, azar, ruta } = sobrecargadaPorKg(semilla, 1)
      expect(ruta.sim.penal).toBeGreaterThan(0)
      const seq = ruta.slots[0]
      for (const otro of [seq.slice().reverse(), barajar(azar, seq.slice())]) {
        expect(probarSlots(m, ruta, [otro], out), `semilla ${semilla}`).toBe(true)
        expect(out.penal).toBe(ruta.sim.penal)
        expect(probarCambio(m, ruta, 0, REEMPLAZAR, 0, -1, otro, out), `semilla ${semilla}`).toBe(true)
      }
    }
  })

  it('permutar vueltas sobrecargadas no cambia la penalidad', () => {
    const out = simVacia()
    for (let semilla = 1; semilla <= 300; semilla++) {
      const { m, ruta } = sobrecargadaPorKg(semilla, 3)
      for (const orden of [[2, 1, 0], [1, 2, 0], [0, 2, 1]]) {
        expect(probarSlots(m, ruta, orden.map((v) => ruta.slots[v]), out), `semilla ${semilla} orden ${orden}`).toBe(true)
      }
    }
  })

  it('lo que empeora de verdad se sigue rechazando: un centésimo de kg de más', () => {
    const out = simVacia()
    for (let semilla = 1; semilla <= 50; semilla++) {
      const { m, ruta } = sobrecargadaPorKg(semilla, 1)
      const x = ruta.slots[0][3]
      const kg = m.kg[x]
      m.kg[x] = kg + 0.01
      expect(probarSlots(m, ruta, [ruta.slots[0].slice().reverse()], out)).toBe(false)
      expect(probarCambio(m, ruta, 0, REEMPLAZAR, 0, -1, ruta.slots[0].slice(), out)).toBe(false)
      m.kg[x] = kg
    }
  })
})
