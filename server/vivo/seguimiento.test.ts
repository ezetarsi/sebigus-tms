import { asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crearUsuario } from '../auth'
import { hitos, jornadas, paradas, planes } from '../db/schema'
import { crearEntorno, ingresar, nuevoId, sembrarJornada, type Entorno } from '../chofer/prueba'
import { fechaBA, minutoBA } from '../../shared/tiempo'
import type { EstadoVivo } from '../../shared/chofer'
import { estadoVivo } from './estado'
import { seguimiento } from './seguimiento'

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>

type LL = { lat: number; lng: number }
const DEP = { lat: -34.67, lng: -58.42 }
const A = { lat: -34.6, lng: -58.4 }

/** Puntos cada 4 s yendo de `a` a `b` a `kmh`, empezando en `t0`. */
function tramo(a: LL, b: LL, t0: number, kmh = 40) {
  const d = Math.hypot((b.lat - a.lat) * 110_540, (b.lng - a.lng) * 91_700)
  const n = Math.max(1, Math.round(d / (kmh / 3.6) / 4))
  return Array.from({ length: n }, (_, i) => ({ ts: t0 + (i + 1) * 4000, lat: a.lat + ((b.lat - a.lat) * (i + 1)) / n, lng: a.lng + ((b.lng - a.lng) * (i + 1)) / n, velocidad: kmh / 3.6, precision: 8 }))
}
const quieto = (p: LL, t0: number, min: number) => Array.from({ length: Math.round((min * 60) / 4) }, (_, i) => ({ ts: t0 + (i + 1) * 4000, lat: p.lat, lng: p.lng, velocidad: 0, precision: 8 }))

beforeEach(async () => {
  e = await crearEntorno()
  s = await sembrarJornada(e.db)
  // La jornada es de hoy y la citación fue hace 70 minutos (las posiciones son "de verdad").
  await e.db.update(planes).set({ fecha: fechaBA() }).where(eq(planes.id, s.plan.id))
  await e.db.update(jornadas).set({ inicioMin: minutoBA() - 70 }).where(eq(jornadas.id, s.jornada.id))
  // "Hoy" también para el código del chofer (sólo sirve para las jornadas de hoy o de mañana).
  e.ctx.ahora = () => new Date()
  seguimiento(e.ctx).pausaRuteoMs = 0
})
afterEach(async () => {
  await e.cerrar()
})

