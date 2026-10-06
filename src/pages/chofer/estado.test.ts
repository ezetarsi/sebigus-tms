import { describe, expect, it } from 'vitest'
import type { MiJornada, ParadaChofer } from '@shared/chofer'
import { aplicarOp, fusionar, paradaActual, progreso, vuelveACargar } from './estado'

const parada = (id: number, vuelta = 1, remitos = [{ id: id * 10, bultos: 5 }]): ParadaChofer => ({
  id,
  vuelta,
  orden: id,
  estado: 'pendiente',
  etaLlegada: 500 + id * 30,
  etaSalida: 520 + id * 30,
  ventanas: [],
  destino: { id, nombre: `D${id}`, direccion: 'Calle 1', localidad: null, lat: -34.6, lng: -58.4, telefono: null, notas: null, esExpreso: false },
  remitos: remitos.map((r) => ({ ...r, nombre: `R${r.id}`, cliente: 'X', expreso: null, observaciones: null, estado: 'planificado' })),
  bultos: remitos.reduce((s, r) => s + r.bultos, 0),
  llegadaReal: null,
  salidaReal: null,
  receptor: null,
  motivo: null,
  nota: null,
  bultosEntregados: null,
  conFoto: false,
  fotos: [],
  fotosEsperadas: 0,
  sinFoto: null,
})

const jornada = (): MiJornada => ({
  id: 1,
  fecha: '2026-10-01',
  estado: 'confirmada',
  color: '#df1484',
  vehiculo: { nombre: 'Camión', patente: null },
  transportista: null,
  choferNombre: null,
  inicioMin: 420,
  cargaMin: 45,
  pagasMin: 480,
  finModo: 'ultima_entrega',
  planFin: 800,
  regresoNoPagoMin: 30,
  inicioReal: null,
  finReal: null,
  deposito: { nombre: 'PLS', direccion: '', lat: -34.67, lng: -58.42 },
  vueltas: [
    { numero: 1, salida: 465, regreso: 600, paradas: [parada(1, 1, [{ id: 10, bultos: 5 }, { id: 11, bultos: 3 }]), parada(2)] },
    { numero: 2, salida: 650, regreso: null, paradas: [parada(3, 2)] },
  ],
  gastos: [],
  geometria: null,
  real: null,
  servidor: '',
})

const t = (min: number) => Date.UTC(2026, 9, 1, 3) + min * 60_000

describe('estado local del chofer', () => {
  it('iniciar → la primera queda en camino; llegué → en destino', () => {
    let j = aplicarOp(jornada(), { tipo: 'iniciar', id: 'a', ts: t(425) })
    expect(j.estado).toBe('en_curso')
    expect(paradaActual(j)?.id).toBe(1)
    expect(j.vueltas[0].paradas[0].estado).toBe('en_camino')
    j = aplicarOp(j, { tipo: 'llegue', id: 'b', ts: t(500), paradaId: 1 })
    expect(paradaActual(j)).toMatchObject({ id: 1, estado: 'en_destino' })
  })

  it('entrega parcial por remito y la siguiente pasa a estar en camino', () => {
    const j = fusionar(jornada(), [
      { tipo: 'iniciar', id: 'a', ts: t(425) },
      { tipo: 'entregada', id: 'b', ts: t(520), paradaId: 1, remitosNoEntregados: [11] },
    ])
    const p = j.vueltas[0].paradas[0]
    expect(p.estado).toBe('parcial')
    expect(p.bultosEntregados).toBe(5)
    expect(p.remitos.map((r) => r.estado)).toEqual(['entregado', 'no_entregado'])
    expect(j.vueltas[0].paradas[1].estado).toBe('en_camino')
    expect(progreso(j)).toMatchObject({ total: 3, cerradas: 1, entregadas: 1 })
  })

  it('entre vueltas avisa que hay que volver a cargar', () => {
    const j = fusionar(jornada(), [
      { tipo: 'entregada', id: 'a', ts: t(520), paradaId: 1 },
      { tipo: 'no_entregada', id: 'b', ts: t(560), paradaId: 2, motivo: 'cerrado' },
    ])
    const p = paradaActual(j)
    expect(p?.id).toBe(3)
    expect(vuelveACargar(j, p)).toBe(true)
    expect(vuelveACargar(j, j.vueltas[0].paradas[1])).toBe(false)
  })

  it('terminar cierra lo que quedó sin visitar', () => {
    const j = fusionar(jornada(), [
      { tipo: 'entregada', id: 'a', ts: t(520), paradaId: 1 },
      { tipo: 'terminar', id: 'b', ts: t(600) },
    ])
    expect(j.estado).toBe('terminada')
    expect(j.vueltas.flatMap((v) => v.paradas).map((p) => [p.estado, p.motivo])).toEqual([
      ['entregada', null],
      ['no_entregada', 'sin_tiempo'],
      ['no_entregada', 'sin_tiempo'],
    ])
  })

  it('los bultos de Odoo con decimales largos: la entrega completa no queda parcial ni con colas', () => {
    const j0 = jornada()
    // 28,41 + 34 + 32 + 19,6 suma 114,00999999999999 en coma flotante.
    const remitos = [
      { id: 40, bultos: 28.41 },
      { id: 41, bultos: 34 },
      { id: 42, bultos: 32 },
      { id: 43, bultos: 19.6 },
    ]
    j0.vueltas[1].paradas = [parada(4, 2, remitos)]
    // Lo que se ve en el campo (114) es lo que manda el teléfono.
    const j = fusionar(j0, [{ tipo: 'entregada', id: 'a', ts: t(520), paradaId: 4, bultosEntregados: 114 }])
    const p = j.vueltas[1].paradas[0]
    expect(p.estado).toBe('entregada')
    expect(p.bultosEntregados).toBe(114)
    // Sin número (lo de los remitos entregados), redondeado.
    const k = fusionar(j0, [{ tipo: 'entregada', id: 'b', ts: t(520), paradaId: 4, remitosNoEntregados: [43] }])
    expect(k.vueltas[1].paradas[0]).toMatchObject({ estado: 'parcial', bultosEntregados: 94.4 })
    expect(progreso(j).bultosEntregados).toBe(114)
  })

  it('un gasto se suma a la lista', () => {
    const j = aplicarOp(jornada(), { tipo: 'gasto', id: 'g', ts: t(600), gasto: 'peaje', importe: 1850 })
    expect(j.gastos).toHaveLength(1)
    expect(j.gastos[0]).toMatchObject({ tipo: 'peaje', importe: 1850 })
  })
})
