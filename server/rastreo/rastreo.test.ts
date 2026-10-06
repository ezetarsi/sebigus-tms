/**
 * Rastreadores GPS de punta a punta (server/rastreo): la clave, el alta, la asignación a la jornada (una a la vez, el
 * registro, la liberación al terminar), el ingreso por Traccar y por OsmAnd (idempotente, nudos → m/s, horas), lo que
 * manda sin jornada, el rastreador y el teléfono a la vez, y el aviso de "no manda nada".
 */
import { and, asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crearUsuario, hashToken } from '../auth'
import { idDispositivo } from '../chofer/servicio'
import { ingresar, nuevoId, sembrarJornada, crearEntorno, type Entorno } from '../chofer/prueba'
import { jornadas, planes, posiciones, rastreadorAsignaciones, rastreadores, vehiculos } from '../db/schema'
import { estadoVivo } from '../vivo/estado'
import { seguimiento } from '../vivo/seguimiento'
import type { PlanDia, HojaJornada } from '../../shared/planes/tipos'
import type { RespuestaRastreadores } from '../../shared/rastreo'
import { fechaBA, minutoBA } from '../../shared/tiempo'
import { asignarRastreador, liberarVencidas } from './asignaciones'

const CLAVE = 'clave-de-prueba-del-rastreo-0123456789'
const IMEI = '352093081234561'
const IMEI2 = '864369040012345'

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>
let cookie = ''

type LL = { lat: number; lng: number }
const A: LL = { lat: -34.6, lng: -58.4 }

async function pedir<T = Record<string, unknown>>(ruta: string, metodo = 'GET', cuerpo?: unknown, headers: Record<string, string> = {}) {
  const r = await e.app.request(ruta, { method: metodo, headers: { cookie, ...(cuerpo !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined })
  return { status: r.status, json: (await r.json()) as T }
}

/** Un mensaje de Traccar (position forwarding en JSON). */
function deTraccar(uniqueId: string, p: { ts: number; lat: number; lng: number; nudos?: number; bateria?: number; valid?: boolean }) {
  return {
    position: {
      id: Math.floor(p.ts / 1000),
      deviceId: 7,
      protocol: 'teltonika',
      serverTime: new Date(p.ts + 800).toISOString(),
      deviceTime: new Date(p.ts).toISOString(),
      fixTime: new Date(p.ts).toISOString(),
      outdated: false,
      valid: p.valid ?? true,
      latitude: p.lat,
      longitude: p.lng,
      altitude: 25,
      speed: p.nudos ?? 0,
      course: 90,
      accuracy: 0,
      attributes: { batteryLevel: p.bateria ?? 80, motion: (p.nudos ?? 0) > 0, hdop: 0.9, sat: 11 },
    },
    device: { id: 7, name: 'GPS 1', uniqueId, status: 'online', lastUpdate: new Date(p.ts).toISOString() },
  }
}

const traccar = (cuerpo: unknown, clave: string | null = CLAVE) =>
  e.app.request('/api/rastreo/traccar', { method: 'POST', headers: { 'content-type': 'application/json', ...(clave ? { authorization: `Bearer ${clave}` } : {}) }, body: JSON.stringify(cuerpo) })

async function alta(identificador = IMEI, nombre = 'GPS 1') {
  const r = await pedir<{ id: number }>('/api/rastreo/rastreadores', 'POST', { identificador, nombre, modelo: 'Teltonika TMT250' })
  expect(r.status).toBe(201)
  return r.json.id
}

beforeEach(async () => {
  e = await crearEntorno()
  e.ctx.config.rastreo = { clave: CLAVE }
  s = await sembrarJornada(e.db)
  // La jornada es de hoy y la citación fue hace 70 minutos.
  await e.db.update(planes).set({ fecha: fechaBA() }).where(eq(planes.id, s.plan.id))
  await e.db.update(jornadas).set({ inicioMin: minutoBA() - 70 }).where(eq(jornadas.id, s.jornada.id))
  e.ctx.ahora = () => new Date()
  seguimiento(e.ctx).pausaRuteoMs = 0
  await crearUsuario(e.db, { usuario: 'logi', nombre: 'Logística', rol: 'analista', contrasena: 'clave-segura-1' })
  const login = await e.app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'logi', contrasena: 'clave-segura-1' }) })
  cookie = login.headers.get('set-cookie')!.split(';')[0]
})
afterEach(async () => {
  await e.cerrar()
})

