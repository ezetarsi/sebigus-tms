import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { loadConfig } from '../config'
import type { Database, Db, Tx } from '../db/client'
import { destinos, gastos, jornadas, odooHojasRuta, odooHojasRutaLineas, paradas, pedidos, planes, vehiculos } from '../db/schema'
import { silentLogger } from '../log'
import { OdooJsonRpc } from '../odoo/jsonrpc'
import { iniciarOdooFalso } from '../odoo/odooFalso'
import { aplicarLectura } from '../odoo/sincronizar'
import { PARAMETROS_POR_DEFECTO } from '../parametros'
import { bultosEnteros } from '../../shared/bultos'
import { analizarCitacion, citacionCargada, ESTADOS_TMS_QUE_CUENTAN, importarHistoriaOdoo } from './importar'
import { filasDeCostos } from './consultas'
import { totalizar } from './modelo'
import { baseDePrueba, jornadaTms, lecturaChica, leerFoto } from './prueba-base'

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

  it('el porcentaje de la extra va con coma, como en la pantalla ("9,5 %", no "9.5 %")', () => {
    const d = analizarCitacion({ ...c, extra_hours: 1.13, hour_arrival: 16.13 }, { ...base, pctHoraExtra: 9.5 })
    const a = d.avisos.find((x) => x.codigo === 'extra_estimada')
    expect(a?.texto).toContain('9,5 % del servicio')
    expect(a?.texto).not.toMatch(/9\.5/)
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

  it('si una citación se cancela en Odoo, su jornada sale de Costos; si un renglón desaparece, también', async () => {
    const l = lecturaChica()
    l.citaciones = l.citaciones.map((c) => (c.id === 102 ? { ...c, state: 'canceled' } : c))
    l.lineasHojaRuta = l.lineasHojaRuta!.filter((x) => x.id !== 2)
    const r = await importarHistoriaOdoo(base.db, l, P)
    expect(r.quitadas).toBe(1)
    expect((await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-30' })).map((f) => f.citacion).sort()).toEqual(['CT/101', 'CT/103'])
    // La línea 2 se borra.
    expect((await base.db.select().from(odooHojasRutaLineas)).map((x) => x.odooId).sort()).toEqual([1, 3, 4, 5, 6, 7])
    await importarHistoriaOdoo(base.db, lecturaChica(), P)
    expect(await base.db.select().from(jornadas)).toHaveLength(3)
    expect(await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-30' })).toHaveLength(3)
  })

  it('una hoja de ruta que sale de la citación en Odoo deja de sumar bultos y remitos', async () => {
    const sinHoja = lecturaChica()
    sinHoja.hojasRuta = sinHoja.hojasRuta!.filter((h) => h.id !== 11)
    sinHoja.lineasHojaRuta = sinHoja.lineasHojaRuta!.filter((x) => x.roadmap_id !== 11)
    await importarHistoriaOdoo(base.db, sinHoja, P)
    const f101 = (await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-01' })).find((f) => f.citacion === 'CT/101')!
    expect(f101).toMatchObject({ bultos: 0, remitos: 0, paradas: 0 })
    expect(f101.avisos.map((a) => a.codigo)).toContain('sin_hoja')
    expect((await base.db.select().from(odooHojasRuta)).map((h) => h.odooId).sort()).toEqual([12, 13])
    await importarHistoriaOdoo(base.db, lecturaChica(), P)
    expect(await base.db.select().from(odooHojasRuta)).toHaveLength(3)
  })

  it('una citación que vuelve un rato a borrador (para corregirla) no pierde sus gastos ni lo cargado a mano', async () => {
    const [antes] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 102))
    await base.db.insert(gastos).values({ jornadaId: antes.id, tipo: 'estacionamiento', importe: 2_500 })
    await base.db.update(jornadas).set({ notas: 'Factura 0003-123', manuales: ['notas'] }).where(eq(jornadas.id, antes.id))
    const enBorrador = lecturaChica()
    enBorrador.citaciones = enBorrador.citaciones.map((c) => (c.id === 102 ? { ...c, state: 'draft' } : c))
    await importarHistoriaOdoo(base.db, enBorrador, P)
    expect((await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-01' })).map((f) => f.citacion)).toEqual(['CT/101'])
    await importarHistoriaOdoo(base.db, lecturaChica(), P)
    const [despues] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 102))
    expect(despues).toMatchObject({ id: antes.id, estado: 'terminada', notas: 'Factura 0003-123' })
    const fila = (await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-01' })).find((f) => f.citacion === 'CT/102')!
    expect(fila.otros).toBe(2_500)
    await base.db.delete(gastos).where(eq(gastos.jornadaId, antes.id))
    await base.db.update(jornadas).set({ notas: null, manuales: [] }).where(eq(jornadas.id, antes.id))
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
    // Sólo la 101 tiene lo facturado, y en 1 de sus 3 remitos ($ 1.000.000): cuenta la parte de su
    // costo que le toca a ese remito (720.000 / 3), no toda la jornada.
    expect(t.remitosConImporte).toBe(1)
    expect(t.pctLogistico).toBeCloseTo(240_000 / 1_000_000, 6)
    expect(t.horasPagasMin).toBe(3 * 480 + 120 + 60)
    expect(t.jornadasConExtra).toBe(2)
    expect(t.avisos.dudoso).toBe(1)
    const f101 = filas.find((f) => f.citacion === 'CT/101')!
    expect(f101).toMatchObject({ vueltas: 2, paradas: 3, remitos: 3, extraFuente: 'estimado', finMin: 16 * 60 + 30 })
    expect(f101.regreso).toBeNull()
    expect(f101.regresoSinDato).toBeTruthy()
  })

  it('los bultos de los renglones de Odoo (con decimales) quedan enteros y la jornada suma lo mismo que sus renglones', async () => {
    const l = lecturaChica()
    l.lineasHojaRuta = l.lineasHojaRuta!.map((x) => (x.id === 5 ? { ...x, bulk_picking: 19.5, bulk_defendant: 20.76 } : x.id === 7 ? { ...x, bulk_picking: 0.12, bulk_defendant: 1 } : x))
    try {
      await importarHistoriaOdoo(base.db, l, P)
      const ls = await base.db.select().from(odooHojasRutaLineas)
      expect(ls.every((x) => Number.isInteger(x.bultosPickeados) && Number.isInteger(x.bultosDemandados))).toBe(true)
      expect(ls.find((x) => x.odooId === 5)).toMatchObject({ bultosPickeados: 20, bultosDemandados: 21 })
      const filas = await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-30' })
      expect(filas.find((f) => f.citacion === 'CT/102')!.bultos).toBe(20)
      expect(filas.find((f) => f.citacion === 'CT/103')!.bultos).toBe(1)
    } finally {
      await importarHistoriaOdoo(base.db, lecturaChica(), P)
    }
  })

  it('cambiar el % de la extra de un vehículo rige para lo que viene: no reescribe los costos pasados ni los vuelve dudosos', async () => {
    const totales = async () => totalizar(await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-30' }))
    const antes = await totales()
    await base.db.update(vehiculos).set({ pctHoraExtra: 9.5 })
    try {
      await importarHistoriaOdoo(base.db, lecturaChica(), P)
      const despues = await totales()
      expect(despues).toMatchObject({ extra: antes.extra, extraEstimada: antes.extraEstimada, total: antes.total, avisos: antes.avisos })
      const [j102] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 102))
      expect(j102.odoo?.pctHoraExtra).toBe(10)
      expect(j102.odoo?.avisos.some((a) => a.codigo === 'extra_importe_distinto')).toBe(false)
      // Una citación nueva (importada por primera vez después del cambio) va con la tarifa de hoy.
      const l = lecturaChica()
      l.citaciones.push({ ...l.citaciones.find((c) => c.id === 101)!, id: 105, name: 'CT/105', date: '2026-09-03' })
      await importarHistoriaOdoo(base.db, l, P)
      const [j105] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 105))
      expect(j105.odoo?.pctHoraExtra).toBe(9.5)
      expect(j105.costoHoraExtra).toBeCloseTo(57_000, 6)
    } finally {
      await base.db.update(vehiculos).set({ pctHoraExtra: null })
      await base.db.delete(jornadas).where(eq(jornadas.odooCitacionId, 105))
    }
  })
})

