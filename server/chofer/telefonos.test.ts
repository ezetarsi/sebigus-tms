/**
 * Dos teléfonos en la misma jornada (el del chofer y el del acompañante, o uno que volvió con la cola llena), y
 * logística con los teléfonos de una jornada (desconectar uno, cambiar el código).
 */
import fs from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crearUsuario, reiniciarFrenos } from '../auth'
import { eventos, fotosParadas, paradas, pedidos } from '../db/schema'
import type { JornadaReal } from '../../shared/chofer'
import { a, crearEntorno, fotoJpeg, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'
import type { TelefonoJornada } from './telefonos'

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

  it('la foto de una marca vieja no cambia nada, pero se guarda y queda en la bitácora', async () => {
    const a1 = await ingresar(e)
    const b1 = await ingresar(e)
    const p = s.paradas[0]
    await b1.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(600), receptor: 'Juan' })
    const r = await a1.multipart<Resp>(`/api/chofer/paradas/${p.id}/no-entregada`, { id: nuevoId(), ts: a(540), motivo: 'cerrado' }, fotoJpeg())
    expect(r.json.estado).toBe('entregada')
    const [fila] = await e.db.select().from(paradas).where(eq(paradas.id, p.id))
    expect(fila.estado).toBe('entregada')
    const [ev] = await e.db.select().from(eventos).where(eq(eventos.tipo, 'chofer.marca_vieja'))
    const [foto] = (ev.datos as { archivos: string[] }).archivos
    expect(foto).toBeTruthy()
    expect(fs.existsSync(path.join(e.archivosDir, foto))).toBe(true)
    // Es la foto del lugar del "no pude" (aunque la parada quedó entregada): queda con las fotos de la parada.
    const fotos = await e.db.select().from(fotosParadas).where(eq(fotosParadas.paradaId, p.id))
    expect(fotos.map((f) => [f.archivo, f.tipo])).toEqual([[foto, 'no_entrega']])
  })
})

describe('logística y los teléfonos de una jornada', () => {
  async function analista() {
    await crearUsuario(e.db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba' })
    const r = await e.app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'ana', contrasena: 'clave-de-prueba' }) })
    const cookie = r.headers.get('set-cookie')!.split(';')[0]
    return (metodo: string, ruta: string) => e.app.request(ruta, { method: metodo, headers: { cookie, 'content-type': 'application/json' } })
  }
  const ingresarCon = (codigo: string, nombre?: string) =>
    e.app.request('/api/chofer/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ codigo, nombre }) })

  it('ve quién entró y desconecta un teléfono: ese no vuelve, ni cuando la jornada termina', async () => {
    reiniciarFrenos()
    const pedir = await analista()
    const chofer = await ingresar(e)
    const extrano = await ingresar(e)
    const lista = (await (await pedir('GET', `/api/vivo/jornadas/${s.jornada.id}/telefonos`)).json()) as { telefonos: TelefonoJornada[] }
    expect(lista.telefonos).toHaveLength(2)
    const idExtrano = lista.telefonos[1].id
    expect((await pedir('DELETE', `/api/vivo/jornadas/${s.jornada.id}/telefonos/${idExtrano}`)).status).toBe(200)
    expect((await extrano.get('/api/chofer/jornada')).status).toBe(401)
    expect((await chofer.get('/api/chofer/jornada')).status).toBe(200)
    const [ev] = await e.db.select().from(eventos).where(eq(eventos.tipo, 'chofer.telefonos_desconectados'))
    expect(ev.datos).toMatchObject({ motivo: 'desconectado', telefonos: [{ id: idExtrano }] })
    // Terminada la jornada, el desconectado sigue afuera.
    await chofer.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    expect((await extrano.get('/api/chofer/jornada')).status).toBe(401)
    expect((await extrano.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(430) })).status).toBe(401)
  })

  it('cambia el código: el viejo deja de servir, todos los teléfonos quedan afuera y con el nuevo se entra', async () => {
    reiniciarFrenos()
    const pedir = await analista()
    const chofer = await ingresar(e)
    const r = await pedir('POST', `/api/vivo/jornadas/${s.jornada.id}/codigo`)
    expect(r.status).toBe(200)
    const { codigo, desconectados } = (await r.json()) as { codigo: string; desconectados: number }
    expect(codigo).toMatch(/^\d{6}$/)
    expect(codigo).not.toBe('123456')
    expect(desconectados).toBe(1)
    expect((await chofer.get('/api/chofer/jornada')).status).toBe(401)
    expect((await ingresarCon('123456')).status).toBe(404)
    expect((await ingresarCon(codigo, 'Juan')).status).toBe(200)
  })

  it('sólo un analista desconecta o cambia el código', async () => {
    reiniciarFrenos()
    await crearUsuario(e.db, { usuario: 'mon', nombre: 'Monitor', rol: 'monitor', contrasena: 'clave-de-prueba' })
    const r = await e.app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'mon', contrasena: 'clave-de-prueba' }) })
    const cookie = r.headers.get('set-cookie')!.split(';')[0]
    expect((await e.app.request(`/api/vivo/jornadas/${s.jornada.id}/codigo`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' } })).status).toBe(403)
    expect((await e.app.request(`/api/vivo/jornadas/${s.jornada.id}/telefonos`, { headers: { cookie } })).status).toBe(200)
  })
})
