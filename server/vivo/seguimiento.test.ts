import { asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { crearUsuario } from '../auth'
import { destinos, hitos, jornadas, paradas, planes, posiciones } from '../db/schema'
import { crearEntorno, ingresar, nuevoId, sembrarJornada, type Entorno } from '../chofer/prueba'
import { HUECO_GPS_APAGADO_MS } from '../../shared/seguimiento'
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
    // La ruta por las calles no viaja en el estado de cada 20 s: va aparte (o si se pide).
    expect(j.rutaViva).toBeNull()
    expect((await estadoVivo(e.db, fechaBA(), new Date(ahora), seg, { rutas: true })).jornadas[0].rutaViva?.length).toBeGreaterThan(1)
    await crearUsuario(e.db, { usuario: 'mira', nombre: 'Mira', rol: 'monitor', contrasena: 'clave-segura-1' })
    const login = await e.app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'mira', contrasena: 'clave-segura-1' }) })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const pedir = async (ruta: string) => (await e.app.request(ruta, { headers: { cookie } })).json()
    const estado = (await pedir(`/api/vivo/estado?fecha=${fechaBA()}`)) as EstadoVivo
    expect(estado.jornadas[0].rutaViva).toBeNull()
    const { rutas } = (await pedir(`/api/vivo/rutas?fecha=${fechaBA()}`)) as { rutas: { jornadaId: number; geometria: [number, number][] }[] }
    expect(rutas).toHaveLength(1)
    expect(rutas[0].jornadaId).toBe(s.jornada.id)
    expect(rutas[0].geometria.length).toBeGreaterThan(1)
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

  it('si el latido dice que apagó el GPS, se vuelve a mirar sola en cuanto ya es un hueco (sin esperar al vigilante)', () => {
    const seg = seguimiento(e.ctx)
    const mirar = vi.spyOn(seg, 'programar').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const latido = (gps: boolean) => seg.latido(s.jornada.id, { ts: Date.now(), gps, primerPlano: true, bateria: 80, red: '4g', app: 'android' })
      // Un latido común: se mira una vez y nada más.
      latido(true)
      vi.advanceTimersByTime(seg.esperaGpsApagadoMs + 1000)
      expect(mirar).toHaveBeenCalledTimes(1)
      // GPS apagado: se mira ahora (todavía no falta nada) y otra vez cuando ya pasó el rato del hueco.
      latido(false)
      expect(mirar).toHaveBeenCalledTimes(2)
      expect(seg.esperaGpsApagadoMs).toBeGreaterThan(HUECO_GPS_APAGADO_MS)
      vi.advanceTimersByTime(seg.esperaGpsApagadoMs - 100)
      expect(mirar).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(200)
      expect(mirar).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
      mirar.mockRestore()
    }
  })

  it('ETA en vivo entre vueltas: suma el regreso al depósito y la carga de la vuelta (con sus bultos)', async () => {
    // C pasa a la vuelta 2; la carga es 45 min + 0,32 por bulto (C lleva 5: 46,6 min).
    await e.db.update(paradas).set({ vuelta: 2, orden: 1 }).where(eq(paradas.id, s.paradas[2].id))
    await e.db.update(jornadas).set({ cargaMinPorBulto: 0.32 }).where(eq(jornadas.id, s.jornada.id))
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - 65 * 60_000 })
    const B = { lat: -34.62, lng: -58.45 }
    // Depósito, A, B y volviendo al depósito (va por la mitad).
    const pts = [...quieto(DEP, 0, 20)]
    pts.push(...tramo(DEP, A, pts.at(-1)!.ts))
    pts.push(...quieto(A, pts.at(-1)!.ts, 8))
    pts.push(...tramo(A, B, pts.at(-1)!.ts))
    pts.push(...quieto(B, pts.at(-1)!.ts, 6))
    pts.push(...tramo(B, { lat: (B.lat + DEP.lat) / 2, lng: (B.lng + DEP.lng) / 2 }, pts.at(-1)!.ts))
    const ahora = Date.now()
    const corrimiento = ahora - 2000 - pts.at(-1)!.ts
    for (const p of pts) p.ts += corrimiento
    await yo.post('/api/chofer/posiciones', { posiciones: pts })
    for (const p of s.paradas.slice(0, 2)) await e.db.update(paradas).set({ estado: 'entregada', salidaReal: new Date(ahora - 30 * 60_000) }).where(eq(paradas.id, p.id))

    const seg = seguimiento(e.ctx)
    await seg.analizar(s.jornada.id, ahora)
    await seg.esperarRutas()
    const r = (await seg.analizar(s.jornada.id, ahora))!
    expect(r.eta?.paradas.map((x) => x.id)).toEqual([s.paradas[2].id])
    // Vuelve (unos minutos), carga 46,6 y recién ahí maneja a C.
    expect((r.eta!.paradas[0].llegada - ahora) / 60_000).toBeGreaterThan(46.6 + 5)
  })

  it('con más de 24 tramos por delante, todos tienen su manejo', async () => {
    // 27 paradas más en una segunda vuelta: 30 paradas y el depósito en el medio.
    const nuevos = await e.db
      .insert(destinos)
      .values(Array.from({ length: 27 }, (_, i) => ({ clave: `dir:x${i}`, nombre: `Cliente X${i}`, direccion: `Calle X ${i}`, lat: -34.55 - (i % 6) * 0.012, lng: -58.38 - Math.floor(i / 6) * 0.015 })))
      .returning()
    const extra = await e.db
      .insert(paradas)
      .values(nuevos.map((d, i) => ({ jornadaId: s.jornada.id, destinoId: d.id, vuelta: 2, orden: i + 1, etaLlegada: 900 + i * 15, etaSalida: 910 + i * 15 })))
      .returning()
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - 65 * 60_000 })
    const ahora = Date.now()
    await yo.post('/api/chofer/posiciones', { posiciones: tramo(DEP, A, ahora - 60_000).filter((p) => p.ts <= ahora) })
    const seg = seguimiento(e.ctx)
    await seg.analizar(s.jornada.id, ahora)
    await seg.esperarRutas()
    const r = (await seg.analizar(s.jornada.id, ahora))!
    const ps = r.eta!.paradas
    expect(ps).toHaveLength(30)
    const vuelta = new Map([...s.paradas.map((p) => [p.id, 1] as const), ...extra.map((p) => [p.id, 2] as const)])
    for (let i = 1; i < ps.length; i++) {
      if (vuelta.get(ps[i].id) !== vuelta.get(ps[i - 1].id)) continue
      // Entre una parada y la siguiente hay manejo (antes, del tramo 25 en adelante valía 0).
      expect(ps[i].llegada - ps[i - 1].salida).toBeGreaterThan(30_000)
    }
  })

  it('alertas con histéresis: un atraso que ronda el umbral no se vuelve a avisar a cada rato', async () => {
    const seg = seguimiento(e.ctx)
    const id = s.jornada.id
    const atraso = (min: number, nivel: 'atencion' | 'grave' = 'atencion') => ({ clave: `${id}:atraso`, jornadaId: id, tipo: 'atraso' as const, nivel, texto: `Va ${min} min atrasado contra el plan`, desde: null })
    const avisos = () => e.eventos.filter((x) => x.tipo === 'alerta' && (x.datos as { tipo: string }).tipo === 'atraso')
    const t0 = Date.now()
    // La ETA da 21, 19, 22, 18, 23… en pasadas seguidas (cada 2 s): se avisa una sola vez.
    const serie = [21, 19, 22, 18, 23, 19, 21, 20, 22]
    serie.forEach((m, i) => seg.publicarAlertas(id, m > 20 ? [atraso(m)] : [], t0 + i * 2000))
    expect(avisos()).toHaveLength(1)
    // Si se agrava, sí se avisa; si vuelve a atención y otra vez a grave enseguida, no.
    seg.publicarAlertas(id, [atraso(50, 'grave')], t0 + 30_000)
    seg.publicarAlertas(id, [atraso(40)], t0 + 32_000)
    seg.publicarAlertas(id, [atraso(50, 'grave')], t0 + 34_000)
    expect(avisos().map((x) => (x.datos as { nivel: string }).nivel)).toEqual(['atencion', 'grave'])
    // Recién después de 5 minutos sin aparecer se da por terminada; si vuelve, se avisa de nuevo.
    seg.publicarAlertas(id, [], t0 + 34_000 + 4 * 60_000)
    seg.publicarAlertas(id, [atraso(25)], t0 + 34_000 + 4.5 * 60_000)
    expect(avisos()).toHaveLength(2)
    seg.publicarAlertas(id, [], t0 + 34_000 + 10 * 60_000)
    seg.publicarAlertas(id, [atraso(25)], t0 + 34_000 + 10.1 * 60_000)
    expect(avisos()).toHaveLength(3)
  })

  it('las alertas que no dicen desde cuándo pasan quedan con la primera vez que se avisaron (también en el estado)', () => {
    const seg = seguimiento(e.ctx)
    const id = s.jornada.id
    const atraso = (min: number) => ({ clave: `${id}:atraso`, jornadaId: id, tipo: 'atraso' as const, nivel: 'atencion' as const, texto: `Va ${min} min atrasado contra el plan`, desde: null })
    const t0 = Date.parse('2026-10-06T13:00:00.000Z')
    seg.publicarAlertas(id, [atraso(25)], t0)
    seg.publicarAlertas(id, [atraso(27)], t0 + 60_000)
    const aviso = e.eventos.find((x) => x.tipo === 'alerta')!.datos as { desde: string }
    expect(aviso.desde).toBe('2026-10-06T13:00:00.000Z')
    expect(seg.conDesde([atraso(28)])[0].desde).toBe('2026-10-06T13:00:00.000Z')
  })

  it('los hitos que terminan y los que se borran (llegaron los puntos de un corte) se avisan por el bus', async () => {
    const yo = await ingresar(e)
    const ahora = Date.now()
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: ahora - 12 * 60_000 })
    const X = { lat: -34.61, lng: -58.41 }
    const antes = tramo(A, X, ahora - 10 * 60_000, 30)
    await yo.post('/api/chofer/posiciones', { posiciones: antes })
    const seg = seguimiento(e.ctx)
    // Hace rato que no manda nada: sin señal, en curso.
    await seg.analizar(s.jornada.id, ahora)
    const hueco = e.eventos.map((x) => x.datos as { hito?: { clave: string; tipo: string; hasta: number | null } }).find((d) => d.hito?.clave.startsWith('hueco:'))?.hito
    expect(hueco).toMatchObject({ tipo: 'sin_senal', hasta: null })
    // Vuelve la señal: llegan juntos los puntos del corte (siguió andando). El hueco no pasó: se borra y se avisa.
    const corte = tramo(X, { lat: -34.64, lng: -58.44 }, antes.at(-1)!.ts, 30).filter((p) => p.ts <= ahora)
    await yo.post('/api/chofer/posiciones', { posiciones: corte })
    const n0 = e.eventos.length
    await seg.analizar(s.jornada.id, ahora)
    const nuevos = e.eventos.slice(n0)
    const borrados = nuevos.filter((x) => x.tipo === 'hitos-borrados').flatMap((x) => (x.datos as { claves: string[] }).claves)
    expect(borrados).toContain(hueco!.clave)
    expect(await e.db.$count(hitos, eq(hitos.clave, hueco!.clave))).toBe(0)
    // Y lo que sí pasó (los puntos llegaron tarde) se avisa como nuevo.
    expect(nuevos.some((x) => x.tipo === 'hito' && (x.datos as { hito: { clave: string } }).hito.clave.startsWith('senal:'))).toBe(true)
  })

  it('un botón que se confirma mientras se leen las paradas no deja la parada vieja en memoria', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - 30 * 60_000 })
    const ahora = Date.now()
    await yo.post('/api/chofer/posiciones', { posiciones: tramo(DEP, A, ahora - 60_000).filter((p) => p.ts <= ahora) })
    const seg = seguimiento(e.ctx)
    // Mientras se leen las paradas, otra conexión confirma "entregada" en A y avisa por el bus.
    const s2 = seg as unknown as { cargarJornada: (id: number) => Promise<unknown> }
    const original = s2.cargarJornada.bind(seg)
    let una = true
    s2.cargarJornada = async (id: number) => {
      const leido = await original(id)
      if (una) {
        una = false
        await e.db.update(paradas).set({ estado: 'entregada', salidaReal: new Date(ahora - 1000) }).where(eq(paradas.id, s.paradas[0].id))
        e.ctx.bus.publicar({ canal: 'vivo', tipo: 'parada', datos: { jornadaId: s.jornada.id } })
      }
      return leido
    }
    await seg.analizar(s.jornada.id, ahora)
    // La próxima pasada ya ve A cerrada (antes quedaba "pendiente" hasta el próximo botón).
    const r = (await seg.analizar(s.jornada.id, ahora))!
    expect(r.eta?.paradas.map((x) => x.id)).toEqual([s.paradas[1].id, s.paradas[2].id])
  })

  it('las posiciones que llegan mientras se leen las de la jornada no se pierden', async () => {
    const yo = await ingresar(e)
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - 30 * 60_000 })
    const ahora = Date.now()
    const antes = tramo(DEP, A, ahora - 120_000).filter((p) => p.ts <= ahora - 60_000)
    await yo.post('/api/chofer/posiciones', { posiciones: antes })
    const seg = seguimiento(e.ctx)
    // El primer análisis arranca a leer y, antes de que termine, avisa un lote que la lectura no vio.
    const corriendo = seg.analizar(s.jornada.id, ahora)
    const [{ dispositivo }] = await e.db.select({ dispositivo: posiciones.dispositivo }).from(posiciones).limit(1)
    const tarde = { ...antes.at(-1)!, ts: ahora - 1000, velocidad: 0, recibido: ahora, dispositivo }
    seg.posiciones(s.jornada.id, [tarde])
    seg.latido(s.jornada.id, { ts: ahora - 500, gps: true, primerPlano: true, bateria: 33, red: '4g', app: 'android' })
    await corriendo
    const r = (await seg.analizar(s.jornada.id, ahora))!
    expect(r.ultimaPosicion?.ts).toBe(tarde.ts)
    expect(r.ultimoLatido?.bateria).toBe(33)
  })

  it('dos celulares: el mapa y las alertas siguen al del camión, no al que quedó en el depósito', async () => {
    const camion = await ingresar(e)
    const olvidado = await ingresar(e)
    await camion.post('/api/chofer/iniciar', { id: nuevoId(), ts: Date.now() - 30 * 60_000 })
    const ahora = Date.now()
    // El del camión sale del depósito hacia A; el otro manda desde el depósito cada 30 s (con 15 % de batería).
    await camion.post('/api/chofer/posiciones', { posiciones: [...quieto(DEP, ahora - 20 * 60_000, 5), ...tramo(DEP, A, ahora - 15 * 60_000)].filter((p) => p.ts <= ahora - 5000) })
    await olvidado.post('/api/chofer/posiciones', { posiciones: Array.from({ length: 40 }, (_, i) => ({ ts: ahora - 20 * 60_000 + 7000 + i * 30_000, lat: DEP.lat, lng: DEP.lng, velocidad: 0, precision: 10 })) })
    for (let k = 0; k < 5; k++) {
      await camion.post('/api/chofer/latido', { ts: ahora - 5 * 60_000 + k * 60_000, bateria: 85, red: '4g', gps: true, primerPlano: false, app: 'android' })
      await olvidado.post('/api/chofer/latido', { ts: ahora - 5 * 60_000 + k * 60_000 + 30_000, bateria: 15, red: 'wifi', gps: true, primerPlano: false, app: 'android' })
    }
    const seg = seguimiento(e.ctx)
    const r = (await seg.analizar(s.jornada.id, ahora))!
    expect(r.ultimoLatido?.bateria).toBe(85)
    expect(r.ultimaPosicion!.lat).toBeGreaterThan(DEP.lat + 0.01)
    expect(e.eventos.some((x) => x.tipo === 'alerta' && (x.datos as { tipo: string }).tipo === 'bateria_baja')).toBe(false)
    // Desde que se sabe cuál es el del camión, lo del otro no mueve el marcador ni la batería del mapa.
    const antes = e.eventos.length
    await olvidado.post('/api/chofer/posiciones', { posiciones: [{ ts: ahora - 1000, lat: DEP.lat, lng: DEP.lng, velocidad: 0, precision: 10 }] })
    await olvidado.post('/api/chofer/latido', { ts: ahora - 900, bateria: 14, red: 'wifi', gps: true, primerPlano: false, app: 'android' })
    expect(e.eventos.slice(antes).some((x) => x.tipo === 'posicion' || x.tipo === 'latido')).toBe(false)
    await camion.post('/api/chofer/posiciones', { posiciones: [{ ts: ahora - 500, lat: A.lat, lng: A.lng, velocidad: 0, precision: 8 }] })
    expect(e.eventos.slice(antes).some((x) => x.tipo === 'posicion')).toBe(true)
    // El mismo segundo desde los dos celulares: entran los dos.
    const mismo = { ts: ahora - 200, lat: DEP.lat, lng: DEP.lng, velocidad: 0, precision: 10 }
    expect((await olvidado.post<{ nuevas: number }>('/api/chofer/posiciones', { posiciones: [mismo] })).json.nuevas).toBe(1)
    expect((await camion.post<{ nuevas: number }>('/api/chofer/posiciones', { posiciones: [{ ...mismo, lat: A.lat, lng: A.lng }] })).json.nuevas).toBe(1)
    // En vivo muestra la posición del camión y el recorrido no tiene picos hacia el depósito.
    const est = await estadoVivo(e.db, fechaBA(), new Date(ahora), seg)
    expect(est.jornadas[0].ultimaPosicion!.lat).toBeGreaterThan(DEP.lat + 0.01)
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