describe('lo que Odoo no tiene es "sin dato", no $0', () => {
  it('leyendo Odoo por JSON-RPC (vacío = 0.0 o false), la extra se estima y el servicio queda sin dato', async () => {
    const odoo = await iniciarOdooFalso()
    const base = await baseDePrueba()
    try {
      const hoy = new Date().toISOString().slice(0, 10)
      odoo.sembrar('res.partner', [{ id: 4962, name: 'TRANSPORTES BENTO' }])
      odoo.sembrar('tms.transportista', [{ id: 209, partner_id: 4962, name: 'TRANSPORTES BENTO' }])
      odoo.sembrar('tms.transport', [
        { id: 592, name: 'Camion Bento 121', patente_trc: 'LGG 987', transportista_id: 209, active: true },
        { id: 601, name: 'Camion Bento 122', patente_trc: 'LGG 988', transportista_id: 209, active: true },
      ])
      odoo.sembrar('tms.citation', [
        // Como CT/00021: llegó 16:50 con 1,83 h de extra, el servicio cargado y la extra sin cargar (0.0 por RPC).
        { id: 21, name: 'CT/00021', date: hoy, empresa_id: 209, transport_id: 592, service_id: 10, area: 'pg', state: 'completed', hour_citation: 7, hour_arrival: 16 + 50 / 60, extra_hours: 1 + 50 / 60, amount_service: 676141, amount_extra_hours: 0.0, tolls_amount: 0.0, tolls_quantity: 0, amount_total: 676141 },
        // Despachada sin ningún importe (el Odoo falso devuelve false en lo vacío).
        { id: 22, name: 'CT/00022', date: hoy, empresa_id: 209, transport_id: 601, service_id: 10, area: 'pg', state: 'completed', hour_citation: 7, hour_arrival: 15 },
      ])
      odoo.sembrar('tms.roadmap', [{ id: 31, name: 'HDR/31', date: hoy, transport_id: 592, citation_id: 21, area: 'pg', state: 'completed', in_ruta: '1', assistants: 0 }])
      odoo.sembrar('tms.roadmap.line', [{ id: 41, roadmap_id: 31, partner_id: 4962, in_ruta: '1', direction: 'CALLE 1 100, CABA', type_roadmap: 'delivery', bulk_defendant: 10, bulk_picking: 10, is_canceled: false }])
      const config = loadConfig({ ODOO_URL: odoo.url, ODOO_DB: odoo.db, ODOO_USUARIO: odoo.usuario, ODOO_CLAVE: odoo.clave })
      const l = await new OdooJsonRpc(config, silentLogger).leer()
      await aplicarLectura(base.db, l)
      const r = await importarHistoriaOdoo(base.db, l, P)
      expect(r.nuevas).toBe(2)

      const [j21] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 21))
      expect(j21).toMatchObject({ costoRealServicio: 676141, costoRealExtra: null, peajes: 0 })
      const filas = await filasDeCostos(base.db, { desde: hoy, hasta: hoy, retiros: true })
      const f21 = filas.find((f) => f.citacion === 'CT/00021')!
      // 1 h 50 → 2 h a la hora más cercana × 10 % del servicio, marcada como estimada (no $0 "real").
      expect(f21.extraFuente).toBe('estimado')
      expect(f21.extra).toBeCloseTo(2 * 67_614.1, 4)
      expect(f21.avisos.map((a) => a.codigo)).toContain('extra_estimada')
      const f22 = filas.find((f) => f.citacion === 'CT/00022')!
      expect(f22.servicioFuente).toBe('sin_dato')
      expect(f22.avisos.map((a) => a.codigo)).toContain('sin_servicio')
    } finally {
      await base.close()
      await odoo.cerrar()
    }
  })

  it('un 0 cargado en la foto (SQL) se lee igual que el vacío de JSON-RPC', () => {
    const c = lecturaChica().citaciones[0]
    expect(citacionCargada({ ...c, extra_hours: 0, amount_extra_hours: 0, amount_service: 0, tolls_amount: 0, hour_arrival: 0 })).toMatchObject({
      extra_hours: null,
      amount_extra_hours: null,
      amount_service: null,
      tolls_amount: null,
      hour_arrival: null,
    })
  })
})

