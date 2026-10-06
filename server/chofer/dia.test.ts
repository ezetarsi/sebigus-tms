/**
 * La app del chofer contra el día del plan: horas que llegan de otro día, el cierre automático de las jornadas de días
 * pasados que quedaron abiertas, y los tokens de los teléfonos que se revocan al terminar o volver a borrador.
 */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crearUsuario } from '../auth'
import { dispositivos, escriturasOdoo, eventos, jornadas, paradas, pedidos, planes, posiciones } from '../db/schema'
import { cargarDia } from '../planes/dia'
import { confirmarPlan, volverABorrador } from '../planes/confirmar'
import type { JornadaReal, MiJornada } from '../../shared/chofer'
import { a, crearEntorno, FECHA, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'
import { cerrarJornadasVencidas } from './servicio'

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>

beforeEach(async () => {
  e = await crearEntorno()
  s = await sembrarJornada(e.db)
})
afterEach(async () => {
  await e.cerrar()
})

type Resp = { ok: boolean; repetida: boolean; estado?: string; real?: JornadaReal; error?: string }
const MANANA = (min: number) => a(1440 + min)
const jornada = async () => (await e.db.select().from(jornadas).where(eq(jornadas.id, s.jornada.id)))[0]
const estadosPedidos = async () => Object.fromEntries((await e.db.select().from(pedidos).orderBy(pedidos.nombre)).map((p) => [p.nombre, p.estado]))

describe('las horas del teléfono contra el día del plan', () => {
  it('un "Terminé" tocado al día siguiente cierra con la última marca de su día (no paga 17 h de extra)', async () => {
    const yo = await ingresar(e)
    const [p1, p2, p3] = s.paradas
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post(`/api/chofer/paradas/${p1.id}/entregada`, { id: nuevoId(), ts: a(520) })
    await yo.post(`/api/chofer/paradas/${p2.id}/entregada`, { id: nuevoId(), ts: a(640) })
    await yo.post(`/api/chofer/paradas/${p3.id}/entregada`, { id: nuevoId(), ts: a(800) })
    // El teléfono se apagó; al otro día a las 8:00 abre la app y toca "Terminé".
    const r = await yo.post<Resp>('/api/chofer/terminar', { id: nuevoId(), ts: MANANA(480) })
    expect(r.status).toBe(200)
    const j = await jornada()
    expect(j.estado).toBe('terminada')
    expect(j.finReal?.getTime()).toBe(a(800))
    expect(r.json.real).toMatchObject({ pagoMin: 380, extraMin: 0, extraPagaMin: 0, costoExtra: 0 })
    const [ev] = await e.db.select().from(eventos).where(eq(eventos.tipo, 'chofer.terminar'))
    expect(ev.datos).toMatchObject({ fueraDelDia: true })
  })

  // Las tres entregas a las 13:20 y el plan terminaba a las 14:00. Tocado a las 23:30, a la 1:00 o a las 3:50 (todavía
  // "su día"): cierra a las 13:20, sin extra.
  it.each([
    ['23:30', a(1410)],
    ['1:00', MANANA(60)],
    ['3:50', MANANA(230)],
  ])('un "Terminé" tocado a las %s, mucho después de lo último que hizo, tampoco paga extra', async (_, tocado) => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    for (const p of s.paradas) await yo.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(800) })
    const r = await yo.post<Resp>('/api/chofer/terminar', { id: nuevoId(), ts: tocado })
    expect(r.status).toBe(200)
    expect((await jornada()).finReal?.getTime()).toBe(a(800))
    expect(r.json.real).toMatchObject({ pagoMin: 380, extraMin: 0, extraPagaMin: 0, costoExtra: 0 })
    const [ev] = await e.db.select().from(eventos).where(eq(eventos.tipo, 'chofer.terminar'))
    expect(ev.datos).toMatchObject({ tardio: true })
  })

  it('un "Terminé" poco después del fin del plan vale su hora (volvió tarde al depósito)', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    for (const p of s.paradas) await yo.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(800) })
    // 15:30: dentro de las 2 h después del fin del plan (14:00).
    const r = await yo.post<Resp>('/api/chofer/terminar', { id: nuevoId(), ts: a(930) })
    expect((await jornada()).finReal?.getTime()).toBe(a(930))
    expect(r.json.real).toMatchObject({ pagoMin: 510, extraMin: 30 })
  })

  it('un "Terminé" de otro día en una jornada que nunca arrancó no cierra la citación ni devuelve remitos en Odoo', async () => {
    // Odoo escribe: si se anotara algo, quedaría en escrituras_odoo.
    e.ctx.config = { ...e.ctx.config, odoo: { ...e.ctx.config.odoo, escritura: true } }
    e.ctx.odoo = { modo: 'jsonrpc', escribe: true, leer: async () => { throw new Error('no') }, escribirJornada: async () => { throw new Error('no') }, marcarEntrega: async () => {}, cerrarCitacion: async () => {} }
    await e.db.update(jornadas).set({ odooCitacionId: 777 }).where(eq(jornadas.id, s.jornada.id))
    const yo = await ingresar(e)
    const r = await yo.post<Resp>('/api/chofer/terminar', { id: nuevoId(), ts: MANANA(300) })
    expect(r.status).toBe(200)
    expect(await jornada()).toMatchObject({ estado: 'terminada', inicioReal: null, finReal: null })
    expect(await e.db.select().from(escriturasOdoo)).toEqual([])
    const ps = await e.db.select().from(paradas).where(eq(paradas.jornadaId, s.jornada.id))
    expect(ps.every((p) => p.estado === 'no_entregada' && p.motivo === 'sin_marcar')).toBe(true)
    // Planificar los vuelve a ofrecer.
    expect((await cargarDia(e.db, '2026-10-02')).dto.pedidos).toHaveLength(4)
  })

  it('lo que no es "Terminé" con la hora de otro día no se registra', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    const r = await yo.post<Resp>(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: MANANA(480) })
    expect(r.status).toBe(409)
    const [p] = await e.db.select().from(paradas).where(eq(paradas.id, s.paradas[0].id))
    expect(p.estado).not.toBe('entregada')
  })

  it('la jornada de mañana se puede ver la tarde anterior, pero no empezar (el plan sigue pudiendo volver a borrador)', async () => {
    // Son las 18:00 del día anterior: el plan de mañana ya está confirmado y el chofer recibió el código.
    e.ctx.ahora = () => new Date(a(-360))
    const yo = await ingresar(e)
    const mia = (await yo.get<MiJornada>('/api/chofer/jornada')).json
    expect(mia.estado).toBe('confirmada')
    // La app sabe desde cuándo puede ofrecer "Iniciar" (3 h antes de la citación de las 7:00).
    expect(mia.marcas).toEqual({ desde: new Date(a(240)).toISOString(), hasta: new Date(MANANA(240)).toISOString() })
    const r = await yo.post<Resp>('/api/chofer/iniciar', { id: nuevoId(), ts: a(-360) })
    expect(r.status).toBe(409)
    expect(r.json.error).toMatch(/todavía no/)
    const [plan] = await e.db.select().from(planes)
    expect((await jornada()).estado).toBe('confirmada')
    expect(plan.estado).toBe('confirmado')
    // A la mañana, desde 3 h antes de la citación, sí.
    expect((await yo.post<Resp>('/api/chofer/iniciar', { id: nuevoId(), ts: a(400) })).json.estado).toBe('en_curso')
  })
})

