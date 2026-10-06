/**
 * El modelo de costos de una jornada (filaCosto) y los totales, sin base: entradas armadas a mano.
 */
import { describe, expect, it } from 'vitest'
import { PARAMETROS_POR_DEFECTO } from '../parametros'
import { filaCosto, totalizar, type EntradaFila } from './modelo'

/** CT/102 de la lectura chica: servicio $ 600.000 y 1 h de extra pagada ($ 60.000), volvió 15:20. */
function entrada(o: Partial<EntradaFila> = {}): EntradaFila {
  return {
    id: 1,
    fecha: '2026-09-01',
    origen: 'odoo',
    estado: 'terminada',
    citacion: 'CT/102',
    area: 'pg',
    vehiculo: { id: 2, nombre: 'Camion Dos', patente: 'BB222BB', esRetiro: false },
    transportista: { id: 1, nombre: 'Transportes Uno' },
    color: '#00a8e2',
    inicioMin: 420,
    pagasMin: 480,
    finModo: 'deposito',
    costoServicio: 600_000,
    costoHoraExtra: 60_000,
    redondeo: PARAMETROS_POR_DEFECTO.redondeoExtra,
    costoRegresoOperario: 15_000,
    costoRealServicio: 600_000,
    costoRealExtra: 60_000,
    peajes: 0,
    finRealMin: null,
    plan: null,
    odoo: { nombre: 'CT/102', estado: 'completed', area: 'pg', servicioOdooId: 10, empresaOdooId: 9, horaCitacion: 7, horaLlegada: 15 + 20 / 60, horasExtra: 20 / 60, importeServicio: 600_000, importeExtra: 60_000, importePeajes: null, importeTotal: 660_000, peajesCantidad: null, observaciones: null, llegadaPorDefecto: false, avisos: [] },
    volumen: { bultos: 40, bultosDemandados: 40, paradas: 1, remitos: 1, vueltas: 1, importe: null, remitosConImporte: 0 },
    gastos: { peaje: 0, uber: 0, combustible: 0, otros: 0, cantidad: 0 },
    ...o,
  }
}

describe('peajes', () => {
  it('los de la citación y los gastos de peaje no se suman (son los mismos)', () => {
    // El TMS cerró la citación con tolls_amount = la suma de los gastos de peaje ($ 3.000).
    const f = filaCosto(entrada({ peajes: 3_000, gastos: { peaje: 3_000, uber: 0, combustible: 0, otros: 0, cantidad: 1 } }))
    expect(f.peajes).toBe(3_000)
    expect(f.total).toBe(663_000)
    expect(f.avisos.some((a) => a.codigo === 'peajes_distintos')).toBe(false)
  })

  it('si no coinciden se toma el mayor y se avisa', () => {
    const f = filaCosto(entrada({ peajes: 3_000, gastos: { peaje: 5_000, uber: 0, combustible: 0, otros: 0, cantidad: 2 } }))
    expect(f.peajes).toBe(5_000)
    expect(f.avisos.find((a) => a.codigo === 'peajes_distintos')?.nivel).toBe('info')
  })

  it('sólo de un lado: cuentan', () => {
    expect(filaCosto(entrada({ peajes: 4_000 })).peajes).toBe(4_000)
    expect(filaCosto(entrada({ gastos: { peaje: 2_000, uber: 0, combustible: 0, otros: 0, cantidad: 1 } })).peajes).toBe(2_000)
  })
})

describe('gastos', () => {
  it('el Uber del operario cargado en una jornada de Odoo suma al total', () => {
    const f = filaCosto(entrada({ gastos: { peaje: 2_000, uber: 15_000, combustible: 0, otros: 0, cantidad: 2 } }))
    expect(f.regresoOperario).toBe(15_000)
    expect(f.total).toBe(600_000 + 60_000 + 2_000 + 15_000)
  })
})

describe('% logístico', () => {
  it('divide sólo la parte del costo de los remitos que tienen lo facturado', () => {
    // Jornada de $ 700.000 con 17 remitos: sólo 1 ($ 1.000.000) tiene lo facturado en el TMS.
    const f = filaCosto(entrada({ costoRealServicio: 700_000, costoRealExtra: 0, volumen: { bultos: 300, bultosDemandados: 300, paradas: 12, remitos: 17, vueltas: 1, importe: 1_000_000, remitosConImporte: 1 } }))
    expect(f.costoFacturado).toBeCloseTo(700_000 / 17, 6)
    expect(f.pctLogistico).toBeCloseTo(700_000 / 17 / 1_000_000, 9)
    const t = totalizar([f, filaCosto(entrada({ id: 2, volumen: { bultos: 10, bultosDemandados: 10, paradas: 1, remitos: 2, vueltas: 1, importe: null, remitosConImporte: 0 } }))])
    expect(t.pctLogistico).toBeCloseTo(700_000 / 17 / 1_000_000, 9)
    expect(t.remitosConImporte).toBe(1)
  })

  it('con todos los remitos facturados es el costo entero sobre lo facturado', () => {
    const f = filaCosto(entrada({ volumen: { bultos: 40, bultosDemandados: 40, paradas: 2, remitos: 2, vueltas: 1, importe: 4_000_000, remitosConImporte: 2 } }))
    expect(f.pctLogistico).toBeCloseTo(660_000 / 4_000_000, 9)
  })
})

describe('lo que Odoo no tiene', () => {
  it('sin el importe del servicio, la extra trabajada no se puede estimar: queda sin dato, no $0 estimado', () => {
    const f = filaCosto(entrada({ costoServicio: 0, costoHoraExtra: 0, costoRealServicio: null, costoRealExtra: null }))
    expect(f).toMatchObject({ servicioFuente: 'sin_dato', extraPagaMin: 60, extra: 0, extraFuente: 'sin_dato' })
  })
})
