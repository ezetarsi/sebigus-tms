/** Lo que Odoo anula mientras el camión está en la calle: el chofer no lo ve, no cuenta y no se pisa. */
import { inArray } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pedidos } from '../db/schema'
import type { JornadaReal, MiJornada } from '../../shared/chofer'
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

describe('lo que Odoo anuló durante la ruta', () => {
  it('no se le muestra al chofer, no cuenta para la entrega y no se pisa', async () => {
    const [r1, r2, r3, r4] = s.pedidos
    await e.db.update(pedidos).set({ estado: 'anulado' }).where(inArray(pedidos.id, [r2.id, r3.id, r4.id]))
    const yo = await ingresar(e)
    const mi = (await yo.get<MiJornada>('/api/chofer/jornada')).json
    const pa = mi.vueltas[0].paradas[0]
    expect(pa.remitos.map((x) => x.nombre)).toEqual(['R-001'])
    expect(pa.bultos).toBe(10)
    // Entrega los 10 bultos de R-001: es una entrega completa, no parcial.
    expect((await yo.post<Resp>(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520), bultosEntregados: 10 })).json.estado).toBe('entregada')
    await yo.post(`/api/chofer/paradas/${s.paradas[1].id}/no-entregada`, { id: nuevoId(), ts: a(600), motivo: 'cerrado' })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    const est = await e.db.select().from(pedidos).where(inArray(pedidos.id, [r1.id, r2.id, r3.id, r4.id])).orderBy(pedidos.nombre)
    expect(est.map((x) => x.estado)).toEqual(['entregado', 'anulado', 'anulado', 'anulado'])
  })
})
