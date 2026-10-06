/**
 * Lo que de lo que marca el chofer cuentan lo real de la jornada y Costos: un peaje una sola vez, los bultos de cada
 * parada, y lo entregado (no lo que no se entregó).
 */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { filasDeCostos } from '../costos/consultas'
import { importarHistoriaOdoo } from '../costos/importar'
import { gastos, jornadas, pedidos, vehiculos } from '../db/schema'
import type { CierreParaOdoo, LecturaOdoo } from '../odoo/tipos'
import { leerParametros } from '../parametros'
import type { JornadaReal } from '../../shared/chofer'
import { escribirPendientesEnOdoo } from './odoo'
import { a, crearEntorno, FECHA, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'
import { cerrarJornadasVencidas, recalcularReal } from './servicio'

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>

beforeEach(async () => {
  e = await crearEntorno()
  s = await sembrarJornada(e.db)
})
afterEach(async () => {
  await e.cerrar()
})

type Resp = { ok: boolean; repetida: boolean; estado?: string; real?: JornadaReal; error?: string }
const jornada = async () => (await e.db.select().from(jornadas).where(eq(jornadas.id, s.jornada.id)))[0]

describe('lo real de la jornada', () => {
  it('los bultos del plan son los de cada parada (40), sin los anulados', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    const r = await yo.post<Resp>('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    expect(r.json.real?.bultosPlan).toBe(40)
    await e.db.update(pedidos).set({ estado: 'anulado' }).where(eq(pedidos.id, s.pedidos[2].id))
    expect((await recalcularReal(e.db, s.jornada.id))?.bultosPlan).toBe(20)
  })
})

describe('Costos con lo que marcó el chofer', () => {
  const fila = async () => (await filasDeCostos(e.db, { desde: FECHA, hasta: FECHA, jornadaId: s.jornada.id }))[0]

  it('un peaje cuenta una vez, y si el analista borra el gasto, se va', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/gastos', { id: nuevoId(), ts: a(600), gasto: 'peaje', importe: 1850 })
    expect((await jornada()).peajes).toBe(0)
    expect((await fila()).peajes).toBe(1850)
    // El analista lo borra en Costos (DELETE /api/costos/gastos/:id borra la fila).
    await e.db.delete(gastos).where(eq(gastos.jornadaId, s.jornada.id))
    expect((await fila()).peajes).toBe(0)
  })

  it('el peaje que el TMS escribió en la citación no vuelve al leer Odoo: si el analista borra el gasto, se va', async () => {
    // Odoo escribe; la jornada tiene su citación y el camión es de Odoo.
    const llamadas: CierreParaOdoo[] = []
    e.ctx.config = { ...e.ctx.config, odoo: { ...e.ctx.config.odoo, escritura: true } }
    e.ctx.odoo = {
      modo: 'jsonrpc',
      escribe: true,
      leer: async () => {
        throw new Error('no lee')
      },
      escribirJornada: async () => {
        throw new Error('no escribe planes')
      },
      marcarEntrega: async () => {},
      cerrarCitacion: async (c) => void llamadas.push(c),
    }
    await e.db.update(jornadas).set({ odooCitacionId: 777 }).where(eq(jornadas.id, s.jornada.id))
    await e.db.update(vehiculos).set({ odooId: 501 }).where(eq(vehiculos.id, s.vehiculo.id))
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post('/api/chofer/gastos', { id: nuevoId(), ts: a(600), gasto: 'peaje', importe: 1850 })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    await escribirPendientesEnOdoo(e.ctx)
    expect(llamadas.at(-1)?.peajes).toEqual({ cantidad: 1, importe: 1850 })

    // Odoo despacha la citación con los peajes que escribió el TMS y Costos la lee.
    const lectura = (tolls: number): LecturaOdoo => ({
      momento: new Date().toISOString(),
      remitos: [],
      contactos: [],
      transportistas: [],
      vehiculos: [{ id: 501, name: 'Camión 1', patente_trc: 'AB123CD', patente_semi: null, active: true, transport_type_id: null, tipo: null, transportista_id: null, weight_capacity_limit: null, package_limit: null }],
      servicios: [],
      citaciones: [
        {
          id: 777, name: 'CT/777', date: FECHA, empresa_id: null, transport_id: 501, service_id: null, area: 'pg', hour_citation: 7, hour_arrival: 700 / 60,
          extra_hours: 0, tolls_quantity: 1, amount_service: 600_000, amount_extra_hours: 0, tolls_amount: tolls, amount_total: 600_000 + tolls, state: 'completed', observations: null,
        },
      ],
      hojasRuta: [],
      lineasHojaRuta: [],
    })
    await importarHistoriaOdoo(e.db, lectura(1850), await leerParametros(e.db))
    expect((await jornada()).peajes).toBe(0)
    expect((await fila()).peajes).toBe(1850)
    await e.db.delete(gastos).where(eq(gastos.jornadaId, s.jornada.id))
    await importarHistoriaOdoo(e.db, lectura(1850), await leerParametros(e.db))
    expect((await fila()).peajes).toBe(0)

    // Si en Odoo los corrigen a otro importe, ese sí es un dato de Odoo y cuenta.
    await importarHistoriaOdoo(e.db, lectura(2400), await leerParametros(e.db))
    expect((await jornada()).peajes).toBe(2400)
    expect((await fila()).peajes).toBe(2400)
  })

  it('una jornada que se cerró sola sin que el chofer usara la app cuenta lo planificado, con un aviso', async () => {
    await cerrarJornadasVencidas(e.ctx, new Date(a(1440 + 300)))
    const f = await fila()
    expect(f).toMatchObject({ bultos: 40, remitos: 4, paradas: 3 })
    expect(f.avisos.find((x) => x.codigo === 'paradas_sin_marcar')?.texto).toMatch(/3 paradas se cerraron solas.*4 remitos/)
    // Si Odoo dice que uno se entregó, cuenta como entregado y el aviso ya no lo incluye.
    await e.db.update(pedidos).set({ estado: 'entregado' }).where(eq(pedidos.id, s.pedidos[3].id))
    const g = await fila()
    expect(g).toMatchObject({ bultos: 40, remitos: 4 })
    expect(g.avisos.find((x) => x.codigo === 'paradas_sin_marcar')?.texto).toMatch(/2 paradas.*3 remitos/)
  })

  it('cuenta lo entregado, no lo que el chofer no entregó', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    expect((await jornada()).real?.bultosEntregados).toBe(15)
    expect(await fila()).toMatchObject({ bultos: 15, remitos: 2, paradas: 1 })
  })
})
