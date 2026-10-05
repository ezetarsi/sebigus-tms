/**
 * La API del WMS (hoja de carga, remitos listos, estado de un remito) y la búsqueda de Destinos,
 * contra la app de verdad con una base en memoria.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { crearApp } from '../app'
import { crearUsuario } from '../auth'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { destinos, jornadas, paradas, pedidos, planes, transportistas, vehiculos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import { OdooApagado } from '../odoo/snapshot'

const CLAVE = 'clave-wms-de-prueba'
let database: Database
let app: ReturnType<typeof crearApp>
let sinClave: ReturnType<typeof crearApp>
const eventosBus: { tipo: string }[] = []

function contexto(env: Record<string, string>): Contexto {
  const bus = new Bus()
  bus.escuchar(['pedidos'], (e) => eventosBus.push(e))
  return {
    database,
    config: loadConfig({ ODOO_MODO: 'apagado', ...env }),
    log: silentLogger,
    bus,
    odoo: new OdooApagado(),
    geocodificador: {
      geocodificar: async () => null,
      buscar: async (q) => [{ lat: -34.66, lng: -58.43, etiqueta: `${q.toUpperCase()}, Comuna 8`, precision: 'exacta', fuente: 'georef' }],
    },
    motor: new MotorDistancia(),
  }
}

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  app = crearApp(contexto({ TMS_API_KEY: CLAVE }))
  sinClave = crearApp(contexto({}))
  const db = database.db
  const [t] = await db.insert(transportistas).values({ odooId: 209, nombre: 'BENTO', reparte: true }).returning()
  const [v] = await db.insert(vehiculos).values({ odooId: 592, nombre: 'Camion Bento 121', patente: 'LGG 987', transportistaId: t.id }).returning()
  const [a] = await db.insert(destinos).values({ clave: 'dir:a', nombre: 'La Brujita', direccion: 'Paracas 253, CABA' }).returning()
  const [b] = await db.insert(destinos).values({ clave: 'dir:b', nombre: 'Expreso Sur', direccion: 'San Pedrito 3434, CABA', esExpreso: true }).returning()
  const [cc] = await db.insert(destinos).values({ clave: 'dir:c', nombre: 'El Mundo del Juguete', direccion: 'Lavalle 2540, CABA' }).returning()
  const [plan] = await db.insert(planes).values({ fecha: '2026-10-06', estado: 'confirmado' }).returning()
  const [j] = await db.insert(jornadas).values({ planId: plan.id, vehiculoId: v.id, color: '#df1484', redondeo: { tipo: 'exacto' }, inicioMin: 420 }).returning()
  const [p1] = await db.insert(paradas).values({ jornadaId: j.id, destinoId: a.id, vuelta: 1, orden: 1, etaLlegada: 480 }).returning()
  const [p2] = await db.insert(paradas).values({ jornadaId: j.id, destinoId: b.id, vuelta: 1, orden: 2, etaLlegada: 530 }).returning()
  const [p3] = await db.insert(paradas).values({ jornadaId: j.id, destinoId: cc.id, vuelta: 2, orden: 1 }).returning()
  await db.insert(pedidos).values([
    { odooId: 13001, nombre: 'RI/00001', codigoWms: 'T1', destinoId: a.id, bultos: 8, paradaId: p1.id, estado: 'planificado', clienteNombre: 'LA BRUJITA' },
    { odooId: 13002, nombre: 'RI/00002', codigoWms: 'T2', destinoId: b.id, bultos: 30, paradaId: p2.id, estado: 'planificado' },
    { odooId: 13003, nombre: 'RI/00003', codigoWms: 'T3', destinoId: b.id, bultos: 12, paradaId: p2.id, estado: 'planificado' },
    { odooId: 13004, nombre: 'RI/00004', codigoWms: 'T4', destinoId: cc.id, bultos: 2, paradaId: p3.id, estado: 'planificado' },
  ])
  await crearUsuario(db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'una-contrasena-larga' })
})
afterAll(async () => database?.close())

const conClave = (ruta: string, init: RequestInit = {}) => app.request(ruta, { ...init, headers: { 'X-API-Key': CLAVE, 'Content-Type': 'application/json', ...(init.headers ?? {}) } })

describe('API del WMS', () => {
  it('sin TMS_API_KEY la API está apagada; sin clave o con otra, 401', async () => {
    expect((await sinClave.request('/api/integraciones/salud', { headers: { 'X-API-Key': 'x' } })).status).toBe(503)
    expect((await app.request('/api/integraciones/salud')).status).toBe(401)
    expect((await app.request('/api/integraciones/salud', { headers: { 'X-API-Key': 'otra' } })).status).toBe(401)
    expect((await conClave('/api/integraciones/salud')).status).toBe(200)
  })

  it('la hoja de carga va por camión y vuelta, en el orden inverso al de entrega', async () => {
    const r = await conClave('/api/integraciones/wms/hoja-de-carga?fecha=2026-10-06')
    expect(r.status).toBe(200)
    const h = (await r.json()) as {
      jornadas: { vehiculo: { nombre: string }; citacion: string; vueltas: { numero: number; bultos: number; remitos: number; paradas: { ordenCarga: number; ordenEntrega: number; destino: { nombre: string }; remitos: { remito: string }[]; llegadaEstimada: string | null }[] }[] }[]
    }
    expect(h.jornadas).toHaveLength(1)
    const [j] = h.jornadas
    expect(j).toMatchObject({ vehiculo: { nombre: 'Camion Bento 121' }, citacion: '07:00' })
    expect(j.vueltas.map((v) => v.numero)).toEqual([1, 2])
    const v1 = j.vueltas[0]
    expect(v1).toMatchObject({ bultos: 50, remitos: 3 })
    // Primero se carga lo que se entrega último.
    expect(v1.paradas.map((p) => [p.ordenCarga, p.ordenEntrega, p.destino.nombre])).toEqual([
      [1, 2, 'Expreso Sur'],
      [2, 1, 'La Brujita'],
    ])
    expect(v1.paradas[0].remitos.map((x) => x.remito)).toEqual(['RI/00002', 'RI/00003'])
    expect(v1.paradas[1].llegadaEstimada).toBe('08:00')
  })

  it('sin plan para la fecha, 404 con mensaje', async () => {
    const r = await conClave('/api/integraciones/wms/hoja-de-carga?fecha=2026-10-09')
    expect(r.status).toBe(404)
    expect(((await r.json()) as { error: string }).error).toMatch(/No hay plan/)
  })

  it('marca remitos listos por nombre, odooId o código WMS y avisa los que no encuentra', async () => {
    const r = await conClave('/api/integraciones/wms/listos', {
      method: 'POST',
      body: JSON.stringify({ remitos: [{ remito: 'RI/00001', bultos: 7.5 }, { odooId: 13002 }, { codigoWms: 'T3' }, { remito: 'RI/99999' }], momento: '2026-10-06T09:30:00-03:00' }),
    })
    expect(r.status).toBe(200)
    const j = (await r.json()) as { marcados: number; noEncontrados: unknown[] }
    expect(j.marcados).toBe(3)
    expect(j.noEncontrados).toHaveLength(1)
    const [p] = await database.db.select().from(pedidos).where(eq(pedidos.nombre, 'RI/00001'))
    expect(p.listoDespacho?.toISOString()).toBe('2026-10-06T12:30:00.000Z')
    expect(p.bultosPreparados).toBe(7.5)
    expect(eventosBus.some((e) => e.tipo === 'remitos-listos')).toBe(true)

    const h = (await (await conClave('/api/integraciones/wms/hoja-de-carga?fecha=2026-10-06')).json()) as { jornadas: { vueltas: { remitosListos: number }[] }[] }
    expect(h.jornadas[0].vueltas[0].remitosListos).toBe(3)

    // Desmarcar
    await conClave('/api/integraciones/wms/listos', { method: 'POST', body: JSON.stringify({ remitos: [{ odooId: 13002 }], listo: false }) })
    const [p2] = await database.db.select().from(pedidos).where(eq(pedidos.odooId, 13002))
    expect(p2.listoDespacho).toBeNull()
  })

  it('datos inválidos: 400', async () => {
    const r = await conClave('/api/integraciones/wms/listos', { method: 'POST', body: JSON.stringify({ remitos: [{ bultos: 3 }] }) })
    expect(r.status).toBe(400)
  })

  it('el estado de un remito dice en qué camión, vuelta y orden va', async () => {
    const r = await conClave('/api/integraciones/wms/remitos?remito=RI/00002')
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({
      remito: 'RI/00002',
      estado: 'planificado',
      destino: { nombre: 'Expreso Sur', esExpreso: true },
      viaje: { fecha: '2026-10-06', vehiculo: 'Camion Bento 121', vuelta: 1, ordenEntrega: 2, llegadaEstimada: '08:50' },
    })
    expect((await conClave('/api/integraciones/wms/remitos?codigoWms=NOPE')).status).toBe(404)
    expect((await conClave('/api/integraciones/wms/remitos')).status).toBe(400)
  })
})

describe('Destinos', () => {
  it('buscar devuelve candidatos al usuario con sesión', async () => {
    const login = await app.request('/api/auth/ingresar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'ana', contrasena: 'una-contrasena-larga' }) })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    expect((await app.request('/api/destinos/buscar?q=pergamino 3751')).status).toBe(401)
    const r = await app.request('/api/destinos/buscar?q=pergamino 3751', { headers: { cookie } })
    expect(await r.json()).toEqual([expect.objectContaining({ etiqueta: 'PERGAMINO 3751, Comuna 8', precision: 'exacta' })])
    const remitos = (await (await app.request('/api/destinos/2/remitos', { headers: { cookie } })).json()) as unknown[]
    expect(remitos).toHaveLength(2)
  })
})
