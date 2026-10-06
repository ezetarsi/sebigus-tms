/**
 * Lo que de lo que marca el chofer cuentan lo real de la jornada y Costos: un peaje una sola vez, los bultos de cada
 * parada, y lo entregado (no lo que no se entregó).
 */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { filasDeCostos } from '../costos/consultas'
import { gastos, jornadas, pedidos } from '../db/schema'
import type { JornadaReal } from '../../shared/chofer'
import { a, crearEntorno, FECHA, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'
import { recalcularReal } from './servicio'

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

  it('cuenta lo entregado, no lo que el chofer no entregó', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    expect((await jornada()).real?.bultosEntregados).toBe(15)
    expect(await fila()).toMatchObject({ bultos: 15, remitos: 2, paradas: 1 })
  })
})