describe('la clave del ingreso', () => {
  it('sin clave en el servidor está apagado (503); con una clave que no es, 401; con la buena, anda', async () => {
    e.ctx.config.rastreo = {}
    expect((await traccar(deTraccar(IMEI, { ts: Date.now(), ...A }))).status).toBe(503)
    e.ctx.config.rastreo = { clave: CLAVE }
    expect((await traccar(deTraccar(IMEI, { ts: Date.now(), ...A }), null)).status).toBe(401)
    expect((await traccar(deTraccar(IMEI, { ts: Date.now(), ...A }), 'otra-clave-que-no-es-la-del-servidor')).status).toBe(401)
    expect((await traccar(deTraccar(IMEI, { ts: Date.now(), ...A }))).status).toBe(200)
    // También con X-Clave-Rastreo, y OsmAnd con la clave en la URL (Traccar Client no manda headers).
    const x = await e.app.request('/api/rastreo/traccar', { method: 'POST', headers: { 'content-type': 'application/json', 'x-clave-rastreo': CLAVE }, body: JSON.stringify(deTraccar(IMEI, { ts: Date.now(), ...A })) })
    expect(x.status).toBe(200)
    expect((await e.app.request(`/api/rastreo/osmand?id=${IMEI}&lat=-34.6&lon=-58.4`)).status).toBe(401)
    expect((await e.app.request(`/api/rastreo/osmand?id=${IMEI}&lat=-34.6&lon=-58.4&clave=${CLAVE}`)).status).toBe(200)
    // OsmAnd con su propia clave: la de Traccar ya no le sirve.
    e.ctx.config.rastreo = { clave: CLAVE, claveOsmand: 'clave-propia-de-osmand-0123456789' }
    expect((await e.app.request(`/api/rastreo/osmand?id=${IMEI}&lat=-34.6&lon=-58.4&clave=${CLAVE}`)).status).toBe(401)
    expect((await e.app.request(`/api/rastreo/osmand?id=${IMEI}&lat=-34.6&lon=-58.4&clave=clave-propia-de-osmand-0123456789`)).status).toBe(200)
  })
})

describe('alta', () => {
  it('identificador y nombre únicos; el desconocido que mandaba deja de serlo; el monitor sólo mira', async () => {
    const r = await traccar(deTraccar(IMEI, { ts: Date.now(), ...A }))
    expect(await r.json()).toMatchObject({ ok: true, estado: 'desconocido' })
    let lista = (await pedir<RespuestaRastreadores>('/api/rastreo/rastreadores')).json
    expect(lista.desconocidos.map((d) => d.identificador)).toEqual([IMEI])
    expect(lista.ingreso).toEqual({ traccar: true, osmand: true })
    await alta()
    expect((await pedir('/api/rastreo/rastreadores', 'POST', { identificador: IMEI, nombre: 'GPS 9' })).status).toBe(409)
    expect((await pedir('/api/rastreo/rastreadores', 'POST', { identificador: IMEI2, nombre: 'GPS 1' })).status).toBe(409)
    expect((await pedir('/api/rastreo/rastreadores', 'POST', { identificador: '35 20 93', nombre: 'GPS 2' })).status).toBe(400)
    lista = (await pedir<RespuestaRastreadores>('/api/rastreo/rastreadores')).json
    expect(lista.desconocidos).toEqual([])
    expect(lista.rastreadores.map((x) => [x.nombre, x.identificador, x.activo, x.jornada])).toEqual([['GPS 1', IMEI, true, null]])
    await crearUsuario(e.db, { usuario: 'mira', nombre: 'Mira', rol: 'monitor', contrasena: 'clave-segura-1' })
    const login = await e.app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'mira', contrasena: 'clave-segura-1' }) })
    cookie = login.headers.get('set-cookie')!.split(';')[0]
    expect((await pedir('/api/rastreo/rastreadores')).status).toBe(200)
    expect((await pedir('/api/rastreo/rastreadores', 'POST', { identificador: IMEI2, nombre: 'GPS 2' })).status).toBe(403)
  })
})