describe('seguimiento en vivo (servidor)', () => {
  it('con las posiciones solas: depósito, llegada y salida de la parada, sin señal recuperado, ETA y estado', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - 65 * 60_000 })
    const ahora = Date.now()
    // Lo de hace una hora llega todo junto (estaba sin señal): depósito 15 min, viaje a A, 8 min en A.
    let t = ahora - 65 * 60_000
    const viejos = [...quieto(DEP, t, 15)]
    t = viejos.at(-1)!.ts
    viejos.push(...tramo(DEP, A, t))
    t = viejos.at(-1)!.ts
    viejos.push(...quieto(A, t, 8))
    t = viejos.at(-1)!.ts
    // Y de ahí, en vivo, hacia B.
    const B = { lat: -34.62, lng: -58.45 }
    const vivos = tramo(A, B, ahora - 60_000, 40).filter((p) => p.ts <= ahora)
    for (const p of vivos) p.ts = Math.min(p.ts, ahora)
    await yo.post('/api/chofer/posiciones', { posiciones: viejos })
    await yo.post('/api/chofer/posiciones', { posiciones: vivos })

    const seg = seguimiento(e.ctx)
    await seg.analizar(s.jornada.id, ahora)
    await seg.esperarRutas()
    const r = (await seg.analizar(s.jornada.id, ahora))!

    const claves = (await e.db.select().from(hitos).where(eq(hitos.jornadaId, s.jornada.id)).orderBy(asc(hitos.ts))).map((h) => h.clave)
    expect(claves).toContain('deposito:llegada')
    expect(claves).toContain('deposito:salida:1')
    expect(claves).toContain(`parada:${s.paradas[0].id}:llegada`)
    expect(claves).toContain(`parada:${s.paradas[0].id}:salida`)
    expect(claves.some((c) => c.startsWith('senal:'))).toBe(true)
    const [pa] = await e.db.select().from(paradas).where(eq(paradas.id, s.paradas[0].id))
    expect(pa.llegadaAuto).toBeTruthy()
    expect(pa.salidaAuto).toBeTruthy()
    expect(r.estado).toBe('manejando')
    expect(r.metros).toBeGreaterThan(7000)
    // ETA en vivo de las dos que faltan, con la ruta por las calles ya calculada.
    expect(r.eta?.paradas.map((x) => x.id)).toEqual([s.paradas[1].id, s.paradas[2].id])
    expect(seg.rutaViva(s.jornada.id)?.geometria.length).toBeGreaterThan(1)
    expect(e.eventos.some((x) => x.tipo === 'seguimiento')).toBe(true)
    expect(e.eventos.some((x) => x.tipo === 'ruta-viva')).toBe(true)
    expect(e.eventos.some((x) => x.tipo === 'hito' && (x.datos as { hito: { tipo: string } }).hito.tipo === 'llegada_parada')).toBe(true)

    // Recalcular no duplica nada.
    await seg.analizar(s.jornada.id, ahora)
    expect(await e.db.$count(hitos, eq(hitos.jornadaId, s.jornada.id))).toBe(claves.length)

    // En vivo lo muestra: estado, próxima parada con su ETA y la ruta por las calles.
    const est = await estadoVivo(e.db, fechaBA(), new Date(ahora), seg)
    const j = est.jornadas[0]
    expect(j.seguimiento?.estado).toBe('manejando')
    expect(j.proximaVivo?.id).toBe(s.paradas[1].id)
    expect(j.proximaVivo?.etaVivo).toBeGreaterThan(ahora)
    expect(j.rutaViva?.length).toBeGreaterThan(1)
  })

  it('el latido distingue GPS apagado de sin señal', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - 10 * 60_000 })
    const ahora = Date.now()
    await yo.post('/api/chofer/posiciones', { posiciones: tramo(A, { lat: -34.61, lng: -58.41 }, ahora - 60_000).filter((p) => p.ts <= ahora) })
    const seg = seguimiento(e.ctx)
    // Tres minutos sin posiciones y sin latidos: sin señal.
    expect((await seg.analizar(s.jornada.id, ahora + 3 * 60_000))!.estado).toBe('sin_senal')
    // Pero si el teléfono avisa que el GPS está apagado, es eso.
    const r = await yo.post('/api/chofer/latido', { ts: ahora + 2 * 60_000, bateria: 15, red: '4g', gps: false, primerPlano: true, app: 'android' })
    expect(r.status).toBe(200)
    const res = (await seg.analizar(s.jornada.id, ahora + 3 * 60_000))!
    expect(res.estado).toBe('gps_apagado')
    expect(res.ultimoLatido?.bateria).toBe(15)
    expect(e.eventos.some((x) => x.tipo === 'latido')).toBe(true)
    // Alertas: GPS apagado y batería baja.
    const tipos = e.eventos.filter((x) => x.tipo === 'alerta').map((x) => (x.datos as { tipo: string }).tipo)
    expect(tipos).toEqual(expect.arrayContaining(['gps_apagado', 'bateria_baja']))
  })

  it('ajustes de las geocercas y la calibración del tráfico', async () => {
    await crearUsuario(e.db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-segura-1' })
    const login = await e.app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'ana', contrasena: 'clave-segura-1' }) })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const put = await e.app.request('/api/vivo/ajustes', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ radioDepositoM: 400, velocidadMaximaKmh: 80 }) })
    expect(put.status).toBe(200)
    expect(((await put.json()) as { radioDepositoM: number }).radioDepositoM).toBe(400)
    expect((await e.app.request('/api/vivo/ajustes', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ radioParadaM: 5 }) })).status).toBe(400)
    const tr = (await (await e.app.request('/api/vivo/trafico', { headers: { cookie } })).json()) as { franjas: { factorActual: number }[] }
    expect(tr.franjas.length).toBeGreaterThan(0)
    const est = (await (await e.app.request(`/api/vivo/estado?fecha=${fechaBA()}`, { headers: { cookie } })).json()) as EstadoVivo
    expect(est.jornadas[0]).toHaveProperty('seguimiento')
  })
})
