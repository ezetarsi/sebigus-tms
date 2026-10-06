import { describe, expect, it } from 'vitest'
import { costoObjetivo, evaluarAsignacion, evaluarJornada, redondearExtra } from './evaluar'
import type { JornadaOpt, Matriz, ParadaOpt, ProblemaRuteo } from './tipos'

/**
 * Un mapa chico para hacer las cuentas a mano (minutos, simétrico):
 *   depósito–A 10, depósito–B 30, depósito–C 15, A–B 20, A–C 12, B–C 25.
 */
const MIN = [
  [0, 10, 30, 15],
  [10, 0, 20, 12],
  [30, 20, 0, 25],
  [15, 12, 25, 0],
]
const MTS = [
  [0, 5000, 15000, 7000],
  [5000, 0, 9000, 6000],
  [15000, 9000, 0, 12000],
  [7000, 6000, 12000, 0],
]
const matriz: Matriz = { duracion: MIN.map((f) => f.map((m) => m * 60)), distancia: MTS }

const P = 1_000_000
function problema(paradas: ParadaOpt[], jornadas: JornadaOpt[], trafico: ProblemaRuteo['trafico'] = []): ProblemaRuteo {
  return { jornadas, paradas, matriz, trafico, objetivo: { penalidadSinAsignar: P, pesoKm: 0, pesoBalance: 0 }, tiempoLimiteMs: 1000, semilla: 1 }
}

function jornada(c: Partial<JornadaOpt> = {}): JornadaOpt {
  return {
    id: 'j1',
    inicio: 420,
    cargaMin: 30,
    cargaMinPorBulto: 0,
    pagasMin: 480,
    extraMaxMin: 60,
    capacidadBultos: 100,
    vueltasMax: 2,
    finModo: 'deposito',
    costoServicio: 480_000,
    costoHoraExtra: 48_000,
    redondeoExtra: { tipo: 'exacto' },
    costoRegresoOperario: 15_000,
    costoKm: 0,
    citada: true,
    habilidades: [],
    ...c,
  }
}

function parada(id: string, nodo: number, bultos: number, atencionMin: number, c: Partial<ParadaOpt> = {}): ParadaOpt {
  return { id, nodo, bultos, atencionMin, ventanas: [], requiere: [], prioridad: 1, ...c }
}

const A = parada('A', 1, 10, 10)
const B = parada('B', 2, 20, 15)
const C = parada('C', 3, 30, 5)
const base = { matriz, trafico: [] }