describe('cierre automático de las jornadas de días pasados', () => {
  it('cierra con la última marca real, lo no entregado vuelve a Planificar y el código y los teléfonos dejan de servir', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520) })
    await yo.post('/api/chofer/posiciones', { posiciones: [{ ts: a(530), lat: -34.61, lng: -58.41 }] })
    // Se quedó sin batería: nunca tocó "Terminé".

    // A la 1 de la mañana todavía es "su día" (lo que cruza la medianoche): no se cierra.
    expect(await cerrarJornadasVencidas(e.ctx, new Date(MANANA(60)))).toEqual([])
    expect(await cerrarJornadasVencidas(e.ctx, new Date(MANANA(300)))).toEqual([s.jornada.id])

    const j = await jornada()
    expect(j.estado).toBe('terminada')
    // La última salida de una parada (no la hora del cierre ni la última posición después).
    expect(j.finReal?.getTime()).toBe(a(520))
    expect(j.real).toMatchObject({ entregadas: 1, noEntregadas: 2, extraMin: 0 })
    const ps = await e.db.select().from(paradas).where(eq(paradas.jornadaId, s.jornada.id)).orderBy(paradas.orden)
    expect(ps.map((p) => p.estado)).toEqual(['entregada', 'no_entregada', 'no_entregada'])
    expect(ps[1].nota).toMatch(/se cerró sola/)
    expect(await estadosPedidos()).toEqual({ 'R-001': 'entregado', 'R-002': 'entregado', 'R-003': 'no_entregado', 'R-004': 'no_entregado' })
    const [plan] = await e.db.select().from(planes)
    expect(plan.estado).toBe('cerrado')

    // Planificar del día siguiente los vuelve a ofrecer.
    const dia = await cargarDia(e.db, '2026-10-02')
    expect(dia.dto.pedidos.map((p) => p.nombre).sort()).toEqual(['R-003', 'R-004'])

    // El código ya no sirve; el teléfono ve cómo quedó, pero ya no rastrea.
    e.ctx.ahora = () => new Date(MANANA(480))
    const otro = await e.app.request('/api/chofer/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ codigo: '123456' }) })
    expect(otro.status).toBe(404)
    expect((await yo.get<MiJornada>('/api/chofer/jornada')).json.estado).toBe('terminada')
    expect((await yo.post('/api/chofer/posiciones', { posiciones: [{ ts: MANANA(480), lat: -34.5, lng: -58.5 }] })).status).toBe(410)
    expect((await yo.post('/api/chofer/latido', { ts: MANANA(480), bateria: 50 })).status).toBe(410)
    // Lo que tenía en la cola de antes del cierre todavía entra (y rehace lo real).
    const tarde = await yo.post<Resp>(`/api/chofer/paradas/${s.paradas[1].id}/entregada`, { id: nuevoId(), ts: a(600), receptor: 'Ana' })
    expect(tarde.status).toBe(200)
    expect((await jornada()).real).toMatchObject({ entregadas: 2, noEntregadas: 1 })
  })

  it('si llegó a una parada después de su última entrega, el fin es esa llegada', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(600) })
    await yo.post(`/api/chofer/paradas/${s.paradas[1].id}/llegue`, { id: nuevoId(), ts: a(720) })
    // Se quedó sin batería en B.
    await cerrarJornadasVencidas(e.ctx, new Date(MANANA(300)))
    expect((await jornada()).finReal?.getTime()).toBe(a(720))
  })

  it('un plan de un día pasado que el analista confirma después no se cierra solo (lo que salió con hoja en papel)', async () => {
    // Confirmado al día siguiente a las 10:00, cuando su día ya había cerrado.
    await e.db.update(planes).set({ confirmado: new Date(MANANA(600)) }).where(eq(planes.id, s.plan.id))
    expect(await cerrarJornadasVencidas(e.ctx, new Date(MANANA(605)))).toEqual([])
    expect((await jornada()).estado).toBe('confirmada')
    expect(Object.values(await estadosPedidos())).toEqual(['planificado', 'planificado', 'planificado', 'planificado'])
    const [plan] = await e.db.select().from(planes)
    expect(plan.estado).toBe('confirmado')
    expect((await cargarDia(e.db, '2026-10-02')).dto.pedidos).toHaveLength(0)
    // Confirmado en su día (a las 6:00): sí se cierra.
    await e.db.update(planes).set({ confirmado: new Date(a(360)) }).where(eq(planes.id, s.plan.id))
    expect(await cerrarJornadasVencidas(e.ctx, new Date(MANANA(605)))).toEqual([s.jornada.id])
  })

  it('una jornada confirmada que nunca arrancó (el chofer no usó la app) también se cierra y suelta sus remitos', async () => {
    expect(await cerrarJornadasVencidas(e.ctx, new Date(MANANA(300)))).toEqual([s.jornada.id])
    const j = await jornada()
    expect(j).toMatchObject({ estado: 'terminada', finReal: null, inicioReal: null })
    expect(Object.values(await estadosPedidos())).toEqual(['no_entregado', 'no_entregado', 'no_entregado', 'no_entregado'])
    expect((await cargarDia(e.db, '2026-10-02')).dto.pedidos).toHaveLength(4)
  })

  it('si se cerró sola sin arrancar y después llega la cola del teléfono, toma su inicio y su fin (no paga hasta hoy)', async () => {
    const yo = await ingresar(e)
    await cerrarJornadasVencidas(e.ctx, new Date(MANANA(300)))
    // El teléfono estuvo sin señal todo el día: manda la cola al otro día.
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(425) })
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520) })
    const j = await jornada()
    expect(j.inicioReal?.getTime()).toBe(a(425))
    expect(j.finReal?.getTime()).toBe(a(520))
    expect(j.real).toMatchObject({ pagoMin: 100, extraMin: 0, costoServicio: 600_000, entregadas: 1 })
  })

  it('lo que Odoo anuló o entregó mientras tanto no se pisa', async () => {
    await e.db.update(pedidos).set({ estado: 'anulado' }).where(eq(pedidos.id, s.pedidos[2].id))
    await e.db.update(pedidos).set({ estado: 'entregado' }).where(eq(pedidos.id, s.pedidos[3].id))
    await cerrarJornadasVencidas(e.ctx, new Date(MANANA(300)))
    expect(await estadosPedidos()).toEqual({ 'R-001': 'no_entregado', 'R-002': 'no_entregado', 'R-003': 'anulado', 'R-004': 'entregado' })
  })

  it('si después llega el "Terminé" de la cola, vale su hora', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await yo.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520) })
    await cerrarJornadasVencidas(e.ctx, new Date(MANANA(300)))
    expect((await jornada()).finReal?.getTime()).toBe(a(520))
    expect((await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(560) })).status).toBe(200)
    expect((await jornada()).finReal?.getTime()).toBe(a(560))
  })
})

