import fs from 'node:fs'
import path from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { destinos, fotosParadas, jornadas, paradas, pedidos, planes, posiciones } from '../db/schema'
import type { MiJornada, JornadaReal } from '../../shared/chofer'
import { escribirPendientesEnOdoo } from './odoo'
import { a, crearEntorno, fotoJpeg, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'

const odoo = vi.hoisted(() => ({ parada: vi.fn(), jornada: vi.fn() }))
vi.mock('../odoo/escribir', () => ({
  escribeEnOdoo: () => true,
  registrarParadaEnOdoo: async (_ctx: unknown, id: number) => (odoo.parada(id), { escrito: false }),
  cerrarJornadaEnOdoo: async (_ctx: unknown, id: number) => (odoo.jornada(id), { escrito: false }),
  escribirPlanEnOdoo: async () => ({ escrito: false }),
}))

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>

beforeEach(async () => {
  e = await crearEntorno()
  s = await sembrarJornada(e.db)
  odoo.parada.mockClear()
  odoo.jornada.mockClear()
})
afterEach(async () => {
  await e.cerrar()
})

type Resp = { ok: boolean; repetida: boolean; estado?: string; real?: JornadaReal }

describe('app del chofer', () => {
  it('entra con el código y ve su jornada en orden, con remitos y bultos', async () => {
    const yo = await ingresar(e)
    const r = await yo.get<MiJornada>('/api/chofer/jornada')
    expect(r.status).toBe(200)
    expect(r.json.vehiculo.nombre).toBe('Camión 1')
    expect(r.json.fecha).toBe('2026-10-01')
    const ps = r.json.vueltas[0].paradas
    expect(ps.map((p) => p.destino.nombre)).toEqual(['Juguetería A', 'Expreso B', 'Cliente C'])
    expect(ps[0].remitos.map((x) => x.nombre)).toEqual(['R-001', 'R-002'])
    expect(ps[0].bultos).toBe(15)
    expect(r.json.planFin).toBe(840)
  })

  it('sin token o con un código inválido no entra', async () => {
    expect((await e.app.request('/api/chofer/jornada')).status).toBe(401)
    const r = await e.app.request('/api/chofer/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ codigo: '999999' }) })
    expect(r.status).toBe(404)
  })

  it('iniciar es idempotente y usa la hora del teléfono', async () => {
    const yo = await ingresar(e)
    const op = { id: nuevoId(), ts: a(425) }
    const r1 = await yo.post<Resp>('/api/chofer/iniciar', op)
    const r2 = await yo.post<Resp>('/api/chofer/iniciar', op)
    expect(r1.json).toMatchObject({ ok: true, repetida: false, estado: 'en_curso' })
    expect(r2.json).toMatchObject({ ok: true, repetida: true, estado: 'en_curso' })
    // Un segundo "iniciar" (otro id, más tarde) no corre el inicio.
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(500) })
    const [j] = await e.db.select().from(jornadas).where(eq(jornadas.id, s.jornada.id))
    expect(j.estado).toBe('en_curso')
    expect(j.inicioReal?.getTime()).toBe(a(425))
    const ps = await e.db.select().from(paradas).where(eq(paradas.jornadaId, s.jornada.id)).orderBy(paradas.orden)
    expect(ps.map((p) => p.estado)).toEqual(['en_camino', 'pendiente', 'pendiente'])
    const rs = await e.db.select().from(pedidos).where(inArray(pedidos.paradaId, ps.map((p) => p.id)))
    expect(rs.every((x) => x.estado === 'en_ruta')).toBe(true)
    const [plan] = await e.db.select().from(planes)
    expect(plan.estado).toBe('en_curso')
    expect(e.eventos.filter((x) => x.tipo === 'jornada')).toHaveLength(1)
  })

  it('entregar con foto: guarda la foto, marca los remitos y aprende la atención (una sola vez)', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(425) })
    await yo.post(`/api/chofer/paradas/${p.id}/llegue`, { id: nuevoId(), ts: a(505), lat: -34.6, lng: -58.4 })
    const op = { id: nuevoId(), ts: a(525), receptor: 'Juan (encargado)', nota: 'Todo ok' }
    const r1 = await yo.multipart<Resp>(`/api/chofer/paradas/${p.id}/entregada`, op, fotoJpeg())
    expect(r1.status).toBe(200)
    expect(r1.json).toMatchObject({ ok: true, repetida: false, estado: 'entregada' })
    const r2 = await yo.multipart<Resp>(`/api/chofer/paradas/${p.id}/entregada`, op, fotoJpeg())
    expect(r2.json).toMatchObject({ ok: true, repetida: true, estado: 'entregada' })

    const [fila] = await e.db.select().from(paradas).where(eq(paradas.id, p.id))
    expect(fila.estado).toBe('entregada')
    expect(fila.llegadaReal?.getTime()).toBe(a(505))
    expect(fila.salidaReal?.getTime()).toBe(a(525))
    expect(fila.receptor).toBe('Juan (encargado)')
    expect(fila.bultosEntregados).toBe(15)
    // La foto de la app vieja (adentro de la marca) queda con las demás fotos de la parada: la del remito.
    const fotos = await e.db.select().from(fotosParadas).where(eq(fotosParadas.paradaId, p.id))
    expect(fotos.map((f) => [f.opId, f.orden, f.tipo])).toEqual([[op.id, 0, 'entrega']])
    expect(fotos[0].archivo).toMatch(/^fotos\/\d+\/parada-\d+-op-.+-0\.jpg$/)
    expect(fs.existsSync(path.join(e.archivosDir, fotos[0].archivo))).toBe(true)
    expect(fila).toMatchObject({ fotosEsperadas: 1, sinFoto: null })
    // Una sola foto en disco aunque llegó dos veces.
    expect(fs.readdirSync(path.join(e.archivosDir, 'fotos', String(s.jornada.id)))).toHaveLength(1)

    const rs = await e.db.select().from(pedidos).where(eq(pedidos.paradaId, p.id))
    expect(rs.every((x) => x.estado === 'entregado')).toBe(true)
    const [d] = await e.db.select().from(destinos).where(eq(destinos.id, s.destinos[0].id))
    expect(d.atencionAprendidaMin).toBe(20)
    // La próxima queda en camino.
    const [b] = await e.db.select().from(paradas).where(eq(paradas.id, s.paradas[1].id))
    expect(b.estado).toBe('en_camino')
    // Al bus: una vez la llegada y una vez la entrega; a Odoo, una vez.
    expect(e.eventos.filter((x) => x.tipo === 'parada').map((x) => (x.datos as { estado: string }).estado)).toEqual(['en_destino', 'entregada'])
    await escribirPendientesEnOdoo(e.ctx)
    expect(odoo.parada).toHaveBeenCalledTimes(1)
    expect(odoo.parada).toHaveBeenCalledWith(p.id)
  })

  it('aprende con promedio móvil entre visitas al mismo destino', async () => {
    await e.db.update(destinos).set({ atencionAprendidaMin: 30 }).where(eq(destinos.id, s.destinos[0].id))
    const yo = await ingresar(e)
    const p = s.paradas[0]
    await yo.post(`/api/chofer/paradas/${p.id}/llegue`, { id: nuevoId(), ts: a(500) })
    await yo.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(510) })
    const [d] = await e.db.select().from(destinos).where(eq(destinos.id, s.destinos[0].id))
    expect(d.atencionAprendidaMin).toBe(24) // 30 · 0,7 + 10 · 0,3
  })

  it('sin "llegué" no aprende (no se sabe cuánto tardó)', async () => {
    const yo = await ingresar(e)
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(510) })
    const [d] = await e.db.select().from(destinos).where(eq(destinos.id, s.destinos[0].id))
    expect(d.atencionAprendidaMin).toBeNull()
    // Y la jornada arrancó sola con la primera acción.
    const [j] = await e.db.select().from(jornadas)
    expect(j.estado).toBe('en_curso')
    expect(j.inicioReal?.getTime()).toBe(a(510))
  })

  it('offline tardío: lo que llega horas después queda con la hora del teléfono, en orden', async () => {
    const yo = await ingresar(e)
    const [p1, p2] = s.paradas
    // Todo esto pasó a la mañana sin señal y se manda junto a la tarde.
    const cola = [
      ['/api/chofer/iniciar', { id: nuevoId(), ts: a(430) }],
      [`/api/chofer/paradas/${p1.id}/llegue`, { id: nuevoId(), ts: a(510) }],
      [`/api/chofer/paradas/${p1.id}/entregada`, { id: nuevoId(), ts: a(535) }],
      [`/api/chofer/paradas/${p2.id}/llegue`, { id: nuevoId(), ts: a(610) }],
      [`/api/chofer/paradas/${p2.id}/no-entregada`, { id: nuevoId(), ts: a(615), motivo: 'cerrado', nota: 'Persiana baja' }],
    ] as const
    for (const [ruta, op] of cola) expect((await yo.post(ruta, op)).status).toBe(200)
    // El reintento de toda la cola (no sabía qué había llegado) no cambia nada.
    for (const [ruta, op] of cola) expect((await yo.post<Resp>(ruta, op)).json.repetida).toBe(true)
    // Un "llegué" viejo que llega después de cerrar no reabre la parada.
    await yo.post(`/api/chofer/paradas/${p1.id}/llegue`, { id: nuevoId(), ts: a(505) })

    const ps = await e.db.select().from(paradas).where(eq(paradas.jornadaId, s.jornada.id)).orderBy(paradas.orden)
    expect(ps[0]).toMatchObject({ estado: 'entregada' })
    expect(ps[0].llegadaReal?.getTime()).toBe(a(510))
    expect(ps[0].salidaReal?.getTime()).toBe(a(535))
    expect(ps[1]).toMatchObject({ estado: 'no_entregada', motivo: 'cerrado', nota: 'Persiana baja' })
    expect(ps[1].llegadaReal?.getTime()).toBe(a(610))
    expect(ps[2].estado).toBe('en_camino')
    const rs = await e.db.select().from(pedidos).where(eq(pedidos.paradaId, p2.id))
    expect(rs[0].estado).toBe('no_entregado')
    const [d] = await e.db.select().from(destinos).where(eq(destinos.id, s.destinos[0].id))
    expect(d.atencionAprendidaMin).toBe(25)
    // El no entregado avisa al monitor.
    expect(e.eventos.some((x) => x.tipo === 'alerta' && (x.datos as { texto: string }).texto.includes('Expreso B'))).toBe(true)
  })

  it('entrega parcial: un remito no se entregó', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    const r = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(520), remitosNoEntregados: [s.pedidos[1].id] })
    expect(r.json.estado).toBe('parcial')
    const rs = await e.db.select().from(pedidos).where(eq(pedidos.paradaId, p.id)).orderBy(pedidos.nombre)
    expect(rs.map((x) => x.estado)).toEqual(['entregado', 'no_entregado'])
    const [fila] = await e.db.select().from(paradas).where(eq(paradas.id, p.id))
    expect(fila.bultosEntregados).toBe(10)
    // Todos sin entregar no es una entrega.
    const r2 = await yo.post(`/api/chofer/paradas/${s.paradas[1].id}/entregada`, { id: nuevoId(), ts: a(620), remitosNoEntregados: [s.pedidos[2].id] })
    expect(r2.status).toBe(422)
  })

  it('valida lo que manda: motivo, ids y paradas de otra jornada', async () => {
    const yo = await ingresar(e)
    expect((await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/no-entregada`, { id: nuevoId(), ts: a(500), motivo: 'llovía' })).status).toBe(400)
    expect((await yo.post('/api/chofer/iniciar', { id: 'x', ts: a(500) })).status).toBe(400)
    expect((await yo.post('/api/chofer/paradas/99999/llegue', { id: nuevoId(), ts: a(500) })).status).toBe(404)
    // Una foto que no es foto.
    const r = await yo.multipart(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520) }, new Blob(['hola'], { type: 'image/jpeg' }))
    expect(r.status).toBe(400)
    // Y no quedó nada a medias (la operación se deshizo entera).
    const [fila] = await e.db.select().from(paradas).where(eq(paradas.id, s.paradas[0].id))
    expect(fila.estado).toBe('pendiente')
  })

  it('posiciones: el mismo lote dos veces entra una vez y al mapa va la más nueva', async () => {
    const yo = await ingresar(e)
    const lote = { posiciones: [0, 1, 2, 3].map((i) => ({ ts: a(430) + i * 15_000, lat: -34.67 + i * 0.001, lng: -58.42, precision: 8, velocidad: 9, rumbo: 0, bateria: 80 })) }
    const r1 = await yo.post<{ nuevas: number }>('/api/chofer/posiciones', lote)
    const r2 = await yo.post<{ nuevas: number }>('/api/chofer/posiciones', lote)
    expect(r1.json.nuevas).toBe(4)
    expect(r2.json.nuevas).toBe(0)
    expect(await e.db.$count(posiciones)).toBe(4)
    const pubs = e.eventos.filter((x) => x.tipo === 'posicion')
    expect(pubs).toHaveLength(1)
    expect((pubs[0].datos as { lat: number }).lat).toBeCloseTo(-34.667)
    // Un lote viejo (estaba sin señal) se guarda pero no mueve el camión para atrás.
    await yo.post('/api/chofer/posiciones', { posiciones: [{ ts: a(420), lat: -34.7, lng: -58.4 }] })
    expect(e.eventos.filter((x) => x.tipo === 'posicion')).toHaveLength(1)
    expect(await e.db.$count(posiciones)).toBe(5)
  })

  it('gastos: el peaje queda como gasto de la jornada, con su foto, una sola vez', async () => {
    const yo = await ingresar(e)
    const op = { id: nuevoId(), ts: a(600), gasto: 'peaje', importe: 1850, nota: 'Riccheri' }
    await yo.multipart('/api/chofer/gastos', op, fotoJpeg())
    await yo.multipart('/api/chofer/gastos', op, fotoJpeg())
    await yo.post('/api/chofer/gastos', { id: nuevoId(), ts: a(610), gasto: 'estacionamiento', importe: 500 })
    const mi = await yo.get<MiJornada>('/api/chofer/jornada')
    expect(mi.json.gastos.map((g) => [g.tipo, g.importe, g.conFoto])).toEqual([
      ['peaje', 1850, true],
      ['estacionamiento', 500, false],
    ])
    // El peaje de la citación (jornadas.peajes) es otra cosa: el del chofer vive sólo en los gastos (Costos no lo duplica).
    const [j] = await e.db.select().from(jornadas)
    expect(j.peajes).toBe(0)
  })

  it('terminar: cierra la jornada, lo que quedó sin visitar no se entregó, calcula lo real y avisa a Odoo', async () => {
    const yo = await ingresar(e)
    const [p1, p2] = s.paradas
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post(`/api/chofer/paradas/${p1.id}/llegue`, { id: nuevoId(), ts: a(500) })
    await yo.post(`/api/chofer/paradas/${p1.id}/entregada`, { id: nuevoId(), ts: a(520) })
    await yo.post(`/api/chofer/paradas/${p2.id}/llegue`, { id: nuevoId(), ts: a(880) })
    await yo.post(`/api/chofer/paradas/${p2.id}/entregada`, { id: nuevoId(), ts: a(935) })
    await yo.post('/api/chofer/gastos', { id: nuevoId(), ts: a(600), gasto: 'peaje', importe: 2000 })
    const fin = { id: nuevoId(), ts: a(940) }
    const r = await yo.post<Resp>('/api/chofer/terminar', fin)
    expect(r.status).toBe(200)
    const real = r.json.real!
    // 7:00 → 15:40 = 520 min pagos: 40 de extra → a la hora más cercana = 60 min.
    expect(real.pagoMin).toBe(520)
    expect(real.extraMin).toBe(40)
    expect(real.extraPagaMin).toBe(60)
    expect(real.costoExtra).toBe(60_000)
    expect(real).toMatchObject({ entregadas: 2, noEntregadas: 1, pendientes: 0, peajes: 2000, costoRegresoOperario: 15_000, regresoAhorradoMin: 35 })
    expect(real.costoTotal).toBe(600_000 + 60_000 + 15_000 + 2000)
    expect(real.atencionMin).toBe(20 + 55)

    const [j] = await e.db.select().from(jornadas)
    expect(j.estado).toBe('terminada')
    expect(j.finReal?.getTime()).toBe(a(940))
    expect(j.real?.extraPagaMin).toBe(60)
    const [c] = await e.db.select().from(paradas).where(eq(paradas.id, s.paradas[2].id))
    expect(c).toMatchObject({ estado: 'no_entregada', motivo: 'sin_tiempo' })
    const [plan] = await e.db.select().from(planes)
    expect(plan.estado).toBe('cerrado')
    await escribirPendientesEnOdoo(e.ctx)
    expect(odoo.jornada).toHaveBeenCalledTimes(1)
    expect(odoo.jornada).toHaveBeenCalledWith(s.jornada.id)

    // Repetido: misma respuesta, no se vuelve a cerrar.
    const r2 = await yo.post<Resp>('/api/chofer/terminar', fin)
    expect(r2.json.repetida).toBe(true)
    await escribirPendientesEnOdoo(e.ctx)
    expect(odoo.jornada).toHaveBeenCalledTimes(1)
    // Y el código ya no sirve para entrar.
    const otro = await e.app.request('/api/chofer/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ codigo: '123456' }) })
    expect(otro.status).toBe(404)
  })

  it('lo que llega tarde después de terminar se aplica y rehace lo real', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    // Otro teléfono de la misma jornada (el acompañante) tenía la entrega de C en su cola.
    await yo.post(`/api/chofer/paradas/${s.paradas[2].id}/entregada`, { id: nuevoId(), ts: a(690), receptor: 'Ana' })
    const [j] = await e.db.select().from(jornadas)
    expect(j.real).toMatchObject({ entregadas: 1, noEntregadas: 2 })
    const [c] = await e.db.select().from(paradas).where(eq(paradas.id, s.paradas[2].id))
    expect(c).toMatchObject({ estado: 'entregada', receptor: 'Ana', motivo: null })
  })

  it('modo depósito: el tiempo pago llega hasta que vuelve', async () => {
    await e.cerrar()
    e = await crearEntorno()
    s = await sembrarJornada(e.db, { finModo: 'deposito' })
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    const r = await yo.post<Resp>('/api/chofer/terminar', { id: nuevoId(), ts: a(905) })
    expect(r.json.real).toMatchObject({ pagoMin: 485, extraMin: 5, extraPagaMin: 0, costoRegresoOperario: 0, regresoAhorradoMin: 0 })
  })
})

describe('CORS de la app Android', () => {
  it('abre /api/chofer/* sólo a https://localhost y capacitor://localhost', async () => {
    const pre = (ruta: string, origen: string) =>
      e.app.request(ruta, { method: 'OPTIONS', headers: { origin: origen, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } })
    for (const origen of ['https://localhost', 'capacitor://localhost']) {
      const r = await pre('/api/chofer/paradas/1/entregada', origen)
      expect(r.status).toBe(204)
      expect(r.headers.get('access-control-allow-origin')).toBe(origen)
      expect(r.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('authorization')
    }
    expect((await pre('/api/chofer/jornada', 'https://otro.com')).headers.get('access-control-allow-origin')).toBeNull()
    expect((await pre('/api/pedidos', 'https://localhost')).headers.get('access-control-allow-origin')).toBeNull()
    // También en la respuesta del ingreso (que vive en auth.ts).
    const r = await e.app.request('/api/chofer/ingresar', { method: 'POST', headers: { origin: 'https://localhost', 'content-type': 'application/json' }, body: JSON.stringify({ codigo: '123456' }) })
    expect(r.headers.get('access-control-allow-origin')).toBe('https://localhost')
  })
})
