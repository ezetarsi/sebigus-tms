/** El reloj del teléfono corrido: atrasado (se mide con los latidos y se corrige) o adelantado (el lote se corre entero). */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dispositivos, jornadas, planes, posiciones } from '../db/schema'
import { fechaBA } from '../../shared/tiempo'
import { crearEntorno, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'
import { corregirHorasDelLote, horaDispositivo } from './servicio'

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>

beforeEach(async () => {
  e = await crearEntorno()
  s = await sembrarJornada(e.db)
})
afterEach(async () => {
  await e.cerrar()
})

const jornada = async () => (await e.db.select().from(jornadas).where(eq(jornadas.id, s.jornada.id)))[0]

describe('el reloj del teléfono corrido', () => {
  /** Mueve el plan sembrado a hoy (con citación a las 0:00) para mandar horas de verdad. */
  async function planDeHoy() {
    await e.db.update(planes).set({ fecha: fechaBA(new Date()) }).where(eq(planes.id, s.plan.id))
    await e.db.update(jornadas).set({ inicioMin: 0 }).where(eq(jornadas.id, s.jornada.id))
    e.ctx.ahora = () => new Date()
  }

  it('atrasado: sus latidos dicen cuánto, y sus marcas se corrigen (un "Terminé" atrasado no achica la extra)', async () => {
    await planDeHoy()
    const yo = await ingresar(e)
    const atraso = 25 * 60_000
    expect((await yo.post('/api/chofer/latido', { ts: Date.now() - atraso })).status).toBe(200)
    const [d] = await e.db.select().from(dispositivos).where(eq(dispositivos.jornadaId, s.jornada.id))
    expect(Math.abs(d.desfaseMs! - atraso)).toBeLessThan(5_000)
    const antes = Date.now()
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - atraso })
    const inicio = (await jornada()).inicioReal!.getTime()
    expect(inicio).toBeGreaterThanOrEqual(antes - 5_000)
    expect(inicio).toBeLessThanOrEqual(Date.now() + 1_000)
  })

  it('horaDispositivo: corrige con el desfase medido, ignora el ruido y los desfases absurdos', () => {
    const ahora = Date.UTC(2026, 9, 1, 15)
    expect(horaDispositivo(ahora - 25 * 60_000, ahora, 25 * 60_000).getTime()).toBe(ahora)
    expect(horaDispositivo(ahora - 30_000, ahora, 30_000).getTime()).toBe(ahora - 30_000)
    expect(horaDispositivo(ahora - 60_000, ahora, 5 * 86_400_000).getTime()).toBe(ahora - 60_000)
    // Del futuro sin desfase medido: la hora del servidor.
    expect(horaDispositivo(ahora + 20 * 60_000, ahora).getTime()).toBe(ahora)
  })

  it('un punto suelto con la hora rota (un año adelante) no corre el lote: se descarta sólo ese', async () => {
    const yo = await ingresar(e)
    const ahora = Date.now()
    const buenos = Array.from({ length: 10 }, (_, i) => ({ ts: ahora - (10 - i) * 10_000, lat: -34.6 + i * 0.001, lng: -58.4 }))
    const roto = { ts: ahora + 365 * 86_400_000, lat: -34.59, lng: -58.4 }
    const r = await yo.post<{ nuevas: number; atipicas: number }>('/api/chofer/posiciones', { posiciones: [...buenos.slice(0, 5), roto, ...buenos.slice(5)] })
    expect(r.json).toMatchObject({ nuevas: 10, atipicas: 1 })
    const pos = await e.db.select().from(posiciones).where(eq(posiciones.jornadaId, s.jornada.id)).orderBy(posiciones.ts)
    expect(pos.map((p) => p.ts.getTime())).toEqual(buenos.map((p) => p.ts))
  })

  it('corregirHorasDelLote: un reloj adelantado corre todo; uno o dos puntos rotos no', () => {
    const ahora = Date.UTC(2026, 9, 1, 15)
    const lote = (adelanto: number) => Array.from({ length: 8 }, (_, i) => ({ ts: ahora + adelanto - (7 - i) * 5_000 }))
    // Reloj 20 min adelantado: todo se corre 20 min.
    expect(corregirHorasDelLote(lote(20 * 60_000), ahora).posiciones.map((p) => p.ts)).toEqual(lote(0).map((p) => p.ts))
    // Dos puntos rotos (10 min y un día adelante) en un lote bueno: se descartan esos dos y el resto queda igual.
    const conRotos = [...lote(0), { ts: ahora + 10 * 60_000 }, { ts: ahora + 86_400_000 }]
    const r = corregirHorasDelLote(conRotos, ahora)
    expect(r.atipicas).toBe(2)
    expect(r.posiciones.map((p) => p.ts)).toEqual(lote(0).map((p) => p.ts))
  })

  it('adelantado: un lote del futuro se corre entero (no queda una sola posición)', async () => {
    const yo = await ingresar(e)
    const adelanto = 30 * 60_000
    const ahora = Date.now()
    // 20 min sin señal, un punto cada 4 s, con el reloj 30 min adelantado.
    const lote = Array.from({ length: 300 }, (_, i) => ({ ts: ahora + adelanto - (299 - i) * 4_000, lat: -34.6 + i * 0.0001, lng: -58.4 }))
    const r = await yo.post<{ nuevas: number }>('/api/chofer/posiciones', { posiciones: lote })
    expect(r.json.nuevas).toBe(300)
    const pos = await e.db.select().from(posiciones).where(eq(posiciones.jornadaId, s.jornada.id)).orderBy(posiciones.ts)
    // Conservan el espaciado del GPS y el más nuevo queda en la hora del servidor.
    expect(pos.at(-1)!.ts.getTime() - pos[0].ts.getTime()).toBe(299 * 4_000)
    expect(pos.at(-1)!.ts.getTime()).toBeLessThanOrEqual(Date.now())
  })
})