/**
 * Una base que, apenas la importación lee la jornada, deja entrar otro cambio en el medio: lo que pasa
 * en PostgreSQL (READ COMMITTED) cuando un PATCH del analista se confirma mientras corre la importación.
 */
function conCambioEnElMedio(db: Db, jornadaId: number, cambio: (tx: Tx) => Promise<unknown>): Db {
  let hecho = false
  const envolver = <T extends object>(o: T, tx: Tx): T =>
    new Proxy(o, {
      get(t, k) {
        const v = Reflect.get(t, k, t) as unknown
        if (typeof v !== 'function') return v
        if (k === 'then')
          return (ok: (x: unknown) => unknown, ko: (e: unknown) => unknown) =>
            (v as (f: (x: unknown) => unknown) => Promise<unknown>)
              .call(t, async (filas: unknown) => {
                if (!hecho && Array.isArray(filas) && filas.some((f) => f?.id === jornadaId && 'odooCitacionId' in f)) {
                  hecho = true
                  await cambio(tx)
                }
                return filas
              })
              .then(ok, ko)
        return (...a: unknown[]) => {
          const r = (v as (...x: unknown[]) => unknown).apply(t, a)
          return r && typeof r === 'object' ? envolver(r, tx) : r
        }
      },
    })
  return new Proxy(db, {
    get(t, k) {
      const v = Reflect.get(t, k, t) as unknown
      if (k === 'transaction')
        return (cb: (tx: Tx) => Promise<unknown>) =>
          t.transaction((tx) =>
            cb(
              new Proxy(tx, {
                get(tt, kk) {
                  const w = Reflect.get(tt, kk, tt) as unknown
                  if (kk === 'select' && typeof w === 'function') return (...a: unknown[]) => envolver((w as (...x: unknown[]) => object).apply(tt, a), tx)
                  return typeof w === 'function' ? (w as (...x: unknown[]) => unknown).bind(tt) : w
                },
              }),
            ),
          )
      return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
    },
  })
}