describe('ingreso de posiciones', () => {
  it('Traccar: entra a la jornada que lo lleva, en m/s, una sola vez aunque Traccar reintente', async () => {
    const id = await alta()
    expect((await pedir(`/api/rastreo/jornadas/${s.jornada.id}`, 'PUT', { rastreadorId: id })).status).toBe(200)
    const ts = Date.now() - 30_000
    const cuerpo = deTraccar(IMEI, { ts, ...A, nudos: 20, bateria: 87 })
    const r1 = await traccar(cuerpo)
    expect(await r1.json()).toMatchObject({ ok: true, estado: 'guardada', jornadaId: s.jornada.id })
    const r2 = await traccar(cuerpo)
    expect(await r2.json()).toMatchObject({ ok: true, estado: 'repetida' })
    const ps = await e.db.select().from(posiciones).where(eq(posiciones.jornadaId, s.jornada.id))
    expect(ps).toHaveLength(1)
    expect(ps[0]).toMatchObject({ dispositivo: `gps:${id}`, lat: A.lat, lng: A.lng, bateria: 87, rumbo: 90 })
    expect(ps[0].velocidad).toBeCloseTo(20 * 0.514444, 2)
    expect(ps[0].ts.getTime()).toBe(ts)
    // HDOP 0,9 sin precisión del equipo: ~4,5 m.
    expect(ps[0].precision).toBeCloseTo(4.5, 1)
    const [r] = await e.db.select().from(rastreadores).where(eq(rastreadores.id, id))
    expect(r).toMatchObject({ ultimaLat: A.lat, ultimaLng: A.lng, bateria: 87, ultimoProtocolo: 'traccar · teltonika' })
    expect(r.ultimaSenal).toBeTruthy()
    // Al mapa en vivo, marcada como del rastreador.
    const ev = e.eventos.filter((x) => x.tipo === 'posicion')
    expect(ev).toHaveLength(1)
    expect(ev[0].datos).toMatchObject({ jornadaId: s.jornada.id, fuente: 'rastreador', rastreador: 'GPS 1' })
    // Un mensaje sin posición del GPS (bajo techo) no es un punto, pero dice que está vivo.
    const sinGps = await traccar(deTraccar(IMEI, { ts: Date.now(), lat: 0, lng: 0, valid: false, bateria: 86 }))
    expect(await sinGps.json()).toMatchObject({ estado: 'sin_posicion' })
    expect(await e.db.$count(posiciones, eq(posiciones.jornadaId, s.jornada.id))).toBe(1)
    const [r3] = await e.db.select().from(rastreadores).where(eq(rastreadores.id, id))
    expect(r3.bateria).toBe(86)
    expect(r3.ultimaLat).toBe(A.lat)
  })

  it('OsmAnd: por GET, por formulario y el JSON de la Traccar Client nueva; segundos, nudos y m/s', async () => {
    const id = await alta(IMEI2, 'GPS 2')
    await pedir(`/api/rastreo/jornadas/${s.jornada.id}`, 'PUT', { rastreadorId: id })
    const t = Math.floor((Date.now() - 90_000) / 1000)
    const get = await e.app.request(`/api/rastreo/osmand?id=${IMEI2}&lat=-34.601&lon=-58.401&timestamp=${t}&speed=10&bearing=45&altitude=20&accuracy=8&batt=55.5&clave=${CLAVE}`)
    expect(get.status).toBe(200)
    expect(await get.json()).toMatchObject({ estado: 'guardada' })
    const form = await e.app.request(`/api/rastreo/osmand?clave=${CLAVE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `id=${IMEI2}&lat=-34.602&lon=-58.402&timestamp=${(t + 30) * 1000}&speed=0&batt=55`,
    })
    expect(await form.json()).toMatchObject({ estado: 'guardada' })
    const json = await e.app.request(`/api/rastreo/osmand?clave=${CLAVE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ device_id: IMEI2, location: { timestamp: new Date((t + 60) * 1000).toISOString(), coords: { latitude: -34.603, longitude: -58.403, speed: 8, heading: 180, accuracy: 6, altitude: 18 }, battery: { level: 0.54, is_charging: false }, is_moving: true } }),
    })
    expect(await json.json()).toMatchObject({ estado: 'guardada' })
    const ps = await e.db.select().from(posiciones).where(eq(posiciones.jornadaId, s.jornada.id)).orderBy(asc(posiciones.ts))
    expect(ps.map((p) => [p.ts.getTime(), p.lat, p.bateria, p.dispositivo])).toEqual([
      [t * 1000, -34.601, 55.5, `gps:${id}`],
      [(t + 30) * 1000, -34.602, 55, `gps:${id}`],
      [(t + 60) * 1000, -34.603, 54, `gps:${id}`],
    ])
    expect(ps[0].velocidad).toBeCloseTo(5.14, 2)
    expect(ps[1].velocidad).toBe(0)
    // En el JSON de la Traccar Client nueva la velocidad ya viene en m/s.
    expect(ps[2].velocidad).toBe(8)
    expect(ps[0].precision).toBe(8)
  })

  it('sin jornada: queda como la última posición del equipo y no ensucia ninguna jornada', async () => {
    const id = await alta()
    const r = await traccar(deTraccar(IMEI, { ts: Date.now() - 5000, lat: -34.67, lng: -58.42, bateria: 99 }))
    expect(await r.json()).toMatchObject({ estado: 'sin_jornada' })
    expect(await e.db.$count(posiciones)).toBe(0)
    const lista = (await pedir<RespuestaRastreadores>('/api/rastreo/rastreadores')).json
    const g = lista.rastreadores.find((x) => x.id === id)!
    expect(g.ultima).toMatchObject({ lat: -34.67, lng: -58.42 })
    expect(g.bateria).toBe(99)
    expect(g.metrosDeposito).toBeLessThan(50)
    // Lo de antes de asignarlo tampoco va a la jornada (aunque llegue después, como un lote atrasado).
    await pedir(`/api/rastreo/jornadas/${s.jornada.id}`, 'PUT', { rastreadorId: id })
    const viejo = await traccar(deTraccar(IMEI, { ts: Date.now() - 10 * 60_000, ...A }))
    expect(await viejo.json()).toMatchObject({ estado: 'sin_jornada' })
    expect(await e.db.$count(posiciones)).toBe(0)
  })
})