describe('evaluarJornada', () => {
  it('calcula las ETAs, el regreso y el costo (fin en el depósito)', () => {
    const plan = evaluarJornada(base, jornada(), [[A, B]])
    const v = plan.vueltas[0]
    expect(v.salida).toBe(450) // 7:00 + 30 de carga
    expect(v.paradas.map((p) => [p.llegada, p.inicio, p.salida])).toEqual([
      [460, 460, 470],
      [490, 490, 505],
    ])
    expect(v.regreso).toBe(535)
    expect(plan.fin).toBe(535)
    expect(plan.pagoMin).toBe(115)
    expect(plan.extraMin).toBe(0)
    expect(plan.manejoMin).toBe(60)
    expect(plan.atencionMin).toBe(25)
    expect(plan.cargaMin).toBe(30)
    expect(plan.metros).toBe(29_000)
    expect(plan.regresoNoPagoMin).toBe(0)
    expect(plan.productividad).toBeCloseTo((30 + 25) / 480, 9)
    expect(plan.costo).toEqual({ servicio: 480_000, extra: 0, km: 0, regresoOperario: 0, total: 480_000 })
    expect(plan.avisos).toEqual([])
  })

  it('con fin en la última entrega no paga el regreso, lo informa y suma el Uber del operario', () => {
    const plan = evaluarJornada(base, jornada({ finModo: 'ultima_entrega' }), [[A, B]])
    expect(plan.fin).toBe(505)
    expect(plan.vueltas[0].regreso).toBeNull()
    expect(plan.regresoNoPagoMin).toBe(30)
    expect(plan.metros).toBe(14_000)
    expect(plan.manejoMin).toBe(30)
    expect(plan.costo.regresoOperario).toBe(15_000)
    expect(plan.costo.total).toBe(495_000)
  })

  it('espera si llega antes de la ventana y elige la primera ventana que sirve', () => {
    const conVentana = { ...B, ventanas: [{ desde: 500, hasta: 600 }] }
    const p1 = evaluarJornada(base, jornada(), [[A, conVentana]]).vueltas[0].paradas[1]
    expect([p1.llegada, p1.inicio, p1.esperaMin, p1.salida, p1.fueraDeVentana]).toEqual([490, 500, 10, 515, false])
    const dos = { ...B, ventanas: [{ desde: 400, hasta: 480 }, { desde: 520, hasta: 600 }] }
    const p2 = evaluarJornada(base, jornada(), [[A, dos]]).vueltas[0].paradas[1]
    expect([p2.inicio, p2.esperaMin]).toEqual([520, 30])
    const plan = evaluarJornada(base, jornada(), [[A, conVentana]])
    expect(plan.esperaMin).toBe(10)
    expect(plan.fin).toBe(545)
  })

  it('marca la llegada fuera de la ventana (sin esperar) y avisa', () => {
    const tarde = { ...B, ventanas: [{ desde: 400, hasta: 480 }] }
    const plan = evaluarJornada(base, jornada(), [[A, tarde]])
    const p = plan.vueltas[0].paradas[1]
    expect(p.fueraDeVentana).toBe(true)
    expect(p.inicio).toBe(490)
    expect(p.esperaMin).toBe(0)
    expect(plan.avisos.some((a) => a.includes('fuera del horario'))).toBe(true)
  })

  it('redondea la extra según la regla de la jornada', () => {
    // [A, B] con fin en el depósito tarda 115 min; achicando las horas pagas sale la extra.
    const extra = (pagasMin: number, regla: JornadaOpt['redondeoExtra']) => {
      const plan = evaluarJornada(base, jornada({ pagasMin, redondeoExtra: regla, extraMaxMin: 999 }), [[A, B]])
      return [plan.extraMin, plan.extraPagaMin, plan.costo.extra]
    }
    expect(extra(60, { tipo: 'exacto' })).toEqual([55, 55, 44_000])
    expect(extra(60, { tipo: 'hora_arriba', toleranciaMin: 10 })).toEqual([55, 60, 48_000])
    expect(extra(35, { tipo: 'hora_arriba', toleranciaMin: 10 })).toEqual([80, 120, 96_000])
    expect(extra(35, { tipo: 'hora_cercana', toleranciaMin: 10 })).toEqual([80, 60, 48_000])
    expect(extra(20, { tipo: 'hora_cercana', toleranciaMin: 10 })).toEqual([95, 120, 96_000])
    // Dentro de la tolerancia no se paga; apenas pasa, en hora_cercana se paga una hora entera.
    expect(extra(107, { tipo: 'hora_arriba', toleranciaMin: 10 })).toEqual([8, 0, 0])
    expect(extra(107, { tipo: 'hora_cercana', toleranciaMin: 10 })).toEqual([8, 0, 0])
    expect(extra(100, { tipo: 'hora_cercana', toleranciaMin: 10 })).toEqual([15, 60, 48_000])
  })

  it('redondearExtra: los bordes de cada regla', () => {
    expect(redondearExtra(0, { tipo: 'exacto' })).toBe(0)
    expect(redondearExtra(-5, { tipo: 'hora_arriba', toleranciaMin: 0 })).toBe(0)
    expect(redondearExtra(10, { tipo: 'hora_arriba', toleranciaMin: 10 })).toBe(0)
    expect(redondearExtra(10.5, { tipo: 'hora_arriba', toleranciaMin: 10 })).toBe(60)
    expect(redondearExtra(61, { tipo: 'hora_arriba', toleranciaMin: 10 })).toBe(120)
    expect(redondearExtra(89, { tipo: 'hora_cercana', toleranciaMin: 10 })).toBe(60)
    expect(redondearExtra(90, { tipo: 'hora_cercana', toleranciaMin: 10 })).toBe(120)
    expect(redondearExtra(150, { tipo: 'hora_cercana', toleranciaMin: 10 })).toBe(180)
  })

  it('las vueltas vuelven a cargar; con fin en la última entrega sólo la última no vuelve', () => {
    const dep = evaluarJornada(base, jornada(), [[A], [B]])
    expect(dep.vueltas.map((v) => [v.salida, v.regreso])).toEqual([
      [450, 480],
      [510, 585],
    ])
    expect(dep.vueltas[1].paradas[0].llegada).toBe(540)
    expect(dep.cargaMin).toBe(60)
    expect(dep.fin).toBe(585)
    const ult = evaluarJornada(base, jornada({ finModo: 'ultima_entrega' }), [[A], [B]])
    expect(ult.vueltas.map((v) => v.regreso)).toEqual([480, null])
    expect(ult.fin).toBe(555)
    expect(ult.regresoNoPagoMin).toBe(30)
    // Las vueltas vacías no cuentan (ni cargan).
    const conVacia = evaluarJornada(base, jornada(), [[], [A], []])
    expect(conVacia.vueltas).toHaveLength(1)
    expect(conVacia.vueltas[0].numero).toBe(1)
  })

  it('la carga por bulto alarga la salida', () => {
    const plan = evaluarJornada(base, jornada({ cargaMinPorBulto: 0.5 }), [[A, C]])
    expect(plan.vueltas[0].salida).toBe(420 + 30 + 0.5 * 40)
  })

  it('avisa la sobrecarga, la extra por encima del máximo y las vueltas de más', () => {
    const plan = evaluarJornada(base, jornada({ capacidadBultos: 25, pagasMin: 30, extraMaxMin: 60, vueltasMax: 1 }), [[A, B], [C]])
    expect(plan.vueltas[0].sobrecarga).toBe(true)
    expect(plan.vueltas[1].sobrecarga).toBe(true)
    expect(plan.avisos.some((a) => a.includes('lleva 30 bultos'))).toBe(true)
    expect(plan.avisos.some((a) => a.includes('Se pasa'))).toBe(true)
    expect(plan.avisos.some((a) => a.includes('vueltas'))).toBe(true)
  })

  it('el tráfico multiplica el manejo según la franja en que sale', () => {
    // Antes de las 7:40 el tránsito duplica; después, calle libre.
    const plan = evaluarJornada({ matriz, trafico: [{ desde: 0, hasta: 460, factor: 2 }] }, jornada(), [[A, B]])
    const [pa, pb] = plan.vueltas[0].paradas
    expect([pa.llegada, pa.salida]).toEqual([470, 480]) // sale 7:30: 10 min × 2
    expect(pb.llegada).toBe(500) // sale 8:00: 20 min × 1
    expect(plan.manejoMin).toBe(20 + 20 + 30)
  })

  it('una jornada no usada cuesta su servicio sólo si está citada', () => {
    expect(evaluarJornada(base, jornada({ citada: true }), [[]]).costo.total).toBe(480_000)
    expect(evaluarJornada(base, jornada({ citada: false }), [[]]).costo.total).toBe(0)
    expect(evaluarJornada(base, jornada({ citada: false, finModo: 'ultima_entrega' }), [[A]]).costo.total).toBe(495_000)
  })
})

