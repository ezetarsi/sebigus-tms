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

describe('avisos al día con lo que se cargó después (se calculan al leer)', () => {
  const odooSinLlegada = { ...entrada().odoo!, horaLlegada: 14, horasExtra: null, importeExtra: null, llegadaPorDefecto: true }

  it('con la hora de fin cargada se va "Llegada a las 14:00…" y la extra que sale de ese fin se avisa como estimada', () => {
    const avisos = [{ nivel: 'info' as const, codigo: 'llegada_por_defecto', texto: 'Llegada a las 14:00: …' }]
    const antes = filaCosto(entrada({ costoRealExtra: null, odoo: { ...odooSinLlegada, avisos } }))
    expect(antes.avisos.map((a) => a.codigo)).toEqual(['llegada_por_defecto'])
    const f = filaCosto(entrada({ costoRealExtra: null, finRealMin: 16 * 60 + 30, manuales: ['fin'], odoo: { ...odooSinLlegada, avisos } }))
    expect(f.finMin).toBe(990)
    expect(f.extraFuente).toBe('estimado')
    expect(f.avisos.map((a) => a.codigo)).toEqual(['extra_de_horas'])
    expect(f.avisos[0]).toMatchObject({ nivel: 'estimado' })
    expect(f.avisos[0].texto).toContain('2 h × 10 % del servicio = $ 120.000')
  })

  it('con la extra real cargada deja de ser "Estimado…" (y sale del filtro Estimadas); lo dudoso de Odoo sigue', () => {
    const avisos = [
      { nivel: 'dudoso' as const, codigo: 'extra_imposible', texto: 'Odoo dice 36 h de extra…' },
      { nivel: 'estimado' as const, codigo: 'extra_estimada', texto: 'Odoo no tiene el importe de la extra…' },
    ]
    const odoo = { ...entrada().odoo!, horasExtra: 36, importeExtra: null, avisos }
    expect(filaCosto(entrada({ costoRealExtra: null, odoo })).avisos.map((a) => a.nivel)).toEqual(['dudoso', 'estimado'])
    const f = filaCosto(entrada({ costoRealExtra: 1234.5, manuales: ['costoRealExtra'], odoo }))
    expect(f.extraFuente).toBe('real')
    expect(f.avisos.map((a) => a.codigo)).toEqual(['extra_imposible'])
    expect(totalizar([f]).avisos).toMatchObject({ dudoso: 1, estimado: 0 })
  })

  it('el servicio cargado a mano saca "Odoo no tiene el importe del servicio"', () => {
    const avisos = [{ nivel: 'dudoso' as const, codigo: 'sin_servicio', texto: 'Odoo no tiene el importe del servicio…' }]
    expect(filaCosto(entrada({ costoRealServicio: null, odoo: { ...entrada().odoo!, importeServicio: null, avisos } })).avisos.map((a) => a.codigo)).toEqual(['sin_servicio'])
    expect(filaCosto(entrada({ costoRealServicio: 650_000, manuales: ['costoRealServicio'], odoo: { ...entrada().odoo!, importeServicio: null, avisos } })).avisos).toEqual([])
  })
})
