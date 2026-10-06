/**
 * La geocodificación en segundo plano, "volver a geocodificar" y la pasada de reglas nuevas contra
 * PGlite: el punto marcado a mano por el analista no lo pisa nada automático, aunque lo marque
 * mientras se está geocodificando.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Bus, type EventoBus } from '../bus'
import { loadConfig } from '../config'
import type { Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { config, destinos, pedidos } from '../db/schema'
import { silentLogger } from '../log'
import type { OdooTms } from '../odoo/tipos'
import { MotorDistancia } from './motores'
import type { DireccionGeo, Geocodificador, ResultadoGeo } from './tipos'
import {
  CLAVE_REGLAS_GEO,
  MOTIVO_SIN_ENCONTRAR_REGLAS,
  normalizarRequisitosGuardados,
  repasarAlArrancar,
  repasarConReglasNuevas,
  reubicarDestino,
  ubicarPendientes,
} from './ubicar'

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

describe('repasarConReglasNuevas (lo ya ubicado con las reglas viejas del geocodificador)', () => {
  /** El geocodificador con las reglas nuevas: responde por dirección; `caido`: un proveedor no responde. */
  const nuevas = {
    caido: false,
    pedidos: [] as string[],
    respuestas: new Map<string, ResultadoGeo>(),
    async geocodificar(d: DireccionGeo, o?: { estricto?: boolean }): Promise<ResultadoGeo | null> {
      this.pedidos.push(d.texto)
      if (this.caido && o?.estricto) throw new Error('Georef respondió 503')
      return this.respuestas.get(d.texto) ?? null
    },
  }
  const ctxNuevas = () => ({ ...ctx, geocodificador: nuevas })
  const ZARATE = 'JOSE MARTI 1645, ZARATE'
  const zarateBien: ResultadoGeo = { lat: -34.0975, lng: -59.0275, fuente: 'georef', precision: 'exacta', dudosa: false, normalizada: 'JOSE MARTI 1645, Zárate' }

  beforeEach(async () => {
    // Sólo los destinos de cada caso, y la versión sin marcar (como una base de antes).
    await database.db.delete(pedidos)
    await database.db.delete(destinos)
    await database.db.delete(config).where(eq(config.clave, CLAVE_REGLAS_GEO))
    nuevas.pedidos = []
    nuevas.caido = false
    nuevas.respuestas.clear()
  })

  it('corrige lo que ubicó el geocodificador, sin tocar los manuales ni los de Odoo, y una sola vez por versión', async () => {
    const PERON = 'PERON 2282, 1044, Capital Federal'
    const PARQUE = 'Mitre 500, 1722, PARQUE SAN MARTIN'
    // Exacta en otra calle (Eva Perón por Juan D. Perón), Zárate "fuera del AMBA", Parque San Martín
    // en el partido de San Martín y una que ya no se encuentra.
    const otraCalle = await nuevoDestino({ direccion: PERON, lat: -34.6385, lng: -58.4533, geoFuente: 'georef', geoPrecision: 'exacta', geoNormalizada: 'AV EVA PERON 2282' })
    const zarate = await nuevoDestino({ direccion: ZARATE, ...zarateBien, geoFuente: 'georef', geoPrecision: 'exacta', geoRevisar: true, geoMotivo: 'Queda fuera del AMBA: ¿es una entrega por expreso?' })
    const parque = await nuevoDestino({ direccion: PARQUE, lat: -34.571, lng: -58.531, geoFuente: 'georef', geoPrecision: 'exacta', geoNormalizada: 'CALLE 54 MITRE 500' })
    const perdida = await nuevoDestino({ direccion: 'Calle Que Ya No Está 123', lat: -34.61, lng: -58.45, geoFuente: 'nominatim', geoPrecision: 'exacta' })
    const manual = await nuevoDestino({ direccion: PERON, lat: -34.6073, lng: -58.399, geoFuente: 'manual', geoPrecision: 'manual' })
    const deOdoo = await nuevoDestino({ direccion: PARQUE, lat: -34.6, lng: -58.7, geoFuente: 'odoo', geoPrecision: 'exacta' })
    nuevas.respuestas.set(PERON, { lat: -34.6385, lng: -58.4533, fuente: 'georef', precision: 'exacta', dudosa: true, motivo: 'Hay más de una calle que puede ser "PERON" (AV EVA PERON, TTE GRAL JUAN D PERON): confirmá cuál es.', normalizada: 'AV EVA PERON 2282' })
    nuevas.respuestas.set(ZARATE, zarateBien)
    nuevas.respuestas.set(PARQUE, { lat: -34.6812, lng: -58.7301, fuente: 'georef', precision: 'exacta', dudosa: false, normalizada: 'B MITRE 500, Merlo' })

    expect(await repasarConReglasNuevas(ctxNuevas())).toBe(4)
    expect(await destino(otraCalle.id)).toMatchObject({ lat: -34.6385, geoRevisar: true, geoMotivo: expect.stringMatching(/más de una calle/) })
    expect(await destino(zarate.id)).toMatchObject({ geoRevisar: false, geoMotivo: null })
    expect(await destino(parque.id)).toMatchObject({ lat: -34.6812, lng: -58.7301, geoNormalizada: 'B MITRE 500, Merlo', geoRevisar: false })
    // Si ya no la encuentra, el punto de antes queda, pero para revisar.
    expect(await destino(perdida.id)).toMatchObject({ lat: -34.61, lng: -58.45, geoRevisar: true, geoMotivo: MOTIVO_SIN_ENCONTRAR_REGLAS })
    expect(await destino(manual.id)).toMatchObject({ lat: -34.6073, lng: -58.399, geoFuente: 'manual', geoRevisar: false })
    expect(await destino(deOdoo.id)).toMatchObject({ lat: -34.6, lng: -58.7, geoFuente: 'odoo' })
    expect(nuevas.pedidos).toHaveLength(4)
    expect(eventos.filter((e) => e.tipo === 'destino-editado')).toHaveLength(4)

    // Ya está al día con esta versión: no vuelve a preguntar.
    nuevas.pedidos = []
    expect(await repasarConReglasNuevas(ctxNuevas())).toBe(0)
    expect(nuevas.pedidos).toHaveLength(0)
  })

  it('si el analista lo marca a mano mientras se repasa, queda el suyo', async () => {
    const d = await nuevoDestino({ lat: -34.66, lng: -58.43, geoFuente: 'georef', geoPrecision: 'exacta' })
    geo.pausar()
    const pasada = repasarConReglasNuevas(ctx)
    await geo.pedido()
    await marcarAMano(d.id)
    geo.seguir()
    expect(await pasada).toBe(0)
    expect(await destino(d.id)).toMatchObject({ ...PIN, geoFuente: 'manual', geoRevisar: false, geoMotivo: null })
    expect(eventos.some((e) => e.tipo === 'destino-editado')).toBe(false)
  })

  it('si un proveedor no responde, no deja nada a medias ni marca la versión, y al arrancar lo reintenta', async () => {
    const d = await nuevoDestino({ direccion: ZARATE, ...zarateBien, geoFuente: 'georef', geoPrecision: 'exacta', geoRevisar: true, geoMotivo: 'Queda fuera del AMBA: ¿es una entrega por expreso?' })
    nuevas.caido = true
    await expect(repasarConReglasNuevas(ctxNuevas())).rejects.toThrow(/503/)
    expect(await destino(d.id)).toMatchObject({ geoRevisar: true })
    expect(await database.db.select().from(config).where(eq(config.clave, CLAVE_REGLAS_GEO))).toHaveLength(0)

    // Al arrancar: falla, y a los 20 ms (15 min de verdad) lo vuelve a intentar.
    nuevas.respuestas.set(ZARATE, zarateBien)
    const parar = repasarAlArrancar(ctxNuevas(), 20)
    try {
      while (nuevas.pedidos.length < 2) await new Promise((ok) => setTimeout(ok, 5))
      nuevas.caido = false
      for (let i = 0; i < 200 && (await destino(d.id)).geoRevisar; i++) await new Promise((ok) => setTimeout(ok, 10))
      expect(await destino(d.id)).toMatchObject({ geoRevisar: false, geoMotivo: null })
    } finally {
      parar()
    }
  })

  it('pasa a su código los requisitos guardados con la regla vieja ("entra_a_once" y "entra_once" → "once", como Flota)', async () => {
    const d = await nuevoDestino({ requiere: ['entra_a_once', 'hidrogrua', 'entra_once'] })
    const bien = await nuevoDestino({ requiere: ['entra_caba'] })
    expect(await normalizarRequisitosGuardados(ctx)).toBe(1)
    expect((await destino(d.id)).requiere).toEqual(['once', 'hidrogrua'])
    expect((await destino(bien.id)).requiere).toEqual(['entra_caba'])
    expect(eventos.filter((e) => e.tipo === 'destino-editado')).toHaveLength(1)
    expect(await normalizarRequisitosGuardados(ctx)).toBe(0)
  })
})
