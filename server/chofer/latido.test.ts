/**
 * El latido de la app Android devuelve el estado de la jornada: con eso el servicio de GPS del
 * teléfono se apaga solo cuando la jornada terminó (aunque se haya terminado desde otro teléfono).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { a, crearEntorno, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'

vi.mock('../odoo/escribir', () => ({
  registrarParadaEnOdoo: async () => ({ escrito: false }),
  cerrarJornadaEnOdoo: async () => ({ escrito: false }),
  escribirPlanEnOdoo: async () => ({ escrito: false }),
}))

let e: Entorno
beforeEach(async () => {
  e = await crearEntorno()
  await sembrarJornada(e.db)
})
afterEach(async () => {
  await e.cerrar()
})

describe('latido de la app Android', () => {
  it('contesta el estado de la jornada, también cuando la terminaron desde otro teléfono', async () => {
    const telefono = await ingresar(e)
    const otro = await ingresar(e)
    await telefono.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(425) })
    const latido = { ts: a(430), app: 'android', gps: true }

    const r1 = await telefono.post<{ ok: boolean; estado: string | null }>('/api/chofer/latido', latido)
    expect(r1.status).toBe(200)
    expect(r1.json).toMatchObject({ ok: true, estado: 'en_curso' })

    await otro.post('/api/chofer/terminar', { id: nuevoId(), ts: a(800) })
    const r2 = await telefono.post<{ ok: boolean; estado: string | null }>('/api/chofer/latido', { ...latido, ts: a(801) })
    expect(r2.json).toMatchObject({ ok: true, estado: 'terminada' })
  })
})
