/**
 * Los bultos de Odoo vienen con decimales largos (unidades / unidades por bulto) y su suma en coma flotante
 * deja colas: lo que se guarda de una entrega tiene un decimal como mucho, como lo ve el chofer, y una
 * entrega es parcial sólo si lo entregado es menos de lo que se ve.
 */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paradas, pedidos } from '../db/schema'
import { a, crearEntorno, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'

vi.mock('../odoo/escribir', () => ({
  escribeEnOdoo: () => true,
  registrarParadaEnOdoo: async () => ({ escrito: false }),
  cerrarJornadaEnOdoo: async () => ({ escrito: false }),
  escribirPlanEnOdoo: async () => ({ escrito: false }),
}))

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>

beforeEach(async () => {
  e = await crearEntorno()
  s = await sembrarJornada(e.db)
})
afterEach(async () => {
  await e.cerrar()
})

type Resp = { ok: boolean; estado?: string }

/** Los remitos de la parada A con bultos como los de Odoo: 28,41 + 34,326 (= 62,736). */
async function bultosDeOdoo() {
  const p = s.paradas[0]
  const [r1, r2] = await e.db.select().from(pedidos).where(eq(pedidos.paradaId, p.id)).orderBy(pedidos.nombre)
  await e.db.update(pedidos).set({ bultos: 28.41 }).where(eq(pedidos.id, r1.id))
  await e.db.update(pedidos).set({ bultos: 34.326 }).where(eq(pedidos.id, r2.id))
  return p
}

describe('bultos entregados', () => {
  it('sin decir cuántos, se guarda la suma con un decimal y queda entregada', async () => {
    const p = await bultosDeOdoo()
    const yo = await ingresar(e)
    const r = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(525) })
    expect(r.json.estado).toBe('entregada')
    const [fila] = await e.db.select().from(paradas).where(eq(paradas.id, p.id))
    expect(fila.bultosEntregados).toBe(62.7)
  })

  it('lo que ve el chofer (62,7 de 62,736) es todo: no queda como parcial', async () => {
    const p = await bultosDeOdoo()
    const yo = await ingresar(e)
    const r = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(525), bultosEntregados: 62.7 })
    expect(r.json.estado).toBe('entregada')
  })

  it('una cola de coma flotante que llegue igual se guarda redondeada; menos de lo que iba es parcial', async () => {
    const p = await bultosDeOdoo()
    const yo = await ingresar(e)
    const r = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(525), bultosEntregados: 61.60000000000001 })
    expect(r.json.estado).toBe('parcial')
    const [fila] = await e.db.select().from(paradas).where(eq(paradas.id, p.id))
    expect(fila.bultosEntregados).toBe(61.6)
  })
})