describe('lo que se pagó: Odoo manda, salvo lo que cargó el analista', () => {
  let base: Database
  beforeAll(async () => {
    base = await baseDePrueba()
    await aplicarLectura(base.db, lecturaChica())
  })
  afterAll(async () => {
    await base.close()
  })
  const conCitacion101 = (o: Partial<ReturnType<typeof lecturaChica>['citaciones'][number]>) => {
    const l = lecturaChica()
    l.citaciones = l.citaciones.map((c) => (c.id === 101 ? { ...c, ...o } : c))
    return l
  }

  it('si Odoo corrige el importe de una jornada del TMS, se actualiza (no queda clavado el primero)', async () => {
    const id = await jornadaTms(base.db, { fecha: '2026-09-01', vehiculoOdooId: 1, citacion: 101 })
    await importarHistoriaOdoo(base.db, conCitacion101({ amount_service: 600_000, amount_extra_hours: 60_000 }), P)
    let [j] = await base.db.select().from(jornadas).where(eq(jornadas.id, id))
    expect(j).toMatchObject({ costoRealServicio: 600_000, costoRealExtra: 60_000 })
    await importarHistoriaOdoo(base.db, conCitacion101({ amount_service: 676_141, amount_extra_hours: 135_228 }), P)
    ;[j] = await base.db.select().from(jornadas).where(eq(jornadas.id, id))
    expect(j).toMatchObject({ costoRealServicio: 676_141, costoRealExtra: 135_228 })
  })

  it('una jornada del TMS despachada en Odoo toma la hora de llegada y las horas pagas de la citación', async () => {
    const [j] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 101))
    await importarHistoriaOdoo(base.db, conCitacion101({ amount_service: 600_000, amount_extra_hours: 120_000 }), P)
    const f = (await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-01', jornadaId: j.id }))[0]
    // Llegó 16:30 (1,5 h de extra) y se pagaron $ 120.000 = 2 h × $ 60.000.
    expect(f).toMatchObject({ origen: 'tms', finMin: 16 * 60 + 30, finFuente: 'real', extra: 120_000, extraFuente: 'real', extraPagaMin: 120 })
  })

  it('si Odoo corrige la llegada, el fin de la jornada del TMS se corrige; el del chofer o el del analista, no', async () => {
    const [j] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 101))
    const fila = async () => (await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-01', jornadaId: j.id }))[0]
    const fin = async () => (await base.db.select().from(jornadas).where(eq(jornadas.id, j.id)))[0].finReal?.toISOString()
    // Odoo la corrige: llegó 17:30 (no 16:30) y se pagaron 3 h de extra.
    await importarHistoriaOdoo(base.db, conCitacion101({ hour_arrival: 17.5, extra_hours: 2.5, amount_service: 600_000, amount_extra_hours: 180_000 }), P)
    expect(await fila()).toMatchObject({ finMin: 17 * 60 + 30, finFuente: 'real', extraMin: 150, extraPagaMin: 180 })
    // Si vuelve a la de por defecto (la borraron), deja de haber fin de Odoo.
    await importarHistoriaOdoo(base.db, conCitacion101({ hour_arrival: 14, extra_hours: null, amount_extra_hours: null }), P)
    expect(await fin()).toBeUndefined()
    await importarHistoriaOdoo(base.db, conCitacion101({ hour_arrival: 17.5, extra_hours: 2.5, amount_extra_hours: 180_000 }), P)
    expect(await fin()).toBe('2026-09-01T20:30:00.000Z')

    // El chofer cerró a las 18:00: Odoo ya no lo mueve.
    await base.db.update(jornadas).set({ finReal: new Date('2026-09-01T21:00:00Z') }).where(eq(jornadas.id, j.id))
    await importarHistoriaOdoo(base.db, conCitacion101({ hour_arrival: 17.75, extra_hours: 2.75 }), P)
    expect(await fin()).toBe('2026-09-01T21:00:00.000Z')

    // El analista lo cargó a mano (19:00): tampoco.
    await base.db.update(jornadas).set({ finReal: new Date('2026-09-01T22:00:00Z'), manuales: ['fin'] }).where(eq(jornadas.id, j.id))
    await importarHistoriaOdoo(base.db, conCitacion101({ hour_arrival: 17.75, extra_hours: 2.75 }), P)
    expect(await fin()).toBe('2026-09-01T22:00:00.000Z')

    // Si lo vacía, vuelve a mandar Odoo.
    await base.db.update(jornadas).set({ finReal: null, manuales: [] }).where(eq(jornadas.id, j.id))
    await importarHistoriaOdoo(base.db, conCitacion101({ hour_arrival: 17.75, extra_hours: 2.75 }), P)
    expect(await fin()).toBe('2026-09-01T20:45:00.000Z')
    await importarHistoriaOdoo(base.db, conCitacion101({ amount_service: 600_000, amount_extra_hours: 120_000 }), P)
    expect(await fila()).toMatchObject({ finMin: 16 * 60 + 30, extraPagaMin: 120 })
  })

  it('lo que el analista cargó a mano no lo pisa la importación, aunque entre mientras corre', async () => {
    const [j] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 101))
    await base.db.update(jornadas).set({ costoRealServicio: null, manuales: [] }).where(eq(jornadas.id, j.id))
    const db = conCambioEnElMedio(base.db, j.id, (tx) => tx.update(jornadas).set({ costoRealServicio: 700_000, manuales: ['costoRealServicio'] }).where(eq(jornadas.id, j.id)))
    await importarHistoriaOdoo(db, conCitacion101({ amount_service: 650_000 }), P)
    const [despues] = await base.db.select().from(jornadas).where(eq(jornadas.id, j.id))
    expect(despues.costoRealServicio).toBe(700_000)
    // Y las siguientes tampoco.
    await importarHistoriaOdoo(base.db, conCitacion101({ amount_service: 650_000 }), P)
    expect((await base.db.select().from(jornadas).where(eq(jornadas.id, j.id)))[0].costoRealServicio).toBe(700_000)
  })
})

