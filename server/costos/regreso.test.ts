/**
 * El regreso al depósito de las jornadas de Odoo: que se recalcule cuando cambia lo que lo define
 * (un pin, el tráfico, el motor de verdad) y que no se recalcule si no cambió nada.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { Contexto } from '../contexto'
import type { Database } from '../db/client'
import { depositos, destinos, jornadas } from '../db/schema'
import { normalizarClave } from '../geo/geocodificador'
import { MotorDistancia, MotorOsrm } from '../geo/motores'
import type { Geocodificador } from '../geo/tipos'
import { silentLogger } from '../log'
import { aplicarLectura } from '../odoo/sincronizar'
import { OdooApagado } from '../odoo/snapshot'
import { guardarParametros, PARAMETROS_POR_DEFECTO } from '../parametros'
import { factorTrafico } from '../../shared/optimizador/evaluar'
import type { RegresoEstimado } from '../../shared/costos'
import { importarHistoriaOdoo } from './importar'
import { dudaDeLugar, estimarRegresos, fueraDelRecorrido } from './regreso'
import { baseDePrueba, lecturaChica } from './prueba-base'

/** Todo cae en el Obelisco + 0,01° al sur por número de calle. */
const geocodificador: Geocodificador = {
  async geocodificar(d) {
    const n = Number(/CALLE (\d+)/.exec(d.texto)?.[1] ?? NaN)
    return Number.isFinite(n) ? { lat: -34.6037 - n * 0.01, lng: -58.3816, fuente: 'georef', precision: 'exacta', dudosa: false } : null
  },
}

let base: Database
let ctx: Contexto

const regresoDe = async (citacion: number) => (await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, citacion)))[0].odoo!.regreso as RegresoEstimado & { medioMin?: number; motor?: string }

beforeAll(async () => {
  base = await baseDePrueba()
  ctx = {
    database: base,
    config: loadConfig({ DATA_DIR: 'data/pruebas', ODOO_MODO: 'apagado' }),
    log: silentLogger,
    bus: new Bus(),
    odoo: new OdooApagado(),
    geocodificador,
    motor: new MotorDistancia(),
  }
  await base.db.insert(depositos).values({ nombre: 'PLS', direccion: '', lat: -34.6037, lng: -58.3816, principal: true })
  const l = lecturaChica()
  await aplicarLectura(base.db, l)
  await importarHistoriaOdoo(base.db, l, PARAMETROS_POR_DEFECTO)
  // Los destinos ya ubicados (como quedan en Producción después de geocodificar): el pin manda.
  for (let n = 1; n <= 7; n++) {
    const clave = `dir:${normalizarClave(`CALLE ${n} 100, CABA`)}`
    await base.db
      .insert(destinos)
      .values({ clave, nombre: `Calle ${n}`, direccion: `CALLE ${n} 100, CABA`, lat: -34.6037 - n * 0.01, lng: -58.3816 })
      .onConflictDoUpdate({ target: destinos.clave, set: { lat: -34.6037 - n * 0.01, lng: -58.3816 } })
  }
})

afterAll(async () => {
  await base?.close()
})

describe('estimarRegresos', () => {
  it('calcula una vez y, si no cambió nada, no recalcula', async () => {
    expect(await estimarRegresos(ctx)).toBe(3)
    expect(await estimarRegresos(ctx)).toBe(0)
  })

  it('si cambian las franjas de tráfico, se recalcula con el tráfico nuevo', async () => {
    const antes = (await regresoDe(101)).medioMin!
    const factorAntes = factorTrafico(PARAMETROS_POR_DEFECTO.trafico, 16 * 60)
    await guardarParametros(base.db, { trafico: [{ desde: 0, hasta: 1440, factor: 2.5 }] }, null)
    expect(await estimarRegresos(ctx)).toBe(3)
    expect((await regresoDe(101)).medioMin).toBeCloseTo((antes / factorAntes) * 2.5, -0.5)
    await guardarParametros(base.db, { trafico: PARAMETROS_POR_DEFECTO.trafico }, null)
    await estimarRegresos(ctx)
  })

  it('si el analista corrige el pin de una parada, se recalcula', async () => {
    const antes = (await regresoDe(101)).medioMin!
    // La última vuelta de CT/101 es "CALLE 3": el pin estaba 5,5 km más cerca de lo que es.
    await base.db.update(destinos).set({ lat: -34.6037 - 0.08 }).where(eq(destinos.clave, `dir:${normalizarClave('CALLE 3 100, CABA')}`))
    expect(await estimarRegresos(ctx)).toBeGreaterThanOrEqual(1)
    expect((await regresoDe(101)).medioMin).toBeGreaterThan(antes)
  })
})

