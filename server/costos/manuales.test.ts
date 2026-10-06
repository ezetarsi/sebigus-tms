/**
 * La migración 0004 recupera de la bitácora lo que el analista ya había cargado a mano en Costos. La
 * pantalla de antes mandaba todo lo que mostraba: lo que sólo se devolvía no tiene que quedar como suyo.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import type { Database } from '../db/client'
import { eventos, jornadas } from '../db/schema'
import { aplicarLectura } from '../odoo/sincronizar'
import { PARAMETROS_POR_DEFECTO } from '../parametros'
import { importarHistoriaOdoo } from './importar'
import { cambiosManuales } from './manuales'
import { baseDePrueba, jornadaTms, lecturaChica } from './prueba-base'

const MIGRACION = fileURLToPath(new URL('../db/migrations/0004_costos.sql', import.meta.url))

/** El UPDATE de la migración (lo que recupera de la bitácora), tal cual está en el archivo. */
function recuperarDeLaBitacora(): string {
  const partes = fs.readFileSync(MIGRACION, 'utf8').split('--> statement-breakpoint')
  const update = partes.find((p) => /^\s*UPDATE "jornadas"/m.test(p))
  if (!update) throw new Error('La migración 0004 no tiene el UPDATE que recupera lo cargado a mano.')
  return update
}

describe('migración 0004: lo cargado a mano que ya estaba en la bitácora', () => {
  let base: Database
  beforeAll(async () => {
    base = await baseDePrueba()
    const l = lecturaChica()
    l.citaciones = l.citaciones.map((c) => (c.id === 102 ? { ...c, observations: 'Entregó todo' } : c))
    await aplicarLectura(base.db, l)
    await importarHistoriaOdoo(base.db, l, PARAMETROS_POR_DEFECTO)
  })
  afterAll(async () => {
    await base.close()
  })

  it('no marca como del analista lo que la pantalla sólo devolvía (extra en $0, la observación de Odoo)', async () => {
    const id = async (citacion: number) => (await base.db.select({ id: jornadas.id }).from(jornadas).where(eq(jornadas.odooCitacionId, citacion)))[0].id
    const [j101, j102, j103] = [await id(101), await id(102), await id(103)]
    const tms = await jornadaTms(base.db, { fecha: '2026-09-03', vehiculoOdooId: 2 })
    const evento = (jornadaId: number, datos: Record<string, unknown>) => ({ jornadaId, tipo: 'jornada.costo_real', entidad: 'jornada', entidadId: String(jornadaId), datos })
    await base.db.insert(eventos).values([
      // Guardó sin tocar nada: la extra que daba $0 y la nota vacía.
      evento(j101, { costoRealExtra: 0, notas: null }),
      // Guardó sin tocar nada en una jornada de Odoo: volvió la observación de la citación.
      evento(j102, { costoRealExtra: 0, notas: 'Entregó todo', fin: null }),
      // Cargó el servicio, la hora y una nota suya; después vació el servicio (vuelve a Odoo).
      evento(j103, { costoRealServicio: 650_000, costoRealExtra: 0, fin: '16:10', notas: 'Factura 0003-123' }),
      evento(j103, { costoRealServicio: null, notas: 'Factura 0003-123' }),
      // Una del TMS (sin citación): la extra que de verdad se pagó y una nota.
      evento(tms, { costoRealExtra: 45_000, notas: 'Pagó la extra en efectivo' }),
    ])
    await base.db.update(jornadas).set({ manuales: [] })
    await base.db.execute(sql.raw(recuperarDeLaBitacora()))
    const manuales = new Map((await base.db.select({ id: jornadas.id, m: jornadas.manuales }).from(jornadas)).map((x) => [x.id, [...x.m].sort()]))
    expect(manuales.get(j101)).toEqual([])
    expect(manuales.get(j102)).toEqual([])
    expect(manuales.get(j103)).toEqual(['fin', 'notas'])
    expect(manuales.get(tms)).toEqual(['costoRealExtra', 'notas'])
  })
})

describe('cambiosManuales', () => {
  const actual = { costoRealServicio: 600_000, costoRealExtra: null, peajes: 0, finReal: null, notas: null }

  it('sólo pasa a ser del analista lo que cambia; vaciarlo se lo devuelve a Odoo', () => {
    expect(cambiosManuales(actual, { costoRealServicio: 600_000 })).toEqual({ agregar: [], quitar: [] })
    expect(cambiosManuales(actual, { costoRealServicio: 650_000, notas: 'Factura' })).toEqual({ agregar: ['costoRealServicio', 'notas'], quitar: [] })
    expect(cambiosManuales(actual, { costoRealExtra: null, notas: '' })).toEqual({ agregar: [], quitar: ['costoRealExtra', 'notas'] })
  })
})