describe('cada citación cuenta una sola vez (y cada camión-día)', () => {
  let base: Database
  beforeEach(async () => {
    base = await baseDePrueba()
    await aplicarLectura(base.db, lecturaChica())
  })
  afterEach(async () => {
    await base.close()
  })
  const delDia = async (fecha: string) => (await filasDeCostos(base.db, { desde: fecha, hasta: fecha })).map((f) => `${f.origen}:${f.citacion ?? '-'}`).sort()

  it('una jornada del TMS en borrador (o cancelada) con la citación no la hace desaparecer de Costos', async () => {
    // Trajo las citaciones del día al plan y nunca lo confirmó: ese día se operó por Odoo.
    await jornadaTms(base.db, { fecha: '2026-09-01', vehiculoOdooId: 1, citacion: 101, estado: 'borrador' })
    await jornadaTms(base.db, { fecha: '2026-09-02', vehiculoOdooId: 1, citacion: 103, estado: 'cancelada' })
    await importarHistoriaOdoo(base.db, lecturaChica(), P)
    expect(await delDia('2026-09-01')).toEqual(['odoo:CT/101', 'odoo:CT/102'])
    expect(await delDia('2026-09-02')).toEqual(['odoo:CT/103'])
    const t = totalizar(await filasDeCostos(base.db, { desde: '2026-09-01', hasta: '2026-09-02' }))
    expect(t.servicio).toBe(1_800_000)
  })

  it('si la citación ya importada se trae después al TMS y sale, el día no se cuenta doble', async () => {
    await importarHistoriaOdoo(base.db, lecturaChica(), P)
    const [odoo103] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 103))
    await base.db.insert(gastos).values({ jornadaId: odoo103.id, tipo: 'estacionamiento', importe: 1_500 })
    const tms = await jornadaTms(base.db, { fecha: '2026-09-02', vehiculoOdooId: 1, citacion: 103 })
    // Antes de la próxima importación ya cuenta una sola (la del TMS; el nombre de la citación lo trae la importación).
    expect(await delDia('2026-09-02')).toEqual(['tms:-'])
    const r = await importarHistoriaOdoo(base.db, lecturaChica(), P)
    expect(r.absorbidas).toBe(1)
    const js = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 103))
    expect(js.map((j) => j.id)).toEqual([tms])
    // El gasto que tenía la de Odoo pasa a la del TMS.
    expect((await base.db.select().from(gastos).where(eq(gastos.jornadaId, tms))).map((g) => g.importe)).toEqual([1_500])
    expect(await delDia('2026-09-02')).toEqual(['tms:CT/103'])
  })

  it('la de Odoo sale de Costos con la misma lista de estados que hace contar a la del TMS', async () => {
    await importarHistoriaOdoo(base.db, lecturaChica(), P)
    await jornadaTms(base.db, { fecha: '2026-09-01', vehiculoOdooId: 1, citacion: 101, estado: 'en_curso' })
    await jornadaTms(base.db, { fecha: '2026-09-02', vehiculoOdooId: 1, citacion: 103, estado: 'borrador' })
    expect(await delDia('2026-09-01')).toEqual(['odoo:CT/102', 'tms:-'])
    expect(await delDia('2026-09-02')).toEqual(['odoo:CT/103'])
    // Si la lista suma un estado (acá, borrador), la del TMS pasa a contar y la de Odoo sale en el mismo
    // momento, sin esperar a la próxima importación: el camión-día nunca se cuenta dos veces.
    ESTADOS_TMS_QUE_CUENTAN.push('borrador')
    try {
      expect(await delDia('2026-09-02')).toEqual(['tms:-'])
    } finally {
      ESTADOS_TMS_QUE_CUENTAN.pop()
    }
    expect(await delDia('2026-09-02')).toEqual(['odoo:CT/103'])
  })

  it('una jornada del TMS que salió sin citación (escritura apagada) se queda con la que Odoo despacha para ese camión ese día', async () => {
    const tms = await jornadaTms(base.db, { fecha: '2026-09-02', vehiculoOdooId: 2 })
    const l = lecturaChica()
    l.citaciones.push({ ...l.citaciones[1], id: 105, name: 'CT/105', date: '2026-09-02', transport_id: 2, amount_service: 650_000, amount_extra_hours: null })
    await importarHistoriaOdoo(base.db, l, P)
    expect(await delDia('2026-09-02')).toEqual(['odoo:CT/103', 'tms:CT/105'])
    const [j] = await base.db.select().from(jornadas).where(eq(jornadas.id, tms))
    expect(j).toMatchObject({ odooCitacionId: 105, costoRealServicio: 650_000 })
    // Idempotente.
    await importarHistoriaOdoo(base.db, l, P)
    expect(await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 105))).toHaveLength(1)
  })
})

