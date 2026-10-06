/**
 * Lo que marca el chofer, a Odoo: queda anotado con la marca, sale en orden y se reintenta si Odoo está caído
 * (server/chofer/odoo.ts con el server/odoo/escribir.ts de verdad y un Odoo de prueba).
 */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { escriturasOdoo, eventos, jornadas, pedidos } from '../db/schema'
import { ErrorOdooDefinitivo } from '../odoo/escrituraRpc'
import type { CierreParaOdoo, LecturaOdoo, OdooTms, ResultadoEscritura } from '../odoo/tipos'
import { escribirPendientesEnOdoo } from './odoo'
import { a, crearEntorno, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'

class OdooDePrueba implements OdooTms {
  readonly modo = 'jsonrpc' as const
  readonly escribe = true
  caido = false
  /** Remitos que Odoo no tiene (los borraron): error definitivo. */
  inexistentes = new Set<number>()
  /** Remitos con los que Odoo falla un rato (timeout): error de los que se reintentan. */
  conTimeout = new Set<number>()
  /** Citaciones canceladas en Odoo. */
  canceladas = new Set<number>()
  /** Todo lo que llegó, en orden. */
  llamadas: string[] = []
  async leer(): Promise<LecturaOdoo> {
    throw new Error('no lee')
  }
  async escribirJornada(): Promise<ResultadoEscritura> {
    throw new Error('no escribe planes')
  }
  async marcarEntrega(remitoOdooId: number, estado: string) {
    if (this.caido || this.conTimeout.has(remitoOdooId)) throw new Error('502 Bad Gateway')
    if (this.inexistentes.has(remitoOdooId)) throw new ErrorOdooDefinitivo(`El remito ${remitoOdooId} no existe en Odoo.`)
    this.llamadas.push(`${remitoOdooId}:${estado}`)
  }
  async cerrarCitacion(c: CierreParaOdoo) {
    if (this.caido) throw new Error('502 Bad Gateway')
    if (this.canceladas.has(c.citacionId)) throw new ErrorOdooDefinitivo(`La citación ${c.citacionId} está cancelada en Odoo: no se cierra.`)
    this.llamadas.push(`cierre:${c.citacionId}`)
  }
}

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>
let odoo: OdooDePrueba

beforeEach(async () => {
  e = await crearEntorno()
  s = await sembrarJornada(e.db)
  odoo = new OdooDePrueba()
  e.ctx.odoo = odoo
  e.ctx.config = { ...e.ctx.config, odoo: { ...e.ctx.config.odoo, escritura: true } }
  for (const p of s.pedidos) await e.db.update(pedidos).set({ odooId: 9000 + Number(p.nombre.slice(2)) }).where(eq(pedidos.id, p.id))
  await e.db.update(jornadas).set({ odooCitacionId: 777 }).where(eq(jornadas.id, s.jornada.id))
})
afterEach(async () => {
  await e.cerrar()
})

/** Lo que estaba esperando su próximo intento, ya. */
const yaMismo = () => e.db.update(escriturasOdoo).set({ proximo: new Date(Date.now() - 1000) })
const pendientes = () => e.db.select().from(escriturasOdoo).where(eq(escriturasOdoo.jornadaId, s.jornada.id)).orderBy(escriturasOdoo.id)

describe('escrituras en Odoo de lo que marca el chofer', () => {
  it('si Odoo está caído al entregar, queda anotado en la bitácora y sale cuando vuelve', async () => {
    odoo.caido = true
    const yo = await ingresar(e)
    expect((await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520) })).status).toBe(200)
    await escribirPendientesEnOdoo(e.ctx)
    const [fila] = await pendientes()
    expect(fila).toMatchObject({ tipo: 'parada', paradaId: s.paradas[0].id, intentos: 1, hecho: null })
    expect(fila.error).toMatch(/502/)
    expect(fila.proximo.getTime()).toBeGreaterThan(Date.now())
    const fallas = await e.db.select().from(eventos).where(eq(eventos.tipo, 'odoo.escritura_fallida'))
    expect(fallas).toHaveLength(1)

    // Antes de su hora no se reintenta; cuando vuelve Odoo y es la hora, sale.
    odoo.caido = false
    await escribirPendientesEnOdoo(e.ctx)
    expect(odoo.llamadas).toEqual([])
    await yaMismo()
    expect(await escribirPendientesEnOdoo(e.ctx)).toBe(1)
    expect(odoo.llamadas).toEqual(['9001:delivered', '9002:delivered'])
    expect((await pendientes())[0].hecho).not.toBeNull()
  })

  it('en orden: dos marcas seguidas de la misma parada mandan la última, y el cierre va después de sus entregas', async () => {
    odoo.caido = true
    const yo = await ingresar(e)
    const p = s.paradas[0]
    // "No pude" por error y enseguida "Entregué"; después termina (B y C quedan sin visitar).
    await yo.post(`/api/chofer/paradas/${p.id}/no-entregada`, { id: nuevoId(), ts: a(520), motivo: 'cerrado' })
    await yo.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(522) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    await escribirPendientesEnOdoo(e.ctx)
    // Falló A: su segunda marca espera a la primera, y el cierre espera a sus entregas. Con 3 fallas seguidas (Odoo
    // caído) la pasada se corta: el cierre ni se intenta.
    expect(odoo.llamadas).toEqual([])
    expect((await pendientes()).map((x) => [x.tipo, x.intentos])).toEqual([
      ['parada', 1],
      ['parada', 0],
      ['parada', 1],
      ['parada', 1],
      ['cierre', 0],
    ])

    odoo.caido = false
    await yaMismo()
    await escribirPendientesEnOdoo(e.ctx)
    // A sale una sola vez, con lo último (entregada); B y C devueltas; y al final el cierre.
    expect(odoo.llamadas).toEqual(['9001:delivered', '9002:delivered', '9003:returned', '9004:returned', 'cierre:777'])
    expect((await pendientes()).every((x) => x.hecho != null)).toBe(true)
  })

  it('un remito que Odoo no tiene se da por fallido enseguida y no frena lo demás del camión', async () => {
    odoo.inexistentes.add(9002)
    const yo = await ingresar(e)
    for (const p of s.paradas) await yo.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(500 + p.orden * 60) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(760) })
    // Una sola pasada: A sale con lo que se puede (9001), B, C y el cierre salen igual.
    await escribirPendientesEnOdoo(e.ctx)
    expect(odoo.llamadas).toEqual(['9001:delivered', '9003:delivered', '9004:delivered', 'cierre:777'])
    const filas = await pendientes()
    expect(filas.every((x) => x.hecho != null && x.intentos === 1)).toBe(true)
    expect(filas[0].error).toMatch(/9002 no existe/)
    const [rechazo] = await e.db.select().from(eventos).where(eq(eventos.tipo, 'odoo.escritura_rechazada'))
    expect(rechazo).toMatchObject({ entidad: 'parada', entidadId: String(s.paradas[0].id) })
    // No queda nada para reintentar.
    await yaMismo()
    expect(await escribirPendientesEnOdoo(e.ctx)).toBe(0)
  })

  it('si una parada falla un rato, las otras del mismo camión salen igual; el cierre espera a esa parada', async () => {
    odoo.conTimeout.add(9001)
    const yo = await ingresar(e)
    for (const p of s.paradas) await yo.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(500 + p.orden * 60) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(760) })
    await escribirPendientesEnOdoo(e.ctx)
    // De A salió 9002 (9001 falló); B y C salieron.
    expect(odoo.llamadas).toEqual(['9002:delivered', '9003:delivered', '9004:delivered'])
    expect((await pendientes()).map((x) => [x.tipo, x.intentos, x.hecho != null])).toEqual([
      ['parada', 1, false],
      ['parada', 1, true],
      ['parada', 1, true],
      ['cierre', 0, false],
    ])
    odoo.conTimeout.clear()
    await yaMismo()
    await escribirPendientesEnOdoo(e.ctx)
    // Al reintentar A se vuelve a pasar por 9002 (el Odoo de verdad lo lee y no lo vuelve a escribir) y después cierra.
    expect(odoo.llamadas.slice(3)).toEqual(['9001:delivered', '9002:delivered', 'cierre:777'])
  })

  it('una citación cancelada en Odoo no se reintenta', async () => {
    odoo.canceladas.add(777)
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    await escribirPendientesEnOdoo(e.ctx)
    const cierre = (await pendientes()).find((x) => x.tipo === 'cierre')!
    expect(cierre).toMatchObject({ intentos: 1 })
    expect(cierre.hecho).not.toBeNull()
    expect(cierre.error).toMatch(/cancelada/)
  })

  it('si la citación todavía no existe en Odoo, el cierre se reintenta hasta que aparezca', async () => {
    await e.db.update(jornadas).set({ odooCitacionId: null }).where(eq(jornadas.id, s.jornada.id))
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    await escribirPendientesEnOdoo(e.ctx)
    const cierre = (await pendientes()).find((x) => x.tipo === 'cierre')!
    expect(cierre).toMatchObject({ hecho: null, intentos: 1 })
    await e.db.update(jornadas).set({ odooCitacionId: 778 }).where(eq(jornadas.id, s.jornada.id))
    await yaMismo()
    await escribirPendientesEnOdoo(e.ctx)
    expect(odoo.llamadas.at(-1)).toBe('cierre:778')
  })

  it('con la escritura apagada no se anota nada', async () => {
    e.ctx.config = { ...e.ctx.config, odoo: { ...e.ctx.config.odoo, escritura: false } }
    const yo = await ingresar(e)
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520) })
    expect(await pendientes()).toEqual([])
  })
})
