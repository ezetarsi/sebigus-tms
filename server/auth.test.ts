/**
 * Ingreso: el freno de la fuerza bruta (también con pedidos en paralelo), el código del chofer que
 * vence con el día del plan y el cambio de contraseña que cierra las otras sesiones.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Hono } from 'hono'
import { crearApp } from './app'
import { crearUsuario, FRENO, FRENO_GLOBAL_CODIGOS, reiniciarFrenos } from './auth'
import { Bus } from './bus'
import { loadConfig } from './config'
import type { AppEnv, Contexto } from './contexto'
import { openDatabase, type Database } from './db/client'
import { eq } from 'drizzle-orm'
import { depositos, dispositivos, jornadas, planes, transportistas, vehiculos } from './db/schema'
import { MotorDistancia } from './geo/motores'
import { silentLogger } from './log'
import { OdooApagado } from './odoo/snapshot'

const HOY = '2026-10-05'
let database: Database
let app: Hono<AppEnv>

const json = { 'content-type': 'application/json' }

async function ingresar(usuario: string, contrasena: string, ip: string) {
  return app.request('/api/auth/ingresar', { method: 'POST', headers: { ...json, 'x-real-ip': ip }, body: JSON.stringify({ usuario, contrasena }) })
}
async function cookieDe(usuario: string, contrasena: string, ip = '10.0.0.1') {
  const r = await ingresar(usuario, contrasena, ip)
  expect(r.status).toBe(200)
  return r.headers.get('set-cookie')!.split(';')[0]
}
const cuenta = (rs: Response[]) => rs.reduce<Record<number, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {})

beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  const ctx: Contexto = {
    database,
    config: loadConfig({ DATA_DIR: 'data/test-auth', ODOO_MODO: 'apagado' }),
    log: silentLogger,
    bus: new Bus(),
    odoo: new OdooApagado(),
    geocodificador: { geocodificar: async () => null },
    motor: new MotorDistancia(),
    // Mediodía del 5/10 en Buenos Aires.
    ahora: () => new Date('2026-10-05T15:00:00Z'),
  }
  app = crearApp(ctx)
  const db = database.db
  await crearUsuario(db, { usuario: 'jefa', nombre: 'Jefa', rol: 'admin', contrasena: 'clave-correcta' })
  await crearUsuario(db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-ana' })

  const [dep] = await db.insert(depositos).values({ nombre: 'PLS', lat: -34.67, lng: -58.42, principal: true }).returning()
  const [t] = await db.insert(transportistas).values({ nombre: 'T', reparte: true }).returning()
  const [v] = await db.insert(vehiculos).values({ nombre: 'Camión', transportistaId: t.id }).returning()
  const base = { vehiculoId: v.id, color: '#df1484', inicioMin: 420, cargaMin: 45, pagasMin: 480, finModo: 'ultima_entrega' as const, costoServicio: 1, costoHoraExtra: 1, redondeo: { tipo: 'exacto' as const }, costoRegresoOperario: 0 }
  for (const [fecha, codigo, estado] of [
    ['2026-06-01', '482913', 'confirmada'], // un plan de junio que nunca se terminó
    ['2026-10-04', '111111', 'en_curso'], // ayer, sin "terminé"
    [HOY, '222222', 'confirmada'],
    ['2026-10-06', '333333', 'confirmada'], // mañana, ya confirmado
    ['2026-10-07', '444444', 'confirmada'], // pasado mañana: todavía no
  ] as const) {
    const [p] = await db.insert(planes).values({ fecha, depositoId: dep.id, estado: 'confirmado' }).returning()
    await db.insert(jornadas).values({ ...base, planId: p.id, estado, codigo })
  }
  // Otra jornada de hoy, en curso: dos teléfonos en la misma jornada.
  const [hoy] = await db.select().from(planes).where(eq(planes.fecha, HOY))
  const [v2] = await db.insert(vehiculos).values({ nombre: 'Balancín', transportistaId: t.id }).returning()
  await db.insert(jornadas).values({ ...base, vehiculoId: v2.id, planId: hoy.id, estado: 'en_curso', codigo: '555555' })
})

afterAll(async () => {
  await database.close()
})

describe('freno de la fuerza bruta', () => {
  it('una ráfaga en paralelo no pasa de 10 intentos: la contraseña correcta del final no entra', async () => {
    const ip = '1.2.3.4'
    const pedidos = Array.from({ length: 40 }, (_, i) => ingresar('jefa', i === 39 ? 'clave-correcta' : `mala-${i}`, ip))
    const rs = await Promise.all(pedidos)
    const n = cuenta(rs)
    expect(n[401]).toBe(FRENO.maximo)
    expect(n[429]).toBe(40 - FRENO.maximo)
    expect(rs[39].status).toBe(429)
    // Otra IP no queda frenada por esa.
    expect((await ingresar('jefa', 'clave-correcta', '5.6.7.8')).status).toBe(200)
  })

  it('X-Forwarded-For (lo escribe el cliente) no sirve para cambiar de IP en cada intento', async () => {
    const rs: Response[] = []
    for (let i = 0; i < 15; i++) {
      rs.push(
        await app.request('/api/auth/ingresar', {
          method: 'POST',
          headers: { ...json, 'x-forwarded-for': `200.0.0.${i}` },
          body: JSON.stringify({ usuario: 'jefa', contrasena: `mala-${i}` }),
        }),
      )
    }
    expect(cuenta(rs)[429]).toBe(15 - FRENO.maximo)
  })

  it('los ingresos que salen bien no gastan intentos', async () => {
    for (let i = 0; i < 15; i++) expect((await ingresar('ana', 'clave-de-ana', '7.7.7.7')).status).toBe(200)
  })

  it('códigos de chofer en ráfaga: también 10 y después 429', async () => {
    const rs = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        app.request('/api/chofer/ingresar', { method: 'POST', headers: { ...json, 'x-real-ip': '4.4.4.4' }, body: JSON.stringify({ codigo: String(500000 + i) }) }),
      ),
    )
    const n = cuenta(rs)
    expect(n[404]).toBe(FRENO.maximo)
    expect(n[429]).toBe(60 - FRENO.maximo)
  })
})

describe('código de la jornada del chofer', () => {
  const entrar = (codigo: string) =>
    app.request('/api/chofer/ingresar', { method: 'POST', headers: { ...json, 'x-real-ip': `20.0.0.${codigo.slice(0, 1)}` }, body: JSON.stringify({ codigo, nombre: 'Intruso' }) })

  it('vence al cerrar el día del plan: el de junio y el de ayer ya no sirven', async () => {
    expect((await entrar('482913')).status).toBe(404)
    expect((await entrar('111111')).status).toBe(404)
  })

  it('el de hoy y el de un plan confirmado para mañana sí', async () => {
    expect((await entrar('222222')).status).toBe(200)
    expect((await entrar('333333')).status).toBe(200)
  })

  it('el de pasado mañana todavía no (el código no anda dando vueltas días antes)', async () => {
    expect((await entrar('444444')).status).toBe(404)
  })
})

describe('el nombre del chofer de la jornada', () => {
  it('lo pone el primer teléfono; un segundo teléfono guarda el suyo sin pisarlo', async () => {
    reiniciarFrenos()
    const entrar = (nombre: string, ip: string) =>
      app.request('/api/chofer/ingresar', { method: 'POST', headers: { ...json, 'x-real-ip': ip }, body: JSON.stringify({ codigo: '555555', nombre }) })
    const nombreDeLaJornada = async () => (await database.db.select({ n: jornadas.choferNombre }).from(jornadas).where(eq(jornadas.codigo, '555555')))[0].n
    expect((await entrar('Balancín', '40.0.0.1')).status).toBe(200)
    expect(await nombreDeLaJornada()).toBe('Balancín')
    expect((await entrar('Medidor', '40.0.0.2')).status).toBe(200)
    expect(await nombreDeLaJornada()).toBe('Balancín')
    // Cada teléfono queda con su nombre (logística los ve en En vivo).
    const [j] = await database.db.select({ id: jornadas.id }).from(jornadas).where(eq(jornadas.codigo, '555555'))
    const nombres = (await database.db.select({ n: dispositivos.nombre }).from(dispositivos).where(eq(dispositivos.jornadaId, j.id))).map((d) => d.n).sort()
    expect(nombres).toEqual(['Balancín', 'Medidor'])
    // Si logística desconectó a todos, el próximo que entra pone su nombre.
    await database.db.update(dispositivos).set({ revocado: new Date() }).where(eq(dispositivos.jornadaId, j.id))
    expect((await entrar('Carlos', '40.0.0.3')).status).toBe(200)
    expect(await nombreDeLaJornada()).toBe('Carlos')
  })
})

describe('códigos de chofer desde muchas IPs', () => {
  it('pasado el tope de todos los códigos equivocados juntos, cada IP tiene 3 intentos; el código bueno sigue entrando', async () => {
    reiniciarFrenos()
    const probar = (codigo: string, ip: string) =>
      app.request('/api/chofer/ingresar', { method: 'POST', headers: { ...json, 'x-real-ip': ip }, body: JSON.stringify({ codigo }) })
    // Un chofer se equivoca una vez antes de que empiece el ataque.
    expect((await probar('699999', '33.0.0.1')).status).toBe(404)
    // Una botnet: 2 códigos equivocados por IP, muchas IPs.
    const ips = Math.ceil(FRENO_GLOBAL_CODIGOS.maximo / 2)
    for (let i = 0; i < ips; i++) {
      expect((await probar(String(600000 + 2 * i), `30.0.${i >> 8}.${i & 255}`)).status).toBe(404)
      expect((await probar(String(600001 + 2 * i), `30.0.${i >> 8}.${i & 255}`)).status).toBe(404)
    }
    // Una IP nueva: los 3 primeros equivocados se miran, el cuarto ya no.
    for (let i = 0; i < FRENO_GLOBAL_CODIGOS.porIp; i++) expect((await probar(String(700000 + i), '31.0.0.1')).status).toBe(404)
    expect((await probar('700009', '31.0.0.1')).status).toBe(429)
    // El chofer que pone bien su código entra igual, también el que ya se había equivocado una vez (y otra más ahora).
    expect((await probar('222222', '32.0.0.1')).status).toBe(200)
    expect((await probar('699998', '33.0.0.1')).status).toBe(404)
    expect((await probar('222222', '33.0.0.1')).status).toBe(200)
    // La botnet, con sus 2 fallos por IP, tiene uno más y después nada.
    expect((await probar('611111', '30.0.0.0')).status).toBe(404)
    expect((await probar('222222', '30.0.0.0')).status).toBe(429)
    reiniciarFrenos()
  })
})

describe('cambiar la contraseña', () => {
  it('cierra las otras sesiones de esa persona y deja la actual', async () => {
    await crearUsuario(database.db, { usuario: 'mario', nombre: 'Mario', rol: 'monitor', contrasena: 'clave-de-mario' })
    const a = await cookieDe('mario', 'clave-de-mario', '30.0.0.1')
    const b = await cookieDe('mario', 'clave-de-mario', '30.0.0.2')
    const r = await app.request('/api/auth/contrasena', { method: 'PUT', headers: { ...json, cookie: a }, body: JSON.stringify({ actual: 'clave-de-mario', nueva: 'otra-clave-larga' }) })
    expect(r.status).toBe(200)
    expect((await app.request('/api/auth/yo', { headers: { cookie: b } })).status).toBe(401)
    expect((await app.request('/api/auth/yo', { headers: { cookie: a } })).status).toBe(200)
  })

  it('la contraseña actual no se puede adivinar sin freno con una sesión abierta', async () => {
    await crearUsuario(database.db, { usuario: 'luz', nombre: 'Luz', rol: 'monitor', contrasena: 'clave-de-luz' })
    const cookie = await cookieDe('luz', 'clave-de-luz', '31.0.0.1')
    const cambiar = (actual: string) => app.request('/api/auth/contrasena', { method: 'PUT', headers: { ...json, cookie }, body: JSON.stringify({ actual, nueva: 'otra-clave-larga' }) })
    const rs = await Promise.all(Array.from({ length: 15 }, (_, i) => cambiar(`mala-${i}`)))
    expect(cuenta(rs)[429]).toBe(5)
    expect((await cambiar('clave-de-luz')).status).toBe(429)
  })
})
