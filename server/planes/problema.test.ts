/**
 * El armado del problema del optimizador según el modo, la prioridad por antigüedad y la matriz
 * incremental.
 */
import { describe, expect, it } from 'vitest'
import { evaluarJornada } from '../../shared/optimizador/evaluar'
import type { Matriz } from '../../shared/optimizador/tipos'
import type { DestinoPlan, JornadaDia, MatrizPlan, PlanDia } from '../../shared/planes/tipos'
import { MotorDistancia } from '../geo/motores'
import type { LatLng, MotorRuteo } from '../geo/tipos'
import { prioridadDestino } from './dia'
import { CacheMatriz } from './matriz'
import { armarProblema } from './problema'

function destino(id: number, extra: Partial<DestinoPlan> = {}): DestinoPlan {
  return {
    id,
    nombre: `D${id}`,
    direccion: '',
    localidad: null,
    lat: -34.6,
    lng: -58.4,
    esExpreso: false,
    geoRevisar: false,
    geoPrecision: null,
    ventanas: [],
    requiere: [],
    telefono: null,
    notas: null,
    atencionMin: 12,
    bultos: 10 * id,
    kg: 0,
    remitos: 1,
    importe: 0,
    cargaMasVieja: null,
    cargaMasNueva: null,
    prioridad: 1,
    noEntregados: 0,
    fueraDeZona: false,
    tipos: ['reparto_propio'],
    ...extra,
  }
}

function jornada(id: number): JornadaDia {
  const opt = {
    id: String(id),
    inicio: 420,
    cargaMin: 45,
    cargaMinPorBulto: 0,
    pagasMin: 480,
    extraMaxMin: 0,
    capacidadBultos: 400,
    vueltasMax: 2,
    finModo: 'ultima_entrega' as const,
    costoServicio: 676_141,
    costoHoraExtra: 67_614,
    redondeoExtra: { tipo: 'hora_cercana' as const, toleranciaMin: 10 },
    costoRegresoOperario: 15_000,
    costoKm: 0,
    citada: false,
    habilidades: [],
  }
  return {
    id,
    color: '#df1484',
    estado: 'borrador',
    codigo: null,
    odooCitacionId: null,
    origen: 'tms',
    vehiculo: { id, nombre: `Camión ${id}`, patente: null, tipo: null },
    transportista: null,
    choferNombre: null,
    choferTelefono: null,
    notas: null,
    inicioMin: 420,
    cargaMin: 45,
    cargaMinPorBulto: 0,
    pagasMin: 480,
    extraMaxMin: 0,
    vueltasMax: 2,
    finModo: 'ultima_entrega',
    capacidadBultos: 400,
    capacidadKg: null,
    costoServicio: opt.costoServicio,
    costoHoraExtra: opt.costoHoraExtra,
    redondeo: opt.redondeoExtra,
    costoRegresoOperario: 15_000,
    costoKm: 0,
    opt,
    plan: null,
  }
}

const destinos = [destino(1), destino(2), destino(3), destino(4), destino(5, { lat: null, lng: null }), destino(6, { remitos: 0, bultos: 0 })]
const dto = {
  plan: { id: 1, fecha: '2026-10-06', estado: 'borrador', version: 1, confirmado: null, confirmadoPor: null, historico: false },
  deposito: { id: 1, nombre: 'PLS', direccion: '', lat: -34.67, lng: -58.42 },
  parametros: { inicioMin: 420, pagasMin: 480, extraMaxMin: 0, capacidadBultos: 400, costoServicio: 676_141, pctHoraExtra: 10, vueltasMax: 2, trafico: [], optimizarMs: 500 },
  jornadas: [jornada(10), jornada(20)],
  referencia: [],
  paradas: [],
  destinos,
  pedidos: [],
  fueraDelMapa: [],
  vehiculos: [],
  arranco: false,
} satisfies PlanDia
const n = 5
const matriz: MatrizPlan = {
  nodos: [1, 2, 3, 4, 6],
  duracion: Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => (i === j ? 0 : 600))),
  distancia: Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => (i === j ? 0 : 5000))),
  motor: 'prueba',
}
const asignacion = [
  { jornadaId: 10, vueltas: [[{ destinoId: 1, fija: true }, { destinoId: 2 }], [{ destinoId: 3, ordenFijo: true, fija: true }]] },
  { jornadaId: 20, vueltas: [] },
]

