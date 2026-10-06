/** Dos teléfonos en la misma jornada (el del chofer y el del acompañante, o uno que volvió con la cola llena). */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { paradas, pedidos } from '../db/schema'
import type { JornadaReal } from '../../shared/chofer'
import { a, crearEntorno, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'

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
const estadosPedidos = async () => Object.fromEntries((await e.db.select().from(pedidos).orderBy(pedidos.nombre)).map((p) => [p.nombre, p.estado]))

describe('dos teléfonos en la misma parada', () => {
  it('lo que se marcó antes y llega después no pisa lo más nuevo', async () => {
    const a1 = await ingresar(e)
    const b1 = await ingresar(e)
    const p = s.paradas[0]
    // B entrega a las 10:00 con señal.
    await b1.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(600), receptor: 'Juan' })
    // A tenía en la cola un "No pude" de las 9:00 y lo manda a la noche.
    const r = await a1.post<Resp>(`/api/chofer/paradas/${p.id}/no-entregada`, { id: nuevoId(), ts: a(540), motivo: 'cerrado' })
    expect(r.status).toBe(200)
    expect(r.json.estado).toBe('entregada')
    const [fila] = await e.db.select().from(paradas).where(eq(paradas.id, p.id))
    expect(fila).toMatchObject({ estado: 'entregada', receptor: 'Juan', motivo: null })
    expect(fila.salidaReal?.getTime()).toBe(a(600))
    expect(await estadosPedidos()).toMatchObject({ 'R-001': 'entregado', 'R-002': 'entregado' })
    // Una corrección más nueva sí cambia.
    await a1.post(`/api/chofer/paradas/${p.id}/no-entregada`, { id: nuevoId(), ts: a(610), motivo: 'rechazo' })
    const [despues] = await e.db.select().from(paradas).where(eq(paradas.id, p.id))
    expect(despues).toMatchObject({ estado: 'no_entregada', motivo: 'rechazo' })
  })
})
