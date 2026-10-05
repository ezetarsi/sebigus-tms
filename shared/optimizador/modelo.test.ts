import { describe, expect, it } from 'vitest'
import { crearAzar, entero } from './azar'
import { costoObjetivo, evaluarJornada } from './evaluar'
import { INSERTAR, QUITAR, REEMPLAZAR, compilar, evaluarCambio, nuevaRuta, simVacia, simularCompleto, slotsConCambio } from './modelo'
import { problemaPrueba } from './problemas-prueba'
import type { JornadaOpt } from './tipos'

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
