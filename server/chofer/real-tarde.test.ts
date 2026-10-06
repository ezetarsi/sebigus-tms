/**
 * Terminé sin señal: la operación "terminar" de la cola web suele llegar antes que los puntos que el
 * GPS de la app Android tenía guardados (salen en segundo plano cuando vuelve la red). Lo real (km
 * del GPS) se rehace cuando llegan, no queda corto para siempre.
 */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jornadas } from '../db/schema'
import { a, crearEntorno, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'

vi.mock('../odoo/escribir', () => ({
  // Las escrituras a Odoo van por la cola (chofer/odoo.ts): apagada, no se anota nada.
  escribeEnOdoo: () => false,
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

/** `n` puntos cada 30 s desde `desdeMin`, unos 200 m uno del otro (≈ 24 km/h). */
const tramo = (desdeMin: number, n: number, lat0 = -34.67) =>
  Array.from({ length: n }, (_, i) => ({ ts: a(desdeMin) + i * 30_000, lat: lat0 + i * 0.0018, lng: -58.42, precision: 8, velocidad: 6.7 }))

const real = async () => (await e.db.select({ real: jornadas.real }).from(jornadas).where(eq(jornadas.id, s.jornada.id)))[0].real

describe('posiciones que llegan después de terminar', () => {
  it('rehacen los km del GPS de lo real', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    // Lo que llegó en vivo antes de quedarse sin señal.
    await yo.post('/api/chofer/posiciones', { posiciones: tramo(430, 6) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    const alTerminar = (await real())!.metrosGps
    expect(alTerminar).toBeGreaterThan(900)

    // La última hora, que estaba en el teléfono: llega cuando vuelve la red.
    const r = await yo.post<{ nuevas: number }>('/api/chofer/posiciones', { posiciones: tramo(640, 10, -34.6) })
    expect(r.json.nuevas).toBe(10)
    const despues = (await real())!.metrosGps
    expect(despues).toBeGreaterThan(alTerminar + 1500)
  })

  it('lo que es de después del fin no cuenta ni rehace nada', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post('/api/chofer/posiciones', { posiciones: tramo(430, 6) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    const antes = await real()
    await yo.post('/api/chofer/posiciones', { posiciones: tramo(710, 6, -34.6) })
    expect(await real()).toEqual(antes)
  })
})