describe('tokens de los teléfonos', () => {
  it('al terminar se revocan: el acompañante ve que terminó, manda lo de antes y no rastrea después', async () => {
    const chofer = await ingresar(e)
    const acompanante = await ingresar(e)
    await chofer.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(420) })
    await chofer.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    const revocados = await e.db.select().from(dispositivos).where(eq(dispositivos.jornadaId, s.jornada.id))
    expect(revocados.every((d) => d.revocado != null)).toBe(true)

    expect((await acompanante.get<MiJornada>('/api/chofer/jornada')).json.estado).toBe('terminada')
    expect((await acompanante.post('/api/chofer/latido', { ts: a(710) })).status).toBe(410)
    // Un lote con lo de antes del fin y lo de después: entra lo de antes, y el 410 le dice que deje de mandar.
    const r = await acompanante.post<{ nuevas: number; despues: number }>('/api/chofer/posiciones', {
      posiciones: [
        { ts: a(690), lat: -34.6, lng: -58.4 },
        { ts: a(760), lat: -34.5, lng: -58.6 },
      ],
    })
    expect(r.status).toBe(410)
    expect(r.json).toMatchObject({ nuevas: 1, despues: 1 })
    const pos = await e.db.select().from(posiciones).where(eq(posiciones.jornadaId, s.jornada.id))
    expect(pos.map((p) => p.ts.getTime())).toEqual([a(690)])
  })

  it('volver a borrador no tira lo que el chofer hizo sin señal: 401 (la app lo guarda) y al reconfirmar entra', async () => {
    const u = await crearUsuario(e.db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba' })
    const autor = { usuario: { id: u.id, usuario: u.usuario, nombre: u.nombre, rol: u.rol, tema: u.tema } }
    const yo = await ingresar(e)
    // Sin señal desde las 7:05: "Iniciar" quedó en la cola del teléfono. Logística no sabe nada y vuelve a borrador.
    const iniciar = { id: nuevoId(), ts: a(425) }
    await volverABorrador(e.ctx, FECHA, autor)
    const enBorrador = await yo.post<Resp>('/api/chofer/iniciar', iniciar)
    expect(enBorrador.status).toBe(401)
    expect((await yo.get('/api/chofer/jornada')).status).toBe(401)
    // Reconfirma: el token viejo sigue revocado; con el mismo código entra y la cola se manda.
    const [plan] = await e.db.select().from(planes)
    await confirmarPlan(e.ctx, FECHA, plan.version, autor)
    expect((await yo.post('/api/chofer/iniciar', iniciar)).status).toBe(401)
    const otra = await ingresar(e)
    const r = await otra.post<Resp>('/api/chofer/iniciar', iniciar)
    expect(r.status).toBe(200)
    expect((await jornada()).inicioReal?.getTime()).toBe(a(425))
  })

  /** Logística vuelve a borrador a las 8:00 y reconfirma a las 8:10, sin saber que el teléfono está sin señal. */
  async function borradorALas8() {
    const u = await crearUsuario(e.db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba' })
    const autor = { usuario: { id: u.id, usuario: u.usuario, nombre: u.nombre, rol: u.rol, tema: u.tema } }
    await volverABorrador(e.ctx, FECHA, autor)
    await e.db.update(dispositivos).set({ revocado: new Date(a(480)) }).where(eq(dispositivos.jornadaId, s.jornada.id))
    const [plan] = await e.db.select().from(planes)
    await confirmarPlan(e.ctx, FECHA, plan.version, autor)
    await e.db.update(planes).set({ confirmado: new Date(a(490)) }).where(eq(planes.id, s.plan.id))
  }

  it('un teléfono desconectado al volver a borrador manda su cola aunque la jornada se haya cerrado sola antes', async () => {
    const yo = await ingresar(e)
    await borradorALas8()
    // Sin señal todo el día; la jornada se cierra sola a la madrugada.
    expect(await cerrarJornadasVencidas(e.ctx, new Date(MANANA(300)))).toEqual([s.jornada.id])
    e.ctx.ahora = () => new Date(MANANA(480))
    // A la mañana siguiente vuelve la señal: el código ya no sirve, pero lo que hizo (después del borrador) entra.
    expect((await yo.post<Resp>('/api/chofer/iniciar', { id: nuevoId(), ts: a(425) })).status).toBe(200)
    expect((await yo.post<Resp>(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(600), receptor: 'Ana' })).status).toBe(200)
    const j = await jornada()
    expect(j.inicioReal?.getTime()).toBe(a(425))
    expect(j.finReal?.getTime()).toBe(a(600))
    expect(j.real).toMatchObject({ entregadas: 1 })
    expect(await estadosPedidos()).toMatchObject({ 'R-001': 'entregado', 'R-002': 'entregado' })
  })

  it('un teléfono desconectado al volver a borrador manda su cola aunque otro teléfono haya tocado "Terminé"', async () => {
    const yo = await ingresar(e)
    await borradorALas8()
    const otro = await ingresar(e)
    await otro.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(500) })
    await otro.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    // Lo de antes del "Terminé" entra; lo de después no.
    expect((await yo.post<Resp>(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(600) })).status).toBe(200)
    const tarde = await yo.post<Resp>(`/api/chofer/paradas/${s.paradas[1].id}/entregada`, { id: nuevoId(), ts: a(760) })
    expect(tarde.status).toBe(409)
    expect(tarde.json.error).toMatch(/ya terminó/)
  })
})