describe('asignación', () => {
  /** Otro camión en el mismo plan, confirmado. */
  async function otraJornada() {
    const [v] = await e.db.insert(vehiculos).values({ nombre: 'Camión 2', patente: 'CD456EF' }).returning()
    const [j] = await e.db
      .insert(jornadas)
      .values({ planId: s.plan.id, vehiculoId: v.id, color: '#00a8e2', inicioMin: minutoBA() - 60, redondeo: { tipo: 'hora_cercana', toleranciaMin: 10 }, estado: 'confirmada', codigo: '654321' })
      .returning()
    return j
  }

  it('un rastreador en una sola jornada a la vez (y mover lo pasa); una jornada lleva uno solo (cambiarlo deja registro)', async () => {
    const g1 = await alta()
    const g2 = await alta(IMEI2, 'GPS 2')
    const otra = await otraJornada()
    expect((await pedir(`/api/rastreo/jornadas/${s.jornada.id}`, 'PUT', { rastreadorId: g1 })).status).toBe(200)
    // Repetirlo no cambia nada.
    expect((await pedir(`/api/rastreo/jornadas/${s.jornada.id}`, 'PUT', { rastreadorId: g1 })).status).toBe(200)
    const ocupado = await pedir<{ error: string; detalle: { ocupadoEn: { jornadaId: number; vehiculo: string } } }>(`/api/rastreo/jornadas/${otra.id}`, 'PUT', { rastreadorId: g1 })
    expect(ocupado.status).toBe(409)
    expect(ocupado.json.error).toContain('GPS 1 está en el Camión 1')
    expect(ocupado.json.detalle.ocupadoEn).toMatchObject({ jornadaId: s.jornada.id, vehiculo: 'Camión 1' })
    // Lo pasa al otro camión: el primero queda sin rastreador.
    expect((await pedir(`/api/rastreo/jornadas/${otra.id}`, 'PUT', { rastreadorId: g1, mover: true })).status).toBe(200)
    let vigentes = await e.db.select().from(rastreadorAsignaciones).where(and(eq(rastreadorAsignaciones.rastreadorId, g1)))
    expect(vigentes.filter((a) => a.hasta == null).map((a) => a.jornadaId)).toEqual([otra.id])
    expect(vigentes.find((a) => a.jornadaId === s.jornada.id)?.motivoFin).toBe('movido')
    // El otro camión cambia de rastreador: el registro queda.
    expect((await pedir(`/api/rastreo/jornadas/${otra.id}`, 'PUT', { rastreadorId: g2 })).status).toBe(200)
    vigentes = await e.db.select().from(rastreadorAsignaciones).where(eq(rastreadorAsignaciones.jornadaId, otra.id))
    expect(vigentes.map((a) => [a.rastreadorId, a.hasta == null, a.motivoFin])).toEqual(
      expect.arrayContaining([
        [g1, false, 'cambiado'],
        [g2, true, null],
      ]),
    )
    const { json } = await pedir<{ asignaciones: { vehiculo: string; hasta: string | null }[] }>(`/api/rastreo/rastreadores/${g1}/asignaciones`)
    expect(json.asignaciones.map((a) => a.vehiculo)).toEqual(['Camión 2', 'Camión 1'])
    // Sacarlo.
    expect((await pedir(`/api/rastreo/jornadas/${otra.id}`, 'PUT', { rastreadorId: null })).status).toBe(200)
    expect(await e.db.$count(rastreadorAsignaciones, and(eq(rastreadorAsignaciones.jornadaId, otra.id)))).toBe(2)
    // Un rastreador usado no se borra (queda el registro): se da de baja.
    expect((await pedir(`/api/rastreo/rastreadores/${g1}`, 'DELETE')).status).toBe(409)
    expect((await pedir(`/api/rastreo/rastreadores/${g1}`, 'PATCH', { activo: false })).status).toBe(200)
    expect((await pedir(`/api/rastreo/jornadas/${s.jornada.id}`, 'PUT', { rastreadorId: g1 })).status).toBe(409)
    // Planificar lo muestra en el camión (y sube la versión del plan para las otras pestañas).
    const dia = (await pedir<PlanDia>(`/api/planes/${fechaBA()}`)).json
    expect(dia.jornadas.find((j) => j.id === otra.id)?.rastreador ?? null).toBeNull()
    expect(e.eventos.some((x) => x.tipo === 'plan-actualizado')).toBe(true)
  })

  it('se libera solo al terminar la jornada; lo que manda después ya no entra', async () => {
    const id = await alta()
    await pedir(`/api/rastreo/jornadas/${s.jornada.id}`, 'PUT', { rastreadorId: id })
    // Planificar y la hoja de ruta dicen qué rastreador lleva.
    const dia = (await pedir<PlanDia>(`/api/planes/${fechaBA()}`)).json
    expect(dia.jornadas[0].rastreador).toMatchObject({ id, nombre: 'GPS 1' })
    const hoja = (await pedir<HojaJornada>(`/api/planes/${fechaBA()}/jornadas/${s.jornada.id}/hoja?tipo=ruta`)).json
    expect(hoja.jornada.rastreador).toBe('GPS 1')
    expect(hoja.conRastreadores).toBe(true)
    const yo = await ingresar(e)
    expect((await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - 40 * 60_000 })).status).toBe(200)
    expect(await (await traccar(deTraccar(IMEI, { ts: Date.now() - 60_000, ...A, nudos: 10 }))).json()).toMatchObject({ estado: 'guardada' })
    expect((await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: Date.now() })).status).toBe(200)
    // El aviso del bus lo libera (en segundo plano).
    let a = null
    for (let i = 0; i < 50 && !a?.hasta; i++) {
      ;[a] = await e.db.select().from(rastreadorAsignaciones).where(eq(rastreadorAsignaciones.rastreadorId, id))
      if (!a?.hasta) await new Promise((ok) => setTimeout(ok, 20))
    }
    expect(a?.motivoFin).toBe('jornada_terminada')
    const [j] = await e.db.select().from(jornadas).where(eq(jornadas.id, s.jornada.id))
    // Lo de los 5 minutos después del fin todavía es de la jornada; lo de después, no.
    expect(a!.hasta!.getTime()).toBe(j.finReal!.getTime() + 5 * 60_000)
    // (diez minutos después: el reloj del servidor adelanta)
    e.ctx.reloj = () => new Date(j.finReal!.getTime() + 10 * 60_000)
    expect(await (await traccar(deTraccar(IMEI, { ts: j.finReal!.getTime() + 4 * 60_000, ...A }))).json()).toMatchObject({ estado: 'guardada' })
    expect(await (await traccar(deTraccar(IMEI, { ts: j.finReal!.getTime() + 6 * 60_000, ...A }))).json()).toMatchObject({ estado: 'sin_jornada' })
    e.ctx.reloj = undefined
    const lista = (await pedir<RespuestaRastreadores>('/api/rastreo/rastreadores')).json
    expect(lista.rastreadores[0].jornada).toBeNull()
  })

  it('el día que cerró sin que nadie terminara la jornada también lo libera (vigilante); y sólo se asigna el día de la jornada', async () => {
    const id = await alta()
    await asignarRastreador(e.ctx, { jornadaId: s.jornada.id, rastreadorId: id, quien: { usuarioId: null } })
    expect(await liberarVencidas(e.ctx)).toBe(0)
    await e.db.update(planes).set({ fecha: '2026-01-02' }).where(eq(planes.id, s.plan.id))
    expect(await liberarVencidas(e.ctx)).toBe(1)
    const [a] = await e.db.select().from(rastreadorAsignaciones).where(eq(rastreadorAsignaciones.rastreadorId, id))
    expect(a.motivoFin).toBe('dia_cerrado')
    const r = await pedir<{ error: string }>(`/api/rastreo/jornadas/${s.jornada.id}`, 'PUT', { rastreadorId: id })
    expect(r.status).toBe(409)
    expect(r.json.error).toContain('el día de la jornada')
  })
})

