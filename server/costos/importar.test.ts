import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Database } from '../db/client'
import { jornadas, odooHojasRuta, odooHojasRutaLineas, planes } from '../db/schema'
import { aplicarLectura } from '../odoo/sincronizar'
import { PARAMETROS_POR_DEFECTO } from '../parametros'
import { analizarCitacion, importarHistoriaOdoo } from './importar'
import { filasDeCostos } from './consultas'
import { totalizar } from './modelo'
import { baseDePrueba, lecturaChica, leerFoto } from './prueba-base'

const P = PARAMETROS_POR_DEFECTO

describe('analizarCitacion', () => {
  const base = { pagasMin: 480, redondeo: P.redondeoExtra, pctHoraExtra: 10, esRetiro: false, mismoDia: [], hojas: 1, bultos: 100, lineas: 5 }
  const c = {
    id: 1, name: 'CT/1', date: '2026-09-29', empresa_id: 1, transport_id: 1, service_id: 10, area: 'pg', hour_citation: 7, hour_arrival: 15.6,
    extra_hours: 36, tolls_quantity: null, amount_service: 676_141, amount_extra_hours: null, tolls_amount: null, amount_total: 676_141, state: 'completed', observations: null,
  }

  it('marca como dudosa una extra imposible (36 h) y no la esconde', () => {
    const d = analizarCitacion(c, base)
    const a = d.avisos.find((x) => x.codigo === 'extra_imposible')
    expect(a?.nivel).toBe('dudoso')
    expect(a?.texto).toContain('36 h')
    expect(d.horasExtra).toBe(36)
  })

  it('estima la extra sin importe con la regla y lo dice', () => {
    const d = analizarCitacion({ ...c, extra_hours: 1.13, hour_arrival: 16.13 }, base)
    const a = d.avisos.find((x) => x.codigo === 'extra_estimada')
    expect(a?.nivel).toBe('estimado')
    expect(a?.texto).toContain('67.614')
  })

  it('avisa cuando el importe de la extra no da con la regla', () => {
    const d = analizarCitacion({ ...c, extra_hours: 1.08, hour_arrival: 16.08, amount_extra_hours: 67_641 }, base)
    expect(d.avisos.find((x) => x.codigo === 'extra_importe_distinto')?.nivel).toBe('info')
  })

  it('la llegada de las 14:00 sin extra es la de por defecto de Odoo', () => {
    const d = analizarCitacion({ ...c, hour_arrival: 14, extra_hours: null }, base)
    expect(d.llegadaPorDefecto).toBe(true)
    expect(d.avisos.some((x) => x.codigo === 'llegada_por_defecto')).toBe(true)
  })

  it('el mismo vehículo dos veces el mismo día es dudoso', () => {
    const d = analizarCitacion({ ...c, extra_hours: null, hour_arrival: 15 }, { ...base, mismoDia: ['CT/2'] })
    expect(d.avisos.find((x) => x.codigo === 'doble_citacion')?.texto).toContain('CT/2')
  })
})

