/**
 * A quién se le cuenta una jornada: al que la facturó (la empresa de la citación), aunque el camión sea de otro. El
 * ranking de Costos, el filtro por transportista y el encabezado de Flota usan el mismo criterio.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Database } from '../db/client'
import { transportistas, vehiculos } from '../db/schema'
import { facturadoPorTransportista } from '../flota'
import { aplicarLectura } from '../odoo/sincronizar'
import { PARAMETROS_POR_DEFECTO } from '../parametros'
import { filasDeCostos } from './consultas'
import { importarHistoriaOdoo } from './importar'
import { agrupar } from './modelo'
import { baseDePrueba, lecturaChica } from './prueba-base'

let base: Database
let uno = 0
let brilog = 0

beforeAll(async () => {
  base = await baseDePrueba()
  const l = lecturaChica()
  await aplicarLectura(base.db, l)
  await importarHistoriaOdoo(base.db, l, PARAMETROS_POR_DEFECTO)
  // "Camion Dos" es de BRILOG, pero su citación (CT/102) la facturó Transportes Uno (empresa_id 9).
  const [t] = await base.db.insert(transportistas).values({ nombre: 'BRILOG', reparte: true }).returning()
  brilog = t.id
  await base.db.update(vehiculos).set({ transportistaId: brilog }).where(eq(vehiculos.odooId, 2))
  uno = (await base.db.select().from(transportistas).where(eq(transportistas.odooId, 9)))[0].id
})

afterAll(async () => {
  await base?.close()
})

describe('quién cobra la jornada', () => {
  const rango = { desde: '2026-09-01', hasta: '2026-09-30' }

  it('el filtro por transportista da lo mismo que su renglón en el ranking', async () => {
    const todas = await filasDeCostos(base.db, rango)
    const ranking = agrupar(todas, 'transportista')
    expect(ranking.map((g) => [g.nombre, g.jornadas])).toEqual([['Transportes Uno', 3]])
    const deUno = await filasDeCostos(base.db, { ...rango, transportistaId: uno })
    expect(deUno.map((f) => f.citacion).sort()).toEqual(['CT/101', 'CT/102', 'CT/103'])
    expect(deUno.reduce((s, f) => s + f.total, 0)).toBe(ranking[0].total)
    expect(await filasDeCostos(base.db, { ...rango, transportistaId: brilog })).toEqual([])
  })

  it('Flota cuenta lo facturado igual y dice qué vehículo de otro lo hizo', async () => {
    const filas = await filasDeCostos(base.db, { ...rango, retiros: true })
    const vs = await base.db.select().from(vehiculos)
    const f = facturadoPorTransportista(filas, vs)
    expect(f.get(uno)).toMatchObject({ jornadas: 3, conVehiculosDeOtros: 1 })
    expect(f.get(uno)!.total).toBe(filas.reduce((s, x) => s + x.total, 0))
    expect(f.get(brilog)).toMatchObject({ jornadas: 0, total: 0, facturoOtro: [{ nombre: 'Transportes Uno', jornadas: 1 }] })
  })
})