describe('dos celulares y el cierre automático', () => {
  it('con fin en el depósito, el que quedó olvidado ahí no adelanta el fin: vale cuando volvió el camión', async () => {
    await e.cerrar()
    e = await crearEntorno()
    s = await sembrarJornada(e.db, { finModo: 'deposito' })
    const DEP = { lat: s.deposito.lat, lng: s.deposito.lng }
    const A = { lat: s.destinos[0].lat!, lng: s.destinos[0].lng! }
    /** Un punto por minuto, de `desde` a `hasta` (minutos del día), yendo en línea recta de `de` a `a_`. */
    const tramo = (desde: number, hasta: number, de: typeof DEP, a_: typeof DEP) =>
      Array.from({ length: hasta - desde + 1 }, (_, i) => {
        const f = i / Math.max(1, hasta - desde)
        return { ts: a(desde + i), lat: de.lat + (a_.lat - de.lat) * f, lng: de.lng + (a_.lng - de.lng) * f, precision: 10, velocidad: de === a_ ? 0 : 3.3 }
      })
    // Entró primero con el celular que quedó en el depósito (la app sigue andando) y después con el del camión.
    const olvidado = await ingresar(e)
    const camion = await ingresar(e)
    await olvidado.post('/api/chofer/posiciones', { posiciones: tramo(420, 700, DEP, DEP).map((p) => ({ ...p, ts: p.ts + 15_000 })) })
    await camion.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(421) })
    await camion.post('/api/chofer/posiciones', { posiciones: [...tramo(421, 460, DEP, DEP), ...tramo(461, 500, DEP, A), ...tramo(501, 520, A, A), ...tramo(521, 600, A, DEP), ...tramo(601, 610, DEP, DEP)] })
    await camion.post(`/api/chofer/paradas/${s.paradas[0].id}/llegue`, { id: nuevoId(), ts: a(500) })
    await camion.post(`/api/chofer/paradas/${s.paradas[0].id}/entregada`, { id: nuevoId(), ts: a(520) })
    // Nadie tocó "Terminé": se cierra sola.
    expect(await cerrarJornadasVencidas(e.ctx, new Date(MANANA(300)))).toEqual([s.jornada.id])
    const j = await jornada()
    // El camión entró al depósito (a menos de 300 m) en los últimos minutos de la vuelta, no al salir de A.
    expect(j.finReal!.getTime()).toBeGreaterThanOrEqual(a(595))
    expect(j.finReal!.getTime()).toBeLessThanOrEqual(a(600))
    // Y los km son los del camión (ida y vuelta a A, unos 16 km), sin el ida y vuelta al celular del depósito.
    expect(j.real!.metrosGps).toBeGreaterThan(15_000)
    expect(j.real!.metrosGps).toBeLessThan(16_500)
  })
})
