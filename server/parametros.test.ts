/**
 * Parámetros de negocio: se guarda sólo lo que cambió el analista, así lo que se recalibra en un
 * deploy les llega a todas las instalaciones, y dos guardados a la vez no se pisan.
 */
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, type Database } from './db/client'
import { config } from './db/schema'
import { guardarParametros, leerParametros, PARAMETROS_POR_DEFECTO } from './parametros'

let database: Database
const original = structuredClone(PARAMETROS_POR_DEFECTO)

beforeEach(async () => {
  database = await openDatabase({ pgliteDir: null })
})
afterEach(async () => {
  Object.assign(PARAMETROS_POR_DEFECTO, structuredClone(original))
  await database.close()
})
afterAll(() => Object.assign(PARAMETROS_POR_DEFECTO, original))

describe('parámetros', () => {
  it('tocar uno no congela los demás: un valor recalibrado en un deploy llega igual', async () => {
    await guardarParametros(database.db, { redondeoExtra: { tipo: 'hora_cercana', toleranciaMin: 15 } }, null)
    // Deploy con valores por defecto nuevos.
    PARAMETROS_POR_DEFECTO.cargaMinPorBulto = 0.4
    PARAMETROS_POR_DEFECTO.capacidadBultos = 180
    const p = await leerParametros(database.db)
    expect(p.cargaMinPorBulto).toBe(0.4)
    expect(p.capacidadBultos).toBe(180)
    expect(p.redondeoExtra).toEqual({ tipo: 'hora_cercana', toleranciaMin: 15 })
  })

  it('lo que guardó una versión anterior (el objeto entero, con los valores de fábrica viejos) no tapa los nuevos', async () => {
    const viejo = { ...original, cargaMinPorBulto: 0, capacidadBultos: 400, redondeoExtra: { tipo: 'hora_cercana', toleranciaMin: 15 } }
    await database.db.insert(config).values({ clave: 'parametros', valor: viejo })
    const p = await leerParametros(database.db)
    expect(p.cargaMinPorBulto).toBe(original.cargaMinPorBulto)
    expect(p.capacidadBultos).toBe(original.capacidadBultos)
    expect(p.redondeoExtra).toEqual({ tipo: 'hora_cercana', toleranciaMin: 15 })
    // Al guardar algo, queda en el formato nuevo con sólo lo propio.
    await guardarParametros(database.db, { vueltasMax: 3 }, null)
    const [fila] = await database.db.select().from(config).where(eq(config.clave, 'parametros'))
    expect(fila.valor).toEqual({ formato: 2, valores: { redondeoExtra: { tipo: 'hora_cercana', toleranciaMin: 15 }, vueltasMax: 3 } })
  })

  it('un valor propio se respeta aunque coincida con un valor de fábrica viejo', async () => {
    await guardarParametros(database.db, { capacidadBultos: 400 }, null)
    expect((await leerParametros(database.db)).capacidadBultos).toBe(400)
  })

  it('volver al valor de fábrica lo deja otra vez siguiendo al de este archivo', async () => {
    await guardarParametros(database.db, { cargaMin: 30 }, null)
    await guardarParametros(database.db, { cargaMin: original.cargaMin }, null)
    PARAMETROS_POR_DEFECTO.cargaMin = 50
    expect((await leerParametros(database.db)).cargaMin).toBe(50)
  })

  it('dos analistas que guardan a la vez no se pisan', async () => {
    await Promise.all([guardarParametros(database.db, { cargaMin: 30 }, null), guardarParametros(database.db, { vueltasMax: 3 }, null)])
    const p = await leerParametros(database.db)
    expect(p.cargaMin).toBe(30)
    expect(p.vueltasMax).toBe(3)
  })
})