describe('si OSRM no responde', () => {
  it('lo estimado en línea recta queda como tal y se recalcula cuando OSRM vuelve', async () => {
    let caido = true
    const fetchOsrm = (async (url: string) => {
      if (caido) throw new Error('connect ECONNREFUSED 127.0.0.1:5000')
      const q = new URL(url).searchParams
      const s = (q.get('sources') ?? '').split(';').length
      const d = (q.get('destinations') ?? '').split(';').length
      const tabla = (v: number) => Array.from({ length: s }, () => new Array<number>(d).fill(v))
      return new Response(JSON.stringify({ code: 'Ok', durations: tabla(3600), distances: tabla(30_000) }))
    }) as typeof fetch
    // Sin pausa después de la caída: "cuando OSRM vuelve" es la pasada siguiente (con la pausa de 30 s
    // sería la primera pasada después de la pausa; eso lo prueban server/planes/matriz.test.ts y geometria.test.ts).
    ctx.motor = new MotorOsrm('http://osrm.prueba', silentLogger, { fetch: fetchOsrm, pausaTrasFalloMs: 0 })
    try {
      await estimarRegresos(ctx)
      const r1 = await regresoDe(101)
      expect(r1.motor).toBe('distancia')
      expect(r1.firma?.startsWith('distancia;')).toBe(true)
      caido = false
      expect(await estimarRegresos(ctx)).toBe(3)
      const r2 = await regresoDe(101)
      expect(r2.motor).toBe('osrm')
      // Una hora de manejo libre × el tráfico de las 16 h (volvió 16:30).
      expect(r2.medioMin).toBe(Math.round(60 * factorTrafico(PARAMETROS_POR_DEFECTO.trafico, 16 * 60)))
      expect(await estimarRegresos(ctx)).toBe(0)
    } finally {
      ctx.motor = new MotorDistancia()
    }
  })
})

describe('paradas que parecen mal ubicadas (calles homónimas)', () => {
  // CT/00028: repartió en Balvanera saliendo de Dock Sud. "PERON 2278, CABA" cayó en la Av. Eva Perón (Flores); LUJAN
  // 2968 (Barracas) queda lejos del centro pero en el camino.
  const deposito = { lat: -34.6383, lng: -58.3547 }
  const vuelta: [string, number, number][] = [
    ['CONSTITUCION 2574', -34.6263, -58.4012],
    ['CONSTITUCION 2510', -34.6262, -58.4003],
    ['URIBURU 663', -34.6015, -58.3985],
    ['SARMIENTO 2339', -34.6061, -58.3999],
    ['SARMIENTO 2468', -34.6062, -58.4016],
    ['PERON 2278', -34.6385, -58.4533],
    ['PASTEUR 142', -34.608, -58.3992],
    ['HIPOLITO YRIGOYEN 2575', -34.6111, -58.4029],
    ['CONSTITUCION 2538', -34.6263, -58.4007],
    ['LUJAN 2968', -34.6569, -58.388],
    ['LAVALLE 2540', -34.6034, -58.4028],
  ]
  // Georef dudó entre la Av. Eva Perón y Tte. Gral. Juan D. Perón (encontró la altura en las dos).
  const conDuda = (...nombres: string[]) => vuelta.map(([n, lat, lng]) => ({ lat, lng, ...(nombres.includes(n) ? { duda: true } : {}) }))
  const marcadas = (r: boolean[]) => vuelta.filter((_, i) => r[i]).map((x) => x[0])

  it('una que el mapa dudó dónde es y cayó muy lejos del recorrido de la vuelta se marca; una en el camino, no', () => {
    expect(marcadas(fueraDelRecorrido(deposito, conDuda('PERON 2278')))).toEqual(['PERON 2278'])
    expect(marcadas(fueraDelRecorrido(deposito, conDuda('PERON 2278', 'LUJAN 2968')))).toEqual(['PERON 2278'])
  })

  it('lejos pero sin duda de dónde es, no: el camión fue hasta ahí', () => {
    expect(fueraDelRecorrido(deposito, conDuda()).some(Boolean)).toBe(false)
    // CT/00019: Pompeya y después Quilmes Oeste y Florencio Varela ("Georef no tiene la altura 2430": sólo la calle, pero
    // la calle y la localidad son ésas).
    const ct19 = [
      { lat: -34.668, lng: -58.434 },
      { lat: -34.668, lng: -58.436 },
      { lat: -34.663, lng: -58.436 },
      { lat: -34.758, lng: -58.28 },
      { lat: -34.801, lng: -58.275, ...(dudaDeLugar(true, 'calle') ? { duda: true } : {}) },
    ]
    expect(fueraDelRecorrido(deposito, ct19).some(Boolean)).toBe(false)
  })

  it('un pin marcado a mano no se discute, y sin otras paradas contra las que comparar no se marca nada', () => {
    expect(fueraDelRecorrido(deposito, conDuda('PERON 2278').map((p) => (p.duda ? { ...p, manual: true } : p))).some(Boolean)).toBe(false)
    const peron = { lat: -34.6385, lng: -58.4533, duda: true }
    expect(fueraDelRecorrido(deposito, [peron])).toEqual([false])
    expect(fueraDelRecorrido(deposito, [peron, { ...peron, lat: -34.6386 }])).toEqual([false, false])
    // Con una sola parada segura en Balvanera ya se ve que Flores queda fuera del camino.
    expect(fueraDelRecorrido(deposito, [{ lat: -34.6061, lng: -58.3999 }, peron])).toEqual([false, true])
  })

  it('la duda que cuenta es la del lugar, no la de la altura', () => {
    expect(dudaDeLugar(true, 'exacta')).toBe(true)
    expect(dudaDeLugar(true, 'calle')).toBe(false)
    expect(dudaDeLugar(true, 'localidad')).toBe(false)
    expect(dudaDeLugar(false, 'exacta')).toBe(false)
    expect(dudaDeLugar(null, null)).toBe(false)
  })
})