describe('importarHistoriaOdoo', () => {
  let base: Database
  beforeAll(async () => {
    base = await baseDePrueba()
  })
  afterAll(async () => {
    await base.close()
  })

  it('importa las citaciones despachadas con sus hojas de ruta y renglones', async () => {
    const l = lecturaChica()
    await aplicarLectura(base.db, l)
    const r = await importarHistoriaOdoo(base.db, l, P)
    expect(r).toMatchObject({ citaciones: 3, nuevas: 3, actualizadas: 0, hojas: 3, lineas: 7, conDudas: 1 })

    const js = await base.db.select().from(jornadas).where(eq(jornadas.origen, 'odoo'))
    expect(js).toHaveLength(3)
    expect(js.every((j) => j.estado === 'terminada')).toBe(true)
    const ps = await base.db.select().from(planes)
    expect(ps.map((p) => p.fecha).sort()).toEqual(['2026-09-01', '2026-09-02'])
    expect(ps.every((p) => p.estado === 'cerrado')).toBe(true)
    const j103 = js.find((j) => j.odooCitacionId === 103)!
    expect(j103.peajes).toBe(5000)
    expect(j103.odoo?.avisos.map((a) => a.codigo)).toContain('extra_imposible')
  })

  it('es idempotente: la segunda vez actualiza y no duplica', async () => {
    const r = await importarHistoriaOdoo(base.db, lecturaChica(), P)
    expect(r).toMatchObject({ nuevas: 0, actualizadas: 3 })
    expect(await base.db.select().from(jornadas)).toHaveLength(3)
    expect(await base.db.select().from(odooHojasRuta)).toHaveLength(3)
    expect(await base.db.select().from(odooHojasRutaLineas)).toHaveLength(7)
  })

  it('si una citación se cancela en Odoo, su jornada sale; si un renglón desaparece, también', async () => {
    const l = lecturaChica()
    l.citaciones = l.citaciones.map((c) => (c.id === 102 ? { ...c, state: 'canceled' } : c))
    l.lineasHojaRuta = l.lineasHojaRuta!.filter((x) => x.id !== 2)
    const r = await importarHistoriaOdoo(base.db, l, P)
    expect(r.quitadas).toBe(1)
    expect(await base.db.select().from(jornadas)).toHaveLength(2)
    // Las de la citación cancelada se van en cascada; la línea 2 se borra.
    expect((await base.db.select().from(odooHojasRutaLineas)).map((x) => x.odooId).sort()).toEqual([1, 3, 4, 7])
    await importarHistoriaOdoo(base.db, lecturaChica(), P)
    expect(await base.db.select().from(jornadas)).toHaveLength(3)
  })

  it('los números cierren: servicio, extra (real + estimada), peajes, bultos, destinos y remitos', async () => {
    const filas = await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-30' })
    const t = totalizar(filas)
    expect(t.jornadas).toBe(3)
    expect(t.servicio).toBe(1_800_000)
    // 101: 1,5 h → 2 h (a la hora más cercana) × $ 60.000 estimada; 102: $ 60.000 real; 103: 0 (36 h es un error).
    expect(t.extra).toBe(180_000)
    expect(t.extraEstimada).toBe(120_000)
    expect(t.peajes).toBe(5_000)
    expect(t.total).toBe(1_985_000)
    expect(t.bultos).toBe(105)
    expect(t.bultosDemandados).toBe(112)
    expect(t.paradas).toBe(5)
    expect(t.remitos).toBe(5)
    expect(t.costoPorBulto).toBeCloseTo(1_985_000 / 105, 6)
    // Sólo la 101 tiene un remito con lo facturado ($ 1.000.000): 720.000 / 1.000.000.
    expect(t.pctLogistico).toBeCloseTo(0.72, 6)
    expect(t.horasPagasMin).toBe(3 * 480 + 120 + 60)
    expect(t.jornadasConExtra).toBe(2)
    expect(t.avisos.dudoso).toBe(1)
    const f101 = filas.find((f) => f.citacion === 'CT/101')!
    expect(f101).toMatchObject({ vueltas: 2, paradas: 3, remitos: 3, extraFuente: 'estimado', finMin: 16 * 60 + 30 })
    expect(f101.regreso).toBeNull()
    expect(f101.regresoSinDato).toBeTruthy()
  })
})

const foto = leerFoto()

describe.skipIf(!foto)('con la foto de Producción', () => {
  let base: Database
  beforeAll(async () => {
    base = await baseDePrueba()
    await aplicarLectura(base.db, foto!)
    await importarHistoriaOdoo(base.db, foto!, P)
  })
  afterAll(async () => {
    await base.close()
  })

  it('trae las 36 citaciones y suma lo mismo que Odoo', async () => {
    const todas = await filasDeCostos(base.db, { desde: '2026-01-01', hasta: '2026-12-31', retiros: true })
    expect(todas).toHaveLength(foto!.citaciones.filter((c) => c.state === 'completed').length)
    const t = totalizar(todas)
    const odoo = (k: 'amount_service' | 'amount_extra_hours' | 'tolls_amount') => foto!.citaciones.reduce((s, c) => s + (c[k] ?? 0), 0)
    expect(t.servicio).toBe(odoo('amount_service'))
    expect(t.peajes).toBe(odoo('tolls_amount'))
    // La extra real es la de Odoo; el resto es estimada con la regla.
    expect(t.extra - t.extraEstimada).toBe(odoo('amount_extra_hours'))
    // Bultos pickeados de los renglones (sin retiros ni cancelados), como el tablero de Odoo.
    const pick = foto!.lineasHojaRuta!.filter((x) => !x.is_canceled && x.type_roadmap !== 'pickup').reduce((s, x) => s + (x.bulk_picking ?? 0), 0)
    expect(t.bultos).toBeCloseTo(pick, 6)
  })

  it('sin los retiros quedan los repartos y las dudas a la vista', async () => {
    const filas = await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-10-31' })
    expect(filas.every((f) => !f.esRetiro)).toBe(true)
    const ct28 = filas.find((f) => f.citacion === 'CT/00028')!
    expect(ct28.avisos.find((a) => a.codigo === 'extra_imposible')?.nivel).toBe('dudoso')
    // Llegó 15:36: 0,6 h de extra → 1 h pagada, no 36.
    expect(ct28.extraPagaMin).toBe(60)
    const dobles = filas.filter((f) => f.avisos.some((a) => a.codigo === 'doble_citacion')).map((f) => f.citacion).sort()
    expect(dobles).toEqual(['CT/00018', 'CT/00020', 'CT/00034', 'CT/00038'])
  })
})