describe('el rastreador y el teléfono a la vez', () => {
  it('manda el rastreador; si se calla, cubre el teléfono; y si no manda nada, la alerta', async () => {
    const id = await alta()
    // Se lo asignaron hace media hora (al cargar).
    await asignarRastreador(e.ctx, { jornadaId: s.jornada.id, rastreadorId: id, quien: { usuarioId: null }, desde: new Date(Date.now() - 30 * 60_000) })
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - 25 * 60_000 })
    const ahora = Date.now()
    // Los dos van juntos de A hacia el sur, a 36 km/h: el teléfono cada 5 s, el rastreador cada 30 s, durante 10 min.
    const en = (t: number) => ({ lat: A.lat - ((t - (ahora - 10 * 60_000)) / 1000) * 10 / 110_540, lng: A.lng })
    const tel = []
    for (let t = ahora - 10 * 60_000; t <= ahora; t += 5000) tel.push({ ts: t, ...en(t), velocidad: 10, precision: 8 })
    await yo.post('/api/chofer/posiciones', { posiciones: tel })
    for (let t = ahora - 10 * 60_000 + 2000; t <= ahora; t += 30_000) await traccar(deTraccar(IMEI, { ts: t, ...en(t), nudos: 10 / 0.514444 }))
    const seg = seguimiento(e.ctx)
    let r = (await seg.analizar(s.jornada.id, ahora))!
    expect(r.fuente).toBe('rastreador')
    expect(r.ultimaPosicion?.dispositivo).toBe(`gps:${id}`)
    // Al mapa va lo del rastreador; lo del teléfono, no (no salta entre los dos).
    expect(seg.esPrincipal(s.jornada.id, `gps:${id}`)).toBe(true)
    expect(seg.esPrincipal(s.jornada.id, idDispositivo(hashToken(yo.token)))).toBe(false)
    let est = await estadoVivo(e.db, fechaBA(), new Date(ahora), seg)
    expect(est.jornadas[0].ultimaPosicion?.fuente).toBe('rastreador')
    expect(est.jornadas[0].rastreador).toMatchObject({ id, nombre: 'GPS 1', hasta: null })
    expect(est.jornadas[0].alertas.filter((a) => a.tipo.startsWith('rastreador'))).toEqual([])
    // El rastreador se calla (se quedó sin batería); el teléfono sigue 4 minutos más.
    const despues = []
    for (let t = ahora + 5000; t <= ahora + 4 * 60_000; t += 5000) despues.push({ ts: t, ...en(t), velocidad: 10, precision: 8 })
    // (son "del futuro" para el reloj de la prueba: van directo a la base y al seguimiento, como si hubieran llegado)
    const telefono = idDispositivo(hashToken(yo.token))
    await e.db.insert(posiciones).values(despues.map((p) => ({ jornadaId: s.jornada.id, ts: new Date(p.ts), lat: p.lat, lng: p.lng, velocidad: 10, precision: 8, dispositivo: telefono })))
    seg.posiciones(s.jornada.id, despues.map((p) => ({ ...p, dispositivo: telefono })))
    r = (await seg.analizar(s.jornada.id, ahora + 4 * 60_000 + 1000))!
    expect(r.fuente).toBe('telefono')
    expect(r.estado).toBe('manejando')
    expect(seg.esPrincipal(s.jornada.id, telefono)).toBe(true)
    // Si el rastreador vuelve, vuelve a mandar él.
    expect(seg.esPrincipal(s.jornada.id, `gps:${id}`)).toBe(true)
    // Y la alerta: el rastreador no manda nada (andaba: a los 2,5 min más uno de gracia).
    await e.db.update(rastreadores).set({ ultimaSenal: new Date(ahora) }).where(eq(rastreadores.id, id))
    est = await estadoVivo(e.db, fechaBA(), new Date(ahora + 4 * 60_000 + 1000), seg)
    const alerta = est.jornadas[0].alertas.find((a) => a.tipo === 'rastreador_sin_datos')
    expect(alerta?.texto).toMatch(/El rastreador GPS 1 no manda nada hace 4 min/)
  })

  it('asignado y sin mandar nada: "no mandó nada desde que se lo asignaron"', async () => {
    const id = await alta()
    await asignarRastreador(e.ctx, { jornadaId: s.jornada.id, rastreadorId: id, quien: { usuarioId: null }, desde: new Date(Date.now() - 10 * 60_000) })
    const est = await estadoVivo(e.db, fechaBA(), new Date(), seguimiento(e.ctx))
    // La jornada todavía no se inició en la app (el rastreador se pone al cargar): igual se avisa.
    expect(est.jornadas[0].estado).toBe('confirmada')
    expect(est.jornadas[0].alertas.map((a) => a.tipo)).toContain('rastreador_sin_datos')
    expect(est.jornadas[0].alertas.find((a) => a.tipo === 'rastreador_sin_datos')!.texto).toContain('no mandó nada desde que se lo asignaron')
  })
})