describe('costoObjetivo', () => {
  it('suma costo, extra por encima del máximo, sobrecarga y lo que queda sin asignar (× prioridad)', () => {
    // [A, B] lleva 30 bultos y entran 25: la vuelta sobrecargada pesa P más 1 % por cada uno de los 5 de más.
    const j = jornada({ capacidadBultos: 25, pagasMin: 100, extraMaxMin: 5 })
    const prob = problema([A, B, { ...C, prioridad: 3 }], [j])
    const plan = evaluarJornada(prob, j, [[A, B]])
    expect(plan.extraMin).toBe(15)
    expect(costoObjetivo(prob, [plan], [prob.paradas[2]])).toBeCloseTo(480_000 + 15 * 48_000 / 60 + 10 * P * 0.01 + P * (1 + 0.01 * 5) + 3 * P, 6)
  })

  it('penaliza llegar fuera de la ventana (antes no lo hacía: un plan tarde salía igual de bueno)', () => {
    const j = jornada()
    const aTiempo = problema([A, B], [j])
    const tarde = problema([A, { ...B, ventanas: [{ desde: 400, hasta: 480 }] }], [j])
    const oA = costoObjetivo(aTiempo, [evaluarJornada(aTiempo, j, [[A, B]])], [])
    const oT = costoObjetivo(tarde, [evaluarJornada(tarde, j, [[tarde.paradas[0], tarde.paradas[1]]])], [])
    // Llega 8:10 y la ventana cerraba 8:00: 10 minutos tarde.
    expect(oT - oA).toBeCloseTo(10 * P * 0.01, 6)
  })

  it('penaliza mandar un vehículo sin la habilidad que pide la parada (antes sólo avisaba)', () => {
    const j = jornada()
    const semi = { ...C, requiere: ['semi'] }
    const prob = problema([A, semi], [j])
    const plan = evaluarJornada(prob, j, [[A, semi]])
    expect(plan.avisos.some((a) => a.startsWith('El vehículo no puede'))).toBe(true)
    expect(costoObjetivo(prob, [plan], [])).toBeCloseTo(plan.costo.total + P, 6)
  })

  it('"no_semi" (no entra semi): sólo avisa y penaliza si el vehículo ES semi', () => {
    const noSemi = { ...C, requiere: ['no_semi'] }
    const comun = jornada({ habilidades: ['entra_caba'] })
    const semi = jornada({ habilidades: ['semi', 'entra_caba'] })
    const prob = problema([A, noSemi], [comun])
    const bien = evaluarJornada(prob, comun, [[A, noSemi]])
    expect(bien.avisos).toEqual([])
    expect(costoObjetivo(prob, [bien], [])).toBeCloseTo(bien.costo.total, 6)
    const mal = evaluarJornada(prob, semi, [[A, noSemi]])
    expect(mal.avisos.some((a) => a.startsWith('El vehículo no puede') && a.includes('no_semi'))).toBe(true)
    expect(costoObjetivo({ ...prob, jornadas: [semi] }, [mal], [])).toBeCloseTo(mal.costo.total + P, 6)
  })

  it('la sobrecarga pesa más cuanto más se pasa, y en cada vuelta que se pasa', () => {
    // Entran 25: [A, B] lleva 30 (5 de más), [B, C] 50 (25 de más).
    const j = jornada({ capacidadBultos: 25 })
    const prob = problema([A, B, C], [j])
    const objetivo = (vueltas: ParadaOpt[][]) => {
      const plan = evaluarJornada(prob, j, vueltas)
      return costoObjetivo(prob, [plan], []) - plan.costo.total
    }
    expect(objetivo([[A, B]])).toBeCloseTo(P * (1 + 0.01 * 5), 6)
    expect(objetivo([[B, C]])).toBeCloseTo(P * (1 + 0.01 * 25), 6)
    expect(objetivo([[A, B], [B, C]])).toBeCloseTo(P * (2 + 0.01 * 30), 6)
    // Las vueltas de más también: una de más P, dos de más 2 P.
    const una = jornada({ vueltasMax: 1, extraMaxMin: 999 })
    const prob1 = problema([A, B, C], [una])
    const deMas = (vueltas: ParadaOpt[][]) => {
      const plan = evaluarJornada(prob1, una, vueltas)
      return costoObjetivo(prob1, [plan], []) - plan.costo.total
    }
    expect(deMas([[A], [B]])).toBeCloseTo(P, 6)
    expect(deMas([[A], [B], [C]])).toBeCloseTo(2 * P, 6)
  })

  it('evaluarAsignacion deja afuera lo que no está en ninguna jornada y no repite paradas', () => {
    const j1 = jornada({ id: 'j1' })
    const j2 = jornada({ id: 'j2' })
    const prob = problema([A, B, C], [j1, j2])
    const sol = evaluarAsignacion(prob, [
      { jornadaId: 'j1', vueltas: [['A', 'B']] },
      { jornadaId: 'j2', vueltas: [['B']] },
    ])
    expect(sol.jornadas[0].paradas).toBe(2)
    expect(sol.jornadas[1].paradas).toBe(0)
    expect(sol.sinAsignar.map((s) => s.id)).toEqual(['C'])
    expect(sol.objetivo).toBeCloseTo(sol.costoTotal + P, 6)
  })
})