describe('armarProblema', () => {
  it('completar: lo asignado queda fijo con su vuelta y su orden; los pendientes van libres', () => {
    const a = armarProblema({ dto, matriz, asignacion, modo: 'completar', tiempoLimiteMs: 500 })
    const p = new Map(a.problema.paradas.map((x) => [x.id, x]))
    expect(p.get('1')).toMatchObject({ fijaJornada: '10', fijaVuelta: 1, fijaOrden: 1, nodo: 1, bultos: 10, atencionMin: 12 })
    expect(p.get('2')).toMatchObject({ fijaJornada: '10', fijaVuelta: 1, fijaOrden: 2 })
    expect(p.get('3')).toMatchObject({ fijaJornada: '10', fijaVuelta: 2, fijaOrden: 1 })
    expect(p.get('4')!.fijaJornada).toBeUndefined()
    // Sin punto o sin remitos no entran.
    expect(p.has('5')).toBe(false)
    expect(p.has('6')).toBe(false)
    expect(a.pendientes).toEqual([4])
    expect(a.inicial).toEqual([
      { jornadaId: '10', vueltas: [['1', '2'], ['3']] },
      { jornadaId: '20', vueltas: [] },
    ])
    // Los camiones del plan se dan por citados: usarlos no cuesta más.
    expect(a.problema.jornadas.every((j) => j.citada)).toBe(true)
  })

  it('reoptimizar: sólo respeta lo que fijó el analista', () => {
    const a = armarProblema({ dto, matriz, asignacion, modo: 'reoptimizar', tiempoLimiteMs: 500 })
    const p = new Map(a.problema.paradas.map((x) => [x.id, x]))
    expect(p.get('1')).toMatchObject({ fijaJornada: '10' })
    expect(p.get('1')!.fijaOrden).toBeUndefined()
    expect(p.get('2')!.fijaJornada).toBeUndefined()
    expect(p.get('3')).toMatchObject({ fijaJornada: '10', fijaVuelta: 2, fijaOrden: 1 })
  })

  it('menos camiones: no los da por citados', () => {
    const a = armarProblema({ dto, matriz, asignacion, modo: 'menos', tiempoLimiteMs: 500 })
    expect(a.problema.jornadas.every((j) => !j.citada)).toBe(true)
  })

  it('orden: no ofrece pendientes y fija cada parada a su vuelta', () => {
    const a = armarProblema({ dto, matriz, asignacion, modo: 'orden', tiempoLimiteMs: 500 })
    expect(a.pendientes).toEqual([])
    expect(a.problema.paradas.map((x) => x.id).sort()).toEqual(['1', '2', '3'])
    expect(a.problema.paradas.find((x) => x.id === '2')).toMatchObject({ fijaJornada: '10', fijaVuelta: 1 })
    expect(a.problema.paradas.find((x) => x.id === '2')!.fijaOrden).toBeUndefined()
  })

  it('sólo los camiones y pendientes pedidos', () => {
    const a = armarProblema({ dto, matriz, asignacion, modo: 'completar', jornadaIds: [20], destinoIds: [], tiempoLimiteMs: 500 })
    expect(a.problema.jornadas.map((j) => j.id)).toEqual(['20'])
    // Lo del camión 10 no se toca ni se ofrece.
    expect(a.problema.paradas).toEqual([])
  })

  it('el problema evalúa igual que la jornada a mano', () => {
    const a = armarProblema({ dto, matriz, asignacion, modo: 'completar', tiempoLimiteMs: 500 })
    const j = a.problema.jornadas[0]
    const ps = new Map(a.problema.paradas.map((x) => [x.id, x]))
    const plan = evaluarJornada(a.problema, j, [[ps.get('1')!, ps.get('2')!], [ps.get('3')!]])
    expect(plan.paradas).toBe(3)
    expect(plan.vueltas).toHaveLength(2)
    expect(plan.vueltas[1].salida).toBeGreaterThan(plan.vueltas[0].regreso!)
  })
})

describe('prioridad por antigüedad', () => {
  it('sube con los días de espera', () => {
    expect(prioridadDestino(1, '2026-10-05T12:00:00Z', '2026-10-06')).toBe(1)
    expect(prioridadDestino(1, '2026-10-03T12:00:00Z', '2026-10-06')).toBe(2)
    expect(prioridadDestino(1, '2026-09-28T12:00:00Z', '2026-10-06')).toBe(3)
    expect(prioridadDestino(3, null, '2026-10-06')).toBe(3)
  })
})

class MotorContado implements MotorRuteo {
  readonly nombre = 'contado'
  matrices = 0
  tablas: [number, number][] = []
  private base = new MotorDistancia()
  async matriz(ps: LatLng[]): Promise<Matriz> {
    this.matrices++
    return this.base.matriz(ps)
  }
  async tabla(os: LatLng[], ds: LatLng[]): Promise<Matriz> {
    this.tablas.push([os.length, ds.length])
    return this.base.tabla(os, ds)
  }
  async geometria(ps: LatLng[]): Promise<[number, number][]> {
    return ps.map((p) => [p.lng, p.lat])
  }
}

describe('matriz incremental', () => {
  const p = (i: number): LatLng => ({ lat: -34.6 - i * 0.01, lng: -58.4 + i * 0.013 })

  it('la primera vez pide todo; después sólo las filas y columnas nuevas', async () => {
    const motor = new MotorContado()
    const cache = new CacheMatriz(motor)
    const a = await cache.matriz([p(0), p(1), p(2)])
    expect(motor.matrices).toBe(1)
    expect(a.duracion).toHaveLength(3)
    // Lo mismo, en otro orden: de la caché.
    const b = await cache.matriz([p(2), p(0)])
    expect(motor.matrices).toBe(1)
    expect(motor.tablas).toEqual([])
    expect(b.duracion[0][1]).toBe(a.duracion[2][0])
    // Un punto nuevo: nuevos × todos y viejos × nuevos.
    const c = await cache.matriz([p(0), p(3), p(1)])
    expect(motor.matrices).toBe(1)
    expect(motor.tablas).toEqual([
      [1, 4],
      [3, 1],
    ])
    const completa = await new MotorDistancia().matriz([p(0), p(3), p(1)])
    expect(c).toEqual(completa)
  })

  it('dos pedidos a la vez no calculan dos veces', async () => {
    const motor = new MotorContado()
    const cache = new CacheMatriz(motor)
    await Promise.all([cache.matriz([p(0), p(1)]), cache.matriz([p(0), p(1)])])
    expect(motor.matrices).toBe(1)
  })
})
