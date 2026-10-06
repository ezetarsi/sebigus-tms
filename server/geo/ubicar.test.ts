/**
 * La geocodificación en segundo plano y "volver a geocodificar" contra PGlite: el punto marcado a
 * mano por el analista no lo pisa nada automático, aunque lo marque mientras se está geocodificando.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Bus, type EventoBus } from '../bus'
import { loadConfig } from '../config'
import type { Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { destinos, pedidos } from '../db/schema'
import { silentLogger } from '../log'
import type { OdooTms } from '../odoo/tipos'
import { MotorDistancia } from './motores'
import type { DireccionGeo, Geocodificador, ResultadoGeo } from './tipos'
import { reubicarDestino, ubicarPendientes } from './ubicar'

/** Un geocodificador que no contesta hasta que se lo suelta (como Georef + Nominatim, que tardan). */
class GeoConPausa implements Geocodificador {
  respuesta: ResultadoGeo | null = { lat: -34.7, lng: -58.5, fuente: 'georef', precision: 'calle', dudosa: true, motivo: 'Georef no tiene la altura' }
  pedidos: string[] = []
  private soltar: () => void = () => {}
  private puerta: Promise<void> = Promise.resolve()

  pausar() {
    this.puerta = new Promise((ok) => (this.soltar = ok))
  }
  seguir() {
    this.soltar()
  }
  async geocodificar(d: DireccionGeo): Promise<ResultadoGeo | null> {
    this.pedidos.push(d.texto)
    await this.puerta
    return this.respuesta
  }
  /** Espera a que le pidan algo (el bucle ya leyó la lista y está en ese destino). */
  async pedido(n = 1) {
    while (this.pedidos.length < n) await new Promise((ok) => setTimeout(ok, 5))
  }
}

const PIN = { lat: -34.6705, lng: -58.4012 }

let database: Database
let ctx: Contexto
const geo = new GeoConPausa()
const eventos: EventoBus[] = []

/** Lo mismo que guarda PATCH /api/destinos/:id cuando el analista marca el punto. */
async function marcarAMano(id: number, p = PIN) {
  await database.db.update(destinos).set({ lat: p.lat, lng: p.lng, geoFuente: 'manual', geoPrecision: 'manual', geoRevisar: false, geoMotivo: null, actualizado: new Date() }).where(eq(destinos.id, id))
}

async function destino(id: number) {
  const [d] = await database.db.select().from(destinos).where(eq(destinos.id, id))
  return d
}

async function nuevoDestino(datos: Partial<typeof destinos.$inferInsert> = {}) {
  const [d] = await database.db
    .insert(destinos)
    .values({ clave: `dir:${Math.random()}`, nombre: 'Expreso', direccion: 'Pergamino 3751, Villa Soldati', ...datos })
    .returning()
  await database.db.insert(pedidos).values({ nombre: `R/${d.id}`, destinoId: d.id, bultos: 3 })
  return d
}

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  const bus = new Bus()
  bus.escuchar(['*'], (e) => eventos.push(e))
  ctx = { database, config: loadConfig({ DATA_DIR: 'data/test-ubicar' }), log: silentLogger, bus, odoo: {} as OdooTms, geocodificador: geo, motor: new MotorDistancia() }
})
afterAll(async () => database?.close())
beforeEach(async () => {
  // Cada caso arranca sin otros destinos pendientes de ubicar.
  await database.db.update(destinos).set({ lat: -34.6, lng: -58.4 })
  geo.pedidos = []
  geo.respuesta = { lat: -34.7, lng: -58.5, fuente: 'georef', precision: 'calle', dudosa: true, motivo: 'Georef no tiene la altura' }
  eventos.length = 0
})

describe('ubicarPendientes', () => {
  it('no pisa el punto que el analista marcó mientras se geocodificaba', async () => {
    const d = await nuevoDestino()
    geo.pausar()
    const corrida = ubicarPendientes(ctx)
    await geo.pedido()
    await marcarAMano(d.id)
    geo.seguir()
    expect(await corrida).toBe(0)
    expect(await destino(d.id)).toMatchObject({ ...PIN, geoFuente: 'manual', geoRevisar: false, geoMotivo: null })
    expect(eventos.some((e) => e.tipo === 'destino-ubicado')).toBe(false)
  })

  it('si no la encuentra, tampoco vuelve a mandar "a revisar" un punto marcado a mano en el medio', async () => {
    const d = await nuevoDestino()
    geo.respuesta = null
    geo.pausar()
    const corrida = ubicarPendientes(ctx)
    await geo.pedido()
    await marcarAMano(d.id)
    geo.seguir()
    await corrida
    expect(await destino(d.id)).toMatchObject({ ...PIN, geoFuente: 'manual', geoRevisar: false, geoMotivo: null })
  })

  it('sin nadie en el medio, lo ubica y avisa', async () => {
    const d = await nuevoDestino()
    expect(await ubicarPendientes(ctx)).toBe(1)
    expect(await destino(d.id)).toMatchObject({ lat: -34.7, lng: -58.5, geoFuente: 'georef', geoRevisar: true })
    expect(eventos.filter((e) => e.tipo === 'destino-ubicado')).toHaveLength(1)
  })

  it('un "no encontrado" que se repite no toca el destino (la ficha abierta no pierde lo que se escribe)', async () => {
    const d = await nuevoDestino()
    geo.respuesta = null
    await ubicarPendientes(ctx)
    const primera = await destino(d.id)
    expect(primera).toMatchObject({ lat: null, geoRevisar: true, geoMotivo: expect.stringMatching(/No se encontró/) })
    await new Promise((ok) => setTimeout(ok, 5))
    await ubicarPendientes(ctx)
    expect((await destino(d.id)).actualizado).toEqual(primera.actualizado)
  })
})

describe('reubicarDestino ("volver a geocodificar")', () => {
  it('no pisa el pin manual que se marcó mientras preguntaba', async () => {
    const d = await nuevoDestino({ lat: -34.66, lng: -58.43, geoFuente: 'georef', geoPrecision: 'exacta' })
    geo.pausar()
    const pedido = reubicarDestino(ctx, d.id)
    await geo.pedido()
    await marcarAMano(d.id)
    geo.seguir()
    expect(await pedido).toMatchObject({ ...PIN, geoFuente: 'manual' })
    expect(await destino(d.id)).toMatchObject({ ...PIN, geoFuente: 'manual', geoRevisar: false })
    expect(eventos.some((e) => e.tipo === 'destino-editado')).toBe(false)
  })

  it('con "forzar" descarta el pin manual que se veía, pero no otro que se marcó en el medio', async () => {
    const d = await nuevoDestino({ lat: -34.66, lng: -58.43, geoFuente: 'manual', geoPrecision: 'manual' })
    expect(await reubicarDestino(ctx, d.id)).toMatchObject({ lat: -34.66, geoFuente: 'manual' })
    expect(await reubicarDestino(ctx, d.id, { aunqueSeaManual: true })).toMatchObject({ lat: -34.7, geoFuente: 'georef' })

    await marcarAMano(d.id, { lat: -34.61, lng: -58.41 })
    geo.pausar()
    const pedido = reubicarDestino(ctx, d.id, { aunqueSeaManual: true })
    await geo.pedido(2)
    await marcarAMano(d.id)
    geo.seguir()
    await pedido
    expect(await destino(d.id)).toMatchObject({ ...PIN, geoFuente: 'manual' })
  })
})
