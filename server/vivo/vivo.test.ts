import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crearUsuario } from '../auth'
import { a, crearEntorno, fotoJpeg, ingresar, nuevoId, sembrarJornada, FECHA, type Entorno } from '../chofer/prueba'
import type { DetalleJornada, EstadoVivo } from '../../shared/chofer'
import { estadoVivo } from './estado'

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>

beforeEach(async () => {
  e = await crearEntorno()
  s = await sembrarJornada(e.db)
})
afterEach(async () => {
  await e.cerrar()
})

async function cookieMonitor() {
  await crearUsuario(e.db, { usuario: 'mira', nombre: 'Mira', rol: 'monitor', contrasena: 'clave-segura-1' })
  const r = await e.app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'mira', contrasena: 'clave-segura-1' }) })
  return r.headers.get('set-cookie')!.split(';')[0]
}

describe('En vivo', () => {
  it('posiciones se lee por jornada y hora sin el celular: tiene su índice además del único con el celular', async () => {
    const r = (await e.db.execute(sql`select indexname, indexdef from pg_indexes where tablename = 'posiciones'`)) as unknown as { rows: { indexname: string; indexdef: string }[] }
    const def = (n: string) => r.rows.find((x) => x.indexname === n)?.indexdef ?? ''
    expect(def('posiciones_jornada_disp_ts_idx')).toMatch(/UNIQUE INDEX .*(jornada_id, dispositivo, ts)/)
    expect(def('posiciones_jornada_ts_idx')).toMatch(/INDEX .*(jornada_id, ts)/)
    expect(def('posiciones_jornada_ts_idx')).not.toMatch(/UNIQUE/)
  })

  it('estado del día: avance, posición, atraso contra el plan y alertas', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(425) })
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/llegue`, { id: nuevoId(), ts: a(530) })
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(550) })
    await yo.post('/api/chofer/posiciones', { posiciones: [{ ts: a(551), lat: -34.6, lng: -58.4, velocidad: 0 }] })

    const est = await estadoVivo(e.db, FECHA, new Date(a(560)))
    expect(est.jornadas).toHaveLength(1)
    const j = est.jornadas[0]
    expect(j.paradas).toMatchObject({ total: 3, cerradas: 1, entregadas: 1 })
    expect(j.avance).toBeCloseTo(1 / 3)
    expect(j.ultimaPosicion).toMatchObject({ lat: -34.6, lng: -58.4 })
    // Salió de A a las 9:10 y el plan decía 8:40: 30 min tarde.
    expect(j.atrasoMin).toBe(30)
    expect(j.finProyectado).toBe(870)
    expect(j.proxima).toMatchObject({ id: s.paradas[1].id, estado: 'en_camino' })
    expect(j.alertas.map((x) => x.tipo)).toEqual(['atraso'])
    expect(j.pagoConsumidoMin).toBe(140)
  })

  it('la API pide usuario, y el detalle trae plan vs real, recorrido y la foto', async () => {
    const yo = await ingresar(e)
    expect((await e.app.request(`/api/vivo/estado?fecha=${FECHA}`)).status).toBe(401)
    // El token del chofer no sirve para el monitor.
    expect((await e.app.request(`/api/vivo/estado?fecha=${FECHA}`, { headers: { authorization: `Chofer ${yo.token}` } })).status).toBe(401)

    await yo.post('/api/chofer/posiciones', { posiciones: [0, 1, 2].map((i) => ({ ts: a(430 + i), lat: -34.67 + i * 0.001, lng: -58.42 })) })
    await yo.multipart(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520), receptor: 'Pepe' }, fotoJpeg())

    const cookie = await cookieMonitor()
    const r = await e.app.request(`/api/vivo/estado?fecha=${FECHA}`, { headers: { cookie } })
    expect(r.status).toBe(200)
    const est = (await r.json()) as EstadoVivo
    expect(est.jornadas[0].codigo).toBe('123456')

    const d = (await (await e.app.request(`/api/vivo/jornadas/${s.jornada.id}`, { headers: { cookie } })).json()) as DetalleJornada
    expect(d.recorrido).toHaveLength(3)
    expect(d.recorrido[0]).toEqual([-58.42, -34.67, a(430)])
    expect(d.paradas[0]).toMatchObject({ estado: 'entregada', receptor: 'Pepe', etaLlegada: 500 })
    expect(d.paradas[0].foto).toMatch(/^\/api\/vivo\/fotos\/\d+\/parada-/)
    const foto = await e.app.request(d.paradas[0].foto!, { headers: { cookie } })
    expect(foto.status).toBe(200)
    expect(foto.headers.get('content-type')).toBe('image/jpeg')
    expect((await e.app.request(`/api/vivo/fotos/${s.jornada.id}/..%2F..%2Fsecreto.txt`, { headers: { cookie } })).status).toBe(404)
  })
})
