/**
 * El modo demo de punta a punta, con el servidor armado como en server.ts (la app real, el despachador y la demo en
 * memoria): aislamiento por persona, el canal interno que no se puede falsificar, la app del chofer por el código y el
 * token, "Día completo", el simulador y el reinicio.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { crearApp } from '../app'
import { crearUsuario, hashToken, PREFIJO_TOKEN_DEMO } from '../auth'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { Contexto } from '../contexto'
import { openDatabase } from '../db/client'
import { depositos, fotosParadas, jornadas, paradas, pedidos, planes, posiciones, rastreadorAsignaciones, rastreadores, sesiones, transportistas, vehiculos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import { consoleLogger, silentLogger } from '../log'
import { OdooApagado } from '../odoo/snapshot'
import { guardarParametros } from '../parametros'
import { Trabajos } from '../trabajos'
import { fechaBA } from '../../shared/tiempo'
import { crearDespachador } from './despachador'
import { CanalInterno, HEADER_IDENTIDAD, ModoDemo } from './modo'

type Pedido = { metodo?: string; cookie?: string; cuerpo?: unknown; headers?: Record<string, string> }

async function crearServidor() {
  const archivosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-demo-'))
  const database = await openDatabase({ pgliteDir: null })
  const db = database.db
  const config = loadConfig({ ODOO_MODO: 'apagado', ARCHIVOS_DIR: archivosDir })
  const log = process.env.DEPURAR ? consoleLogger : silentLogger
  const ctx: Contexto = { database, config, log, bus: new Bus(), odoo: new OdooApagado(), geocodificador: { geocodificar: async () => null }, motor: new MotorDistancia(), trabajos: new Trabajos(log) }
  await db.insert(depositos).values({ nombre: 'PLS', direccion: 'Carlos Pellegrini 1101, Dock Sud', lat: -34.6383, lng: -58.3547, principal: true })
  // El optimizador, cortito (la demo copia los parámetros de lo real).
  await guardarParametros(db, { optimizarMs: 700 }, null)
  await crearUsuario(db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba-1' })
  await crearUsuario(db, { usuario: 'beto', nombre: 'Beto', rol: 'analista', contrasena: 'clave-de-prueba-2' })
  await crearUsuario(db, { usuario: 'moni', nombre: 'Moni', rol: 'monitor', contrasena: 'clave-de-prueba-3' })
  // Lo real: un remito pendiente y una jornada confirmada de hoy con su código (de los reales: no empieza con 9).
  await db.insert(pedidos).values({ nombre: 'R-REAL-1', clienteNombre: 'Cliente real', bultos: 7, estado: 'pendiente' })
  const [t] = await db.insert(transportistas).values({ nombre: 'Fletes Reales', reparte: true }).returning()
  const [v] = await db.insert(vehiculos).values({ nombre: 'Camión real', transportistaId: t.id }).returning()
  const [plan] = await db.insert(planes).values({ fecha: fechaBA(), estado: 'confirmado' }).returning()
  await db.insert(jornadas).values({ planId: plan.id, vehiculoId: v.id, color: '#df1484', redondeo: { tipo: 'exacto' }, estado: 'confirmada', codigo: '123456' })

  let tReal = Date.now()
  const demo = new ModoDemo({ real: ctx, dir: null, ahoraReal: () => tReal, simuladorSolo: false, revisarCadaMs: 0 })
  ctx.demo = demo
  await demo.iniciar()
  const app = crearApp(ctx)
  const despachar = crearDespachador(app, demo)

  const pedir = async <T = Record<string, unknown>>(ruta: string, p: Pedido = {}) => {
    const headers: Record<string, string> = { ...(p.headers ?? {}) }
    if (p.cookie) headers.cookie = `tms_sesion=${p.cookie}`
    if (p.cuerpo !== undefined) headers['content-type'] = 'application/json'
    const r = await despachar(new Request(`http://localhost${ruta}`, { method: p.metodo ?? (p.cuerpo !== undefined ? 'POST' : 'GET'), headers, body: p.cuerpo === undefined ? undefined : JSON.stringify(p.cuerpo) }))
    const texto = await r.text()
    let json: T | null = null
    try {
      json = JSON.parse(texto) as T
    } catch {
      json = null
    }
    return { status: r.status, json: json as T, headers: r.headers }
  }
  const ingresar = async (usuario: string, contrasena: string) => {
    const r = await despachar(new Request('http://localhost/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario, contrasena }) }))
    expect(r.status).toBe(200)
    return /tms_sesion=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')![1]
  }
  return {
    ctx,
    db,
    demo,
    pedir,
    ingresar,
    avanzar: (ms: number) => (tReal += ms),
    cerrar: async () => {
      await demo.cerrar()
      await database.close()
      fs.rmSync(archivosDir, { recursive: true, force: true })
    },
  }
}

type Servidor = Awaited<ReturnType<typeof crearServidor>>

describe('modo demo', () => {
  let s: Servidor
  let ana: string
  let beto: string
  let moni: string

  beforeAll(async () => {
    s = await crearServidor()
    ana = await s.ingresar('ana', 'clave-de-prueba-1')
    beto = await s.ingresar('beto', 'clave-de-prueba-2')
    moni = await s.ingresar('moni', 'clave-de-prueba-3')
  }, 60_000)

  afterAll(async () => {
    await s?.cerrar()
  })

  it('arranca apagada: nadie la ve, no abre la base y un monitor no la puede prender', async () => {
    const e = await s.pedir('/api/demo/estado', { cookie: ana })
    expect(e.status).toBe(200)
    expect(e.json).toMatchObject({ prendida: false, puede: true })
    expect(s.demo.abierta).toBe(false)
    expect((await s.pedir('/api/demo/estado', { cookie: moni })).json).toMatchObject({ prendida: false, puede: false })
    expect((await s.pedir('/api/demo/prender', { cookie: moni, cuerpo: {} })).status).toBe(403)
    // Sin la demo prendida, los escenarios no corren.
    expect((await s.pedir('/api/demo/escenarios/dia-completo', { cookie: ana, cuerpo: {} })).status).toBe(409)
  })

  it('"Día completo": 25–40 remitos, 3–4 camiones confirmados con código 9xxxxx y 2–3 en viaje, sólo en la demo', async () => {
    const p = await s.pedir('/api/demo/prender', { cookie: ana, cuerpo: {} })
    expect(p.status).toBe(200)
    expect(p.json).toMatchObject({ prendida: true })
    expect(s.demo.abierta).toBe(true)
    // La marca vive en la sesión de la base real.
    const [ses] = await s.db.select({ demo: sesiones.demo }).from(sesiones).where(eq(sesiones.tokenHash, hashToken(ana)))
    expect(ses.demo).toBeInstanceOf(Date)

    const t0 = Date.now()
    const r = await s.pedir<{ resultado: { pedidos: { remitos: number }; dia: { jornadas: { codigo: string }[] }; viaje: { enViaje: number } }; estado: { reloj: { velocidad: number } } }>('/api/demo/escenarios/dia-completo', { cookie: ana, cuerpo: {} })
    expect(r.status).toBe(200)
    expect(Date.now() - t0).toBeLessThan(15_000)
    const res = r.json.resultado
    expect(res.pedidos.remitos).toBeGreaterThanOrEqual(25)
    expect(res.pedidos.remitos).toBeLessThanOrEqual(40)
    expect(res.dia.jornadas.length).toBeGreaterThanOrEqual(3)
    expect(res.dia.jornadas.length).toBeLessThanOrEqual(4)
    for (const j of res.dia.jornadas) expect(j.codigo).toMatch(/^9\d{5}$/)
    expect(res.viaje.enViaje).toBeGreaterThanOrEqual(2)
    // Salen los citados a las 7:00: con un día que pide 4 camiones, pueden ser los 4.
    expect(res.viaje.enViaje).toBeLessThanOrEqual(res.dia.jornadas.length)
    expect(r.json.estado.reloj.velocidad).toBe(5)
    // De fondo arma la historia (los 10 días hábiles anteriores, para Costos): se la espera para seguir sin carreras.
    expect(r.json.estado).toHaveProperty('historia')
    await s.demo.esperarHistoria()

    const base = s.demo.baseAbierta!
    const dbDemo = base.ctx.database.db
    const enCurso = await dbDemo.select({ id: jornadas.id }).from(jornadas).where(eq(jornadas.estado, 'en_curso'))
    expect(enCurso.length).toBeGreaterThanOrEqual(2)
    const [{ n: puntos }] = await dbDemo.select({ n: sql<number>`count(*)::int` }).from(posiciones)
    expect(puntos).toBeGreaterThan(100)
    // A media mañana ya entregaron algo.
    const cerradas = await dbDemo.select({ id: paradas.id }).from(paradas).where(inArray(paradas.estado, ['entregada', 'parcial', 'no_entregada']))
    expect(cerradas.length).toBeGreaterThan(0)
    // Las dos fuentes: tres rastreadores, dos en camiones (desde que cargaron), con sus posiciones de la mañana.
    expect((await dbDemo.select().from(rastreadores)).map((r) => r.nombre).sort()).toEqual(['GPS 1', 'GPS 2', 'GPS 3'])
    const vigentes = await dbDemo.select().from(rastreadorAsignaciones).where(sql`${rastreadorAsignaciones.hasta} is null`)
    expect(vigentes).toHaveLength(2)
    const [{ n: delRastreador }] = await dbDemo.select({ n: sql<number>`count(*)::int` }).from(posiciones).where(sql`${posiciones.dispositivo} like 'gps:%'`)
    expect(delRastreador).toBeGreaterThan(20)
    // Cada entrega lleva la foto de su remito firmado (o, la del guion, el motivo por el que no la tiene): ninguna queda
    // "sin foto" porque la app no la mandó. La foto es un PNG de verdad, en la carpeta de la demo.
    const entregadas = await dbDemo.select({ id: paradas.id, sinFoto: paradas.sinFoto, esperadas: paradas.fotosEsperadas }).from(paradas).where(inArray(paradas.estado, ['entregada', 'parcial']))
    const fotos = await dbDemo.select().from(fotosParadas)
    expect(fotos.length).toBeGreaterThan(0)
    for (const p of entregadas) expect(p.sinFoto?.motivo === 'sin_firma' || p.esperadas > 0).toBe(true)
    expect(entregadas.some((p) => p.sinFoto?.motivo === 'no_informado')).toBe(false)
    const png = fs.readFileSync(path.join(base.ctx.config.archivosDir, fotos.at(-1)!.archivo))
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])

    // Nada de esto pasó en la base real.
    const [{ n: planesReales }] = await s.db.select({ n: sql<number>`count(*)::int` }).from(planes)
    const [{ n: pedidosReales }] = await s.db.select({ n: sql<number>`count(*)::int` }).from(pedidos)
    const [{ n: jornadasReales }] = await s.db.select({ n: sql<number>`count(*)::int` }).from(jornadas)
    const [{ n: posReales }] = await s.db.select({ n: sql<number>`count(*)::int` }).from(posiciones)
    expect({ planesReales, pedidosReales, jornadasReales, posReales }).toEqual({ planesReales: 1, pedidosReales: 1, jornadasReales: 1, posReales: 0 })
    // Y lo real no está en la demo.
    const [real] = await dbDemo.select({ id: pedidos.id }).from(pedidos).where(eq(pedidos.nombre, 'R-REAL-1'))
    expect(real).toBeUndefined()
  }, 150_000)

  it('la historia: 10 días hábiles anteriores, terminados y en Costos, sin tocar lo real', async () => {
    const dbDemo = s.demo.baseAbierta!.ctx.database.db
    const hoy = fechaBA(s.demo.baseAbierta!.reloj.ahora())
    const pasados = await dbDemo.select({ fecha: planes.fecha, estado: planes.estado }).from(planes).where(sql`${planes.fecha} < ${hoy}::date`)
    expect(pasados.length).toBe(10)
    expect(pasados.every((p) => p.estado === 'cerrado')).toBe(true)
    const js = await dbDemo
      .select({ estado: jornadas.estado, real: jornadas.real })
      .from(jornadas)
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .where(sql`${planes.fecha} < ${hoy}::date`)
    expect(js.length).toBeGreaterThanOrEqual(20)
    expect(js.every((j) => j.estado === 'terminada' && j.real)).toBe(true)
    // Las entregas de la historia también tienen la foto del remito (la hoja del día de cada camión).
    const entregadas = await dbDemo
      .select({ id: paradas.id, sinFoto: paradas.sinFoto })
      .from(paradas)
      .innerJoin(jornadas, eq(jornadas.id, paradas.jornadaId))
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .where(and(sql`${planes.fecha} < ${hoy}::date`, inArray(paradas.estado, ['entregada', 'parcial'])))
    const conFoto = new Set((await dbDemo.select({ p: fotosParadas.paradaId }).from(fotosParadas)).map((f) => f.p))
    expect(entregadas.length).toBeGreaterThan(20)
    expect(entregadas.filter((p) => !conFoto.has(p.id) && p.sinFoto?.motivo !== 'sin_firma')).toEqual([])
    const desde = pasados.map((p) => p.fecha).sort()[0]
    const c = await s.pedir<{ totales: { jornadas: number; costo?: number } }>(`/api/costos?desde=${desde}&hasta=${hoy}`, { cookie: ana })
    expect(c.status).toBe(200)
    expect(c.json.totales.jornadas).toBeGreaterThanOrEqual(20)
    // Lo real, igual que antes.
    const [{ n }] = await s.db.select({ n: sql<number>`count(*)::int` }).from(planes)
    expect(n).toBe(1)
  }, 120_000)

  it('aislamiento por persona: Ana ve la demo, Beto lo real; al apagarla Ana vuelve a lo real', async () => {
    const deAna = await s.pedir<{ nombre: string }[]>('/api/pedidos?estados=pendiente,planificado,en_ruta,entregado,no_entregado', { cookie: ana })
    const deBeto = await s.pedir<{ nombre: string }[]>('/api/pedidos?estados=pendiente,planificado,en_ruta,entregado,no_entregado', { cookie: beto })
    expect(deAna.status).toBe(200)
    expect(deBeto.status).toBe(200)
    const nombres = (x: unknown) => JSON.stringify(x)
    expect(nombres(deAna.json)).toContain('RI/9')
    expect(nombres(deAna.json)).not.toContain('R-REAL-1')
    expect(nombres(deBeto.json)).toContain('R-REAL-1')
    expect(nombres(deBeto.json)).not.toContain('RI/9')
    // La sesión y los usuarios siguen siendo los de verdad.
    expect((await s.pedir('/api/auth/yo', { cookie: ana })).json).toMatchObject({ usuario: { usuario: 'ana' } })

    const a = await s.pedir('/api/demo/apagar', { cookie: ana, cuerpo: {} })
    expect(a.json).toMatchObject({ prendida: false })
    expect(nombres((await s.pedir('/api/pedidos?estados=pendiente,planificado,en_ruta,entregado,no_entregado', { cookie: ana })).json)).toContain('R-REAL-1')
    // Vuelve a prenderla: la demo sigue donde estaba.
    await s.pedir('/api/demo/prender', { cookie: ana, cuerpo: {} })
    expect(nombres((await s.pedir('/api/pedidos?estados=pendiente,planificado,en_ruta,entregado,no_entregado', { cookie: ana })).json)).toContain('RI/9')
  })

  it('el canal interno no se puede falsificar', async () => {
    const otro = new CanalInterno()
    const falsa = otro.firmar({ id: 1, usuario: 'ana', nombre: 'Ana', rol: 'admin', tema: 'dark' })
    // Beto (en lo real) mandando la identidad de Ana a mano: sigue en lo real.
    const r1 = await s.pedir('/api/pedidos?estados=pendiente,planificado,en_ruta,entregado,no_entregado', { cookie: beto, headers: { [HEADER_IDENTIDAD]: falsa } })
    expect(JSON.stringify(r1.json)).toContain('R-REAL-1')
    // Sin sesión: la API no lo deja pasar (ni lo manda a la demo).
    expect((await s.pedir('/api/pedidos', { headers: { [HEADER_IDENTIDAD]: falsa } })).status).toBe(401)
    // La app de la demo sólo cree en la identidad firmada por este proceso.
    const app = s.demo.baseAbierta!.app
    expect((await app.request('/api/pedidos', { headers: { [HEADER_IDENTIDAD]: falsa } })).status).toBe(401)
    expect((await app.request('/api/pedidos', { headers: { [HEADER_IDENTIDAD]: '{"id":1,"rol":"admin"}' } })).status).toBe(401)
    expect((await app.request('/api/pedidos', { headers: { [HEADER_IDENTIDAD]: s.demo.canal.firmar({ id: 1, usuario: 'ana', nombre: 'Ana', rol: 'analista', tema: 'dark' }) } })).status).toBe(200)
    // Un chofer de la demo con una identidad de usuario inventada: el despachador la borra.
    expect(otro.leer(falsa)).not.toBeNull()
    expect(s.demo.canal.leer(falsa)).toBeNull()
  })

  it('la app del chofer va a la demo por el código (9xxxxx) y por el token; los códigos reales, a lo real', async () => {
    const dbDemo = s.demo.baseAbierta!.ctx.database.db
    // Una jornada de hoy (las de la historia ya terminaron y sus códigos no sirven).
    const [j] = await dbDemo
      .select({ codigo: jornadas.codigo })
      .from(jornadas)
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .where(and(eq(planes.fecha, fechaBA(s.demo.baseAbierta!.reloj.ahora())), inArray(jornadas.estado, ['confirmada', 'en_curso'])))
    const codigo = j.codigo!
    const r = await s.pedir<{ token: string; jornadaId: number }>('/api/chofer/ingresar', { cuerpo: { codigo, nombre: 'Prueba' } })
    expect(r.status).toBe(200)
    expect(r.json.token.startsWith(PREFIJO_TOKEN_DEMO)).toBe(true)
    const mia = await s.pedir<{ id: number; vehiculo: { nombre: string } }>('/api/chofer/jornada', { headers: { authorization: `Chofer ${r.json.token}` } })
    expect(mia.status).toBe(200)
    expect(mia.json.id).toBe(r.json.jornadaId)
    // La app del chofer de la demo sigue el reloj de la demo (lo pide con su token); la real no tiene eso.
    const reloj = await s.pedir<{ ahora: number; velocidad: number; pausado: boolean }>('/api/chofer/reloj', { headers: { authorization: `Chofer ${r.json.token}` } })
    expect(reloj.status).toBe(200)
    expect(Math.abs(reloj.json.ahora - s.demo.baseAbierta!.reloj.ahoraMs())).toBeLessThan(60_000)
    // El código real entra a lo real (y su token no es de la demo).
    const real = await s.pedir<{ token: string }>('/api/chofer/ingresar', { cuerpo: { codigo: '123456' } })
    expect(real.status).toBe(200)
    expect(real.json.token.startsWith(PREFIJO_TOKEN_DEMO)).toBe(false)
    expect((await s.pedir<{ vehiculo: { nombre: string } }>('/api/chofer/jornada', { headers: { authorization: `Chofer ${real.json.token}` } })).json.vehiculo.nombre).toBe('Camión real')
    // Un código de la demo no existe en lo real, ni uno real en la demo.
    expect((await s.pedir('/api/chofer/ingresar', { cuerpo: { codigo: '987654' } })).status).toBe(404)
  })

  it('el simulador mueve los camiones, entrega y se frena al reiniciar', async () => {
    const base = s.demo.baseAbierta!
    const dbDemo = base.ctx.database.db
    const cuenta = async () => {
      const [{ n: pos }] = await dbDemo.select({ n: sql<number>`count(*)::int` }).from(posiciones)
      const [{ n: cerradas }] = await dbDemo.select({ n: sql<number>`count(*)::int` }).from(paradas).where(inArray(paradas.estado, ['entregada', 'parcial', 'no_entregada']))
      return { pos, cerradas }
    }
    const antes = await cuenta()
    const hora0 = base.reloj.ahoraMs()
    // Una hora y media de demo (x5: 18 minutos de verdad), de a un minuto.
    for (let i = 0; i < 18; i++) {
      s.avanzar(60_000)
      await base.simulador.tick()
    }
    expect(base.reloj.ahoraMs() - hora0).toBeGreaterThanOrEqual(89 * 60_000)
    const despues = await cuenta()
    expect(despues.pos).toBeGreaterThan(antes.pos)
    expect(despues.cerradas).toBeGreaterThan(antes.cerradas)
    // El seguimiento ve a los camiones manejando o en un cliente.
    const r = await s.pedir<{ jornadas: { estado: string; ultimaPosicion: { fuente?: string } | null; rastreador?: { nombre: string } | null }[] }>('/api/vivo/estado', { cookie: ana })
    expect(r.json.jornadas.filter((j) => j.estado === 'en_curso' && j.ultimaPosicion).length).toBeGreaterThanOrEqual(2)
    // Y las dos fuentes: alguno con la posición del rastreador (que el simulador mandó por Traccar u OsmAnd) y otro con la del teléfono.
    expect(r.json.jornadas.some((j) => j.rastreador && j.ultimaPosicion?.fuente === 'rastreador')).toBe(true)
    expect(r.json.jornadas.some((j) => j.ultimaPosicion?.fuente === 'telefono')).toBe(true)
    const [{ n: porHttp }] = await dbDemo.select({ n: sql<number>`count(*)::int` }).from(posiciones).where(sql`${posiciones.dispositivo} like 'gps:%' and ${posiciones.recibido} > ${new Date(hora0 + 60_000)}`)
    expect(porHttp).toBeGreaterThan(5)

    // Reiniciar: el simulador de esa base se frena y la demo vuelve a estar vacía (con el depósito y la flota).
    const sim = base.simulador
    const reinicio = await s.pedir('/api/demo/reiniciar', { cookie: ana, cuerpo: {} })
    expect(reinicio.status).toBe(200)
    expect(sim.andando).toBe(false)
    const nueva = s.demo.baseAbierta!
    expect(nueva).not.toBe(base)
    const db2 = nueva.ctx.database.db
    const [{ n: ped }] = await db2.select({ n: sql<number>`count(*)::int` }).from(pedidos)
    const [{ n: pl }] = await db2.select({ n: sql<number>`count(*)::int` }).from(planes)
    const deps = await db2.select().from(depositos)
    const flota = await db2.select().from(vehiculos).where(and(eq(vehiculos.activo, true), eq(vehiculos.esRetiro, false)))
    expect({ ped, pl }).toEqual({ ped: 0, pl: 0 })
    expect(deps.map((d) => d.nombre)).toEqual(['PLS'])
    expect(flota.length).toBeGreaterThanOrEqual(4)
    expect(nueva.simulador.camiones).toHaveLength(0)
    expect(base.reloj).not.toBe(nueva.reloj)
  }, 150_000)

  it('el reloj: velocidad y pausa', async () => {
    const v = await s.pedir<{ reloj: { velocidad: number; pausado: boolean } }>('/api/demo/reloj', { metodo: 'PUT', cookie: ana, cuerpo: { velocidad: 20 } })
    expect(v.json.reloj.velocidad).toBe(20)
    const p = await s.pedir<{ reloj: { pausado: boolean; pausaManual: boolean } }>('/api/demo/reloj', { metodo: 'PUT', cookie: ana, cuerpo: { pausado: true } })
    expect(p.json.reloj).toMatchObject({ pausado: true, pausaManual: true })
    const h = s.demo.baseAbierta!.reloj.ahoraMs()
    s.avanzar(10 * 60_000)
    expect(s.demo.baseAbierta!.reloj.ahoraMs()).toBe(h)
    expect((await s.pedir('/api/demo/reloj', { metodo: 'PUT', cookie: ana, cuerpo: { velocidad: 3 } })).status).toBe(400)
  })
})