describe('lo que llevó una jornada del TMS', () => {
  it('los remitos que Odoo anuló después de planificar no suman bultos, remitos ni destinos', async () => {
    const base = await baseDePrueba()
    try {
      await aplicarLectura(base.db, lecturaChica())
      const id = await jornadaTms(base.db, { fecha: '2026-09-03', vehiculoOdooId: 1 })
      const [a, b] = await base.db
        .insert(destinos)
        .values([
          { clave: 'dir:prueba a', nombre: 'A', direccion: 'A 1' },
          { clave: 'dir:prueba b', nombre: 'B', direccion: 'B 2' },
        ])
        .returning({ id: destinos.id })
      const [pa, pb] = await base.db
        .insert(paradas)
        .values([
          { jornadaId: id, destinoId: a.id, orden: 1 },
          { jornadaId: id, destinoId: b.id, orden: 2 },
        ])
        .returning({ id: paradas.id })
      await base.db.insert(pedidos).values([
        { nombre: 'R1', bultos: 180, paradaId: pa.id, estado: 'planificado', importe: 900_000 },
        // El cliente lo anuló en Odoo: la sincronización lo pasa a anulado y queda colgado de su parada.
        { nombre: 'R2', bultos: 40, paradaId: pb.id, estado: 'anulado', importe: 200_000 },
      ])
      const [f] = await filasDeCostos(base.db, { desde: '2026-09-03', hasta: '2026-09-03' })
      expect(f).toMatchObject({ bultos: 180, remitos: 1, paradas: 1, importe: 900_000, remitosConImporte: 1 })
    } finally {
      await base.close()
    }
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
    // Bultos pickeados de los renglones (sin retiros ni cancelados), como el tablero de Odoo, pero enteros: cada
    // renglón redondeado para arriba (Odoo trae bultos equivalentes con decimales; una caja empezada es una caja).
    const renglones = foto!.lineasHojaRuta!.filter((x) => !x.is_canceled && x.type_roadmap !== 'pickup')
    expect(t.bultos).toBe(renglones.reduce((s, x) => s + bultosEnteros(x.bulk_picking), 0))
    expect(t.bultos).toBeGreaterThanOrEqual(renglones.reduce((s, x) => s + (x.bulk_picking ?? 0), 0))
  })

  it('leída como llega por JSON-RPC (lo vacío como 0.0) da lo mismo que la foto', async () => {
    const otra = await baseDePrueba()
    try {
      const comoRpc = { ...foto!, citaciones: foto!.citaciones.map((c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v === null && k !== 'observations' && k !== 'area' ? 0 : v])) as typeof c) }
      await aplicarLectura(otra.db, comoRpc)
      await importarHistoriaOdoo(otra.db, comoRpc, P)
      const rango = { desde: '2026-01-01', hasta: '2026-12-31', retiros: true }
      const a = totalizar(await filasDeCostos(base.db, rango))
      const b = totalizar(await filasDeCostos(otra.db, rango))
      expect(b).toMatchObject({ jornadas: a.jornadas, servicio: a.servicio, extra: a.extra, extraEstimada: a.extraEstimada, peajes: a.peajes, total: a.total, avisos: a.avisos })
      expect(a.extraEstimada).toBeGreaterThan(1_000_000)
    } finally {
      await otra.close()
    }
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
