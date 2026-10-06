/**
 * Lo que lanza la lectura de Odoo sin esperarlo (ubicar los destinos nuevos, importar la historia de
 * costos) queda anotado: al apagarse, el servidor lo espera antes de cerrar la base, y ubicar corta
 * entre un destino y el siguiente en vez de seguir geocodificando de a uno contra una base cerrada.
 */
import { and, count, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Bus } from './bus'
import { loadConfig } from './config'
import type { Contexto } from './contexto'
import { lecturaChica, baseDePrueba } from './costos/prueba-base'
import type { Database } from './db/client'
import { destinos, jornadas } from './db/schema'
import { MotorDistancia } from './geo/motores'
import type { Geocodificador } from './geo/tipos'
import { silentLogger, type Logger } from './log'
import { OdooApagado } from './odoo/snapshot'
import type { LecturaOdoo } from './odoo/tipos'
import { sincronizarYUbicar } from './rutas/sistema'
import { enSegundoPlano, seEstaCerrando, Trabajos } from './trabajos'

const dormir = (ms: number) => new Promise((ok) => setTimeout(ok, ms))

/** La lectura chica de los tests de costos más 6 remitos pendientes con destinos sin ubicar. */
function lectura(): LecturaOdoo {
  const l = lecturaChica()
  const [remito] = l.remitos
  const cliente = l.contactos.find((c) => c.id === remito.partner_id)!
  for (let i = 0; i < 6; i++) {
    const id = 600 + i
    l.contactos.push({ ...cliente, id, name: `Cliente ${id}`, display_name: `Cliente ${id}`, street: `CALLE ${i + 2} 100` })
    l.remitos.push({
      ...remito,
      id: 8000 + i,
      name: `REM/${8000 + i}`,
      partner_id: id,
      estado_despacho: 'pending',
      delivery_state: null,
      direccion_entrega: `CALLE ${i + 2} 100, CABA`,
      tms_roadmap_line_id: null,
      tms_roadmap_id: null,
      tms_citation_id: null,
    })
  }
  return l
}

class OdooDePrueba extends OdooApagado {
  override async leer() {
    return lectura()
  }
}

let database: Database
beforeAll(async () => {
  database = await baseDePrueba()
})
afterAll(async () => {
  await database?.close()
})

describe('trabajos en segundo plano', () => {
  it('lo que lanza la lectura de Odoo queda anotado; al apagarse, ubicar corta y la historia termina', async () => {
    let geocodificadas = 0
    // Como Nominatim: de a uno y despacio.
    const geocodificador: Geocodificador = {
      async geocodificar() {
        geocodificadas++
        await dormir(150)
        return { lat: -34.6, lng: -58.4, fuente: 'georef', precision: 'exacta', dudosa: false }
      },
    }
    const ctx: Contexto = {
      database,
      config: loadConfig({ DATA_DIR: 'data/test-trabajos', ODOO_MODO: 'apagado' }),
      log: silentLogger,
      bus: new Bus(),
      odoo: new OdooDePrueba(),
      geocodificador,
      motor: new MotorDistancia(),
      trabajos: new Trabajos(silentLogger),
    }
    const trabajos = ctx.trabajos!

    await sincronizarYUbicar(ctx, 'prueba')
    // La lectura ya terminó, pero ubicar e importar la historia siguen: están anotados.
    expect(trabajos.cuantos.trabajos).toBeGreaterThanOrEqual(1)
    const sinUbicar = () => database.db.select({ n: count() }).from(destinos).where(and(isNull(destinos.lat), eq(destinos.esExpreso, false)))
    expect((await sinUbicar())[0].n).toBeGreaterThanOrEqual(6)

    await dormir(200)
    trabajos.cerrar()
    expect(await trabajos.esperarTrabajos(Date.now() + 5_000)).toBe(0)
    // Ubicar cortó entre un destino y el siguiente (no geocodificó los 6) …
    expect(geocodificadas).toBeLessThan(6)
    expect((await sinUbicar())[0].n).toBeGreaterThan(0)
    // … y la historia de costos terminó antes de que se diera por cerrado.
    const [{ n }] = await database.db.select({ n: count() }).from(jornadas).where(eq(jornadas.origen, 'odoo'))
    expect(n).toBeGreaterThan(0)
  })

  it('un trabajo que falla va al log y no deja una promesa rechazada sin manejar', async () => {
    const errores: string[] = []
    const log: Logger = { ...silentLogger, error: (que: string) => void errores.push(que) }
    const ctx = { log, trabajos: new Trabajos(log) }
    enSegundoPlano(ctx, 'Dibujando las vueltas', Promise.reject(new Error('OSRM no contesta')))
    expect(await ctx.trabajos.esperarTrabajos(Date.now() + 1_000)).toBe(0)
    expect(errores).toEqual(['Dibujando las vueltas'])
    // Sin registro (contextos de prueba armados a mano): igual que el `void p.catch(log)` de antes.
    enSegundoPlano({ log }, 'Sin registro', Promise.reject(new Error('x')))
    await dormir(0)
    expect(errores).toEqual(['Dibujando las vueltas', 'Sin registro'])
    expect(seEstaCerrando({})).toBe(false)
  })

  it('un pedido cuenta hasta que termina su handler, aunque falle', async () => {
    const t = new Trabajos(silentLogger)
    const lento = t.atender(() => dormir(300))
    const roto = t.atender(() => Promise.reject(new Error('500')))
    await expect(roto).rejects.toThrow('500')
    expect(t.cuantos.pedidos).toBe(1)
    expect(await t.esperarPedidos(Date.now() + 50)).toBe(1)
    expect(await t.esperarPedidos(Date.now() + 2_000)).toBe(0)
    await lento
  })
})
