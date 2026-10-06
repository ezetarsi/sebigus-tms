/**
 * La API de costos, flota y configuración de punta a punta (Hono + PGlite en memoria), con un
 * Odoo de mentira (la lectura chica) y un geocodificador que contesta sin internet.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { crearApp } from '../app'
import { crearUsuario } from '../auth'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { AppEnv, Contexto } from '../contexto'
import type { Database } from '../db/client'
import { depositos, jornadas, transportistas, vehiculos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import type { Geocodificador } from '../geo/tipos'
import { silentLogger } from '../log'
import { aplicarLectura } from '../odoo/sincronizar'
import { OdooApagado } from '../odoo/snapshot'
import type { ResumenCostos } from '../../shared/costos'
import { importarHistoria } from '.'
import { estimarRegresos } from './regreso'
import { ultimaLectura } from '../odoo/sincronizar'
import { baseDePrueba, lecturaChica } from './prueba-base'

/** Todo cae en el Obelisco + 0,01° por número de calle: suficiente para medir distancias. */
const geocodificador: Geocodificador = {
  async geocodificar(d) {
    const n = Number(/CALLE (\d+)/.exec(d.texto)?.[1] ?? NaN)
    if (!Number.isFinite(n)) return null
    return { lat: -34.6037 - n * 0.01, lng: -58.3816, fuente: 'georef', precision: 'exacta', dudosa: false }
  },
}

let base: Database
let app: Hono<AppEnv>
let ctx: Contexto
let cookieAdmin = ''
let cookieMonitor = ''

async function pedir(ruta: string, opciones: { metodo?: string; body?: unknown; cookie?: string } = {}) {
  const r = await app.request(ruta, {
    method: opciones.metodo ?? 'GET',
    headers: { 'Content-Type': 'application/json', Cookie: opciones.cookie ?? cookieAdmin },
    body: opciones.body === undefined ? undefined : JSON.stringify(opciones.body),
  })
  return r
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (r: Response): Promise<any> => r.json()

async function ingresar(usuario: string, contrasena: string): Promise<string> {
  const r = await app.request('/api/auth/ingresar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario, contrasena }) })
  expect(r.status).toBe(200)
  return (r.headers.get('set-cookie') ?? '').split(';')[0]
}

beforeAll(async () => {
  base = await baseDePrueba()
  const odoo = new OdooApagado()
  ctx = {
    database: base,
    config: loadConfig({ DATA_DIR: 'data/pruebas', ODOO_MODO: 'apagado' }),
    log: silentLogger,
    bus: new Bus(),
    odoo,
    geocodificador,
    motor: new MotorDistancia(),
  }
  await base.db.insert(depositos).values({ nombre: 'PLS', direccion: '', lat: -34.6037, lng: -58.3816, principal: true })
  await crearUsuario(base.db, { usuario: 'jefa', nombre: 'Jefa', rol: 'admin', contrasena: 'clave-de-prueba-1' })
  await crearUsuario(base.db, { usuario: 'mira', nombre: 'Mira', rol: 'monitor', contrasena: 'clave-de-prueba-2' })
  app = crearApp(ctx)
  cookieAdmin = await ingresar('jefa', 'clave-de-prueba-1')
  cookieMonitor = await ingresar('mira', 'clave-de-prueba-2')
  const l = lecturaChica()
  await aplicarLectura(base.db, l)
  ultimaLectura.set(odoo, l)
  await importarHistoria(ctx)
  await estimarRegresos(ctx)
})

afterAll(async () => {
  await base?.close()
})

describe('costos', () => {
  it('el tablero trae totales, serie, rankings y jornadas', async () => {
    const r = await pedir('/api/costos?desde=2026-09-01&hasta=2026-09-07&por=dia', { cookie: cookieMonitor })
    expect(r.status).toBe(200)
    const d = (await json(r)) as ResumenCostos
    expect(d.totales.jornadas).toBe(3)
    expect(d.totales.total).toBe(1_985_000)
    expect(d.serie).toHaveLength(7)
    expect(d.serie[0]).toMatchObject({ fecha: '2026-09-01', jornadas: 2 })
    expect(d.grupos?.map((g) => g.clave)).toEqual(['2026-09-01', '2026-09-02'])
    expect(d.porTransportista).toHaveLength(1)
    expect(d.porVehiculo).toHaveLength(2)
  })

  it('un período largo trae la curva entera; uno demasiado largo se rechaza con un mensaje claro', async () => {
    const r = await pedir('/api/costos?desde=2024-06-01&hasta=2026-10-05')
    expect(r.status).toBe(200)
    const d = (await json(r)) as ResumenCostos
    expect(d.serie).toHaveLength(857)
    expect(d.serie.find((p) => p.fecha === '2026-09-01')).toMatchObject({ jornadas: 2 })
    expect(d.serie.reduce((s, p) => s + p.total, 0)).toBe(d.totales.total)
    const largo = await pedir('/api/costos?desde=2020-01-01&hasta=2026-10-05')
    expect(largo.status).toBe(400)
    expect((await json(largo)).error).toMatch(/hasta 1100 días/)
  })

  it('estima el regreso al depósito de las jornadas de Odoo con la matriz', async () => {
    const d = (await json(await pedir('/api/costos?desde=2026-09-01&hasta=2026-09-07'))) as ResumenCostos
    const f101 = d.jornadas.find((f) => f.citacion === 'CT/101')!
    // Última vuelta: la parada de "CALLE 3" (0,03° al sur del depósito ≈ 3,3 km × 1,35 de rodeo a 32 km/h ≈ 8,4 min) × tráfico.
    expect(f101.regreso?.fuente).toBe('estimado')
    expect(f101.regreso?.pagado).toBe(true)
    expect(f101.regreso!.min).toBeGreaterThan(8)
    expect(f101.regreso!.min).toBeLessThan(16)
    // Llegó 16:30 con 1,5 h → paga 2 h; sin el regreso (≈ 12 min) la extra baja a ~1,3 h → 1 h: se evita 1 h.
    expect(f101.ahorro.potencial).toBe(true)
    expect(f101.ahorro.extra).toBeCloseTo(60_000, 6)
    expect(d.totales.regreso.jornadasPagadas).toBe(3)
  })

  it('el analista carga lo que se pagó de verdad y un gasto', async () => {
    const j = (await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 101)))[0]
    expect((await pedir(`/api/costos/jornadas/${j.id}`, { metodo: 'PATCH', body: { costoRealExtra: 120_000 }, cookie: cookieMonitor })).status).toBe(403)
    expect((await pedir(`/api/costos/jornadas/${j.id}`, { metodo: 'PATCH', body: { costoRealExtra: 120_000 } })).status).toBe(200)
    expect((await pedir(`/api/costos/jornadas/${j.id}/gastos`, { metodo: 'POST', body: { tipo: 'estacionamiento', importe: 3_000 } })).status).toBe(201)
    const det = await json(await pedir(`/api/costos/jornadas/${j.id}`))
    expect(det.fila.extraFuente).toBe('real')
    expect(det.fila.otros).toBe(3_000)
    expect(det.hojas[0].lineas).toHaveLength(4)
    expect(det.gastos).toHaveLength(1)
    // Volver a leer Odoo no pisa lo que el analista completó y Odoo no tenía.
    await importarHistoria(ctx)
    const otra = await json(await pedir(`/api/costos/jornadas/${j.id}`))
    expect(otra.fila).toMatchObject({ extra: 120_000, extraFuente: 'real' })
    expect(otra.manuales).toEqual(['costoRealExtra'])
  })

  it('lo cargado a mano sigue mandando cuando Odoo lo carga después; vaciarlo se lo devuelve a Odoo', async () => {
    const j = (await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 101)))[0]
    const conExtra = lecturaChica()
    conExtra.citaciones = conExtra.citaciones.map((c) => (c.id === 101 ? { ...c, amount_extra_hours: 80_000 } : c))
    ultimaLectura.set(ctx.odoo, conExtra)
    try {
      await importarHistoria(ctx)
      expect((await json(await pedir(`/api/costos/jornadas/${j.id}`))).fila.extra).toBe(120_000)
      // Guardar de nuevo lo mismo (la pantalla manda todo) no cambia de quién es cada dato.
      await pedir(`/api/costos/jornadas/${j.id}`, { metodo: 'PATCH', body: { costoRealExtra: 120_000, notas: null } })
      expect((await json(await pedir(`/api/costos/jornadas/${j.id}`))).manuales).toEqual(['costoRealExtra'])
      expect((await pedir(`/api/costos/jornadas/${j.id}`, { metodo: 'PATCH', body: { costoRealExtra: null } })).status).toBe(200)
      await importarHistoria(ctx)
      const d = await json(await pedir(`/api/costos/jornadas/${j.id}`))
      expect(d.manuales).toEqual([])
      expect(d.fila).toMatchObject({ extra: 80_000, extraFuente: 'real' })
    } finally {
      ultimaLectura.set(ctx.odoo, lecturaChica())
      await importarHistoria(ctx)
      await base.db.update(jornadas).set({ costoRealExtra: 120_000, manuales: ['costoRealExtra'] }).where(eq(jornadas.id, j.id))
    }
  })

  it('guardar sólo el servicio o la nota en una jornada con la extra en $0 calculada no se queda con la extra', async () => {
    // Una citación con la llegada de las 14:00 por defecto y sin servicio: la extra da $0, pero nadie la cargó.
    const conCitacion = (o: Partial<ReturnType<typeof lecturaChica>['citaciones'][number]>) => {
      const l = lecturaChica()
      l.citaciones.push({ ...l.citaciones[0], id: 106, name: 'CT/106', date: '2026-08-20', transport_id: 2, hour_arrival: 14, extra_hours: null, amount_service: null, amount_extra_hours: null, amount_total: null, observations: 'Entregó todo', ...o })
      return l
    }
    ultimaLectura.set(ctx.odoo, conCitacion({}))
    try {
      await importarHistoria(ctx)
      const [j] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 106))
      const det = await json(await pedir(`/api/costos/jornadas/${j.id}`))
      expect(det.fila).toMatchObject({ extra: 0, extraFuente: 'real' })
      // La pantalla arranca con lo guardado: la extra vacía (el $0 calculado va de pista) y manda sólo lo que se tocó.
      expect(det.cargado).toEqual({ servicio: null, extra: null, fin: null, finDeOdoo: false })
      expect((await pedir(`/api/costos/jornadas/${j.id}`, { metodo: 'PATCH', body: { costoRealServicio: 650_000 } })).status).toBe(200)
      expect((await pedir(`/api/costos/jornadas/${j.id}`, { metodo: 'PATCH', body: { notas: 'Factura 0001-77' } })).status).toBe(200)
      expect((await json(await pedir(`/api/costos/jornadas/${j.id}`))).manuales.sort()).toEqual(['costoRealServicio', 'notas'])
      // Odoo carga después la llegada y la extra: Costos la toma (no queda un $0 "real" que nadie cargó).
      ultimaLectura.set(ctx.odoo, conCitacion({ hour_arrival: 17, extra_hours: 2, amount_extra_hours: 135_228 }))
      await importarHistoria(ctx)
      const d = await json(await pedir(`/api/costos/jornadas/${j.id}`))
      expect(d.fila).toMatchObject({ servicio: 650_000, extra: 135_228, extraFuente: 'real', extraMin: 120, finMin: 17 * 60 })
      expect(d.cargado).toMatchObject({ extra: 135_228, fin: '17:00', finDeOdoo: true })
      expect(d.manuales.sort()).toEqual(['costoRealServicio', 'notas'])
    } finally {
      ultimaLectura.set(ctx.odoo, lecturaChica())
      await base.db.delete(jornadas).where(eq(jornadas.odooCitacionId, 106))
    }
  })

  it('exporta un Excel de verdad y un CSV para el Excel en castellano', async () => {
    const x = await pedir('/api/costos/exportar?desde=2026-09-01&hasta=2026-09-07')
    expect(x.headers.get('content-type')).toContain('spreadsheetml')
    const b = Buffer.from(await x.arrayBuffer())
    expect(b.subarray(0, 4).toString('hex')).toBe('504b0304')
    const bytes = Buffer.from(await (await pedir('/api/costos/exportar?desde=2026-09-01&hasta=2026-09-07&formato=csv')).arrayBuffer())
    // BOM: así el Excel entiende los acentos.
    expect(bytes.subarray(0, 3).toString('hex')).toBe('efbbbf')
    const c = bytes.subarray(3).toString('utf8')
    expect(c.split('\r\n')[0]).toContain('Fecha;Citación;')
    expect(c.split('\r\n')).toHaveLength(5)
  })
})

describe('flota', () => {
  it('lista los transportistas con sus vehículos y su historia', async () => {
    const d = await json(await pedir('/api/flota'))
    expect(d.transportistas).toHaveLength(1)
    const v = d.transportistas[0].vehiculos.find((x: { nombre: string }) => x.nombre === 'Camion Uno')
    expect(v.historia.jornadas).toBe(2)
    expect(v.historia.ultimoServicio.importe).toBe(600_000)
  })

  it('lo que se edita en Flota no lo pisa la sincronización', async () => {
    const [v] = await base.db.select().from(vehiculos).where(eq(vehiculos.odooId, 1))
    const r = await pedir(`/api/flota/vehiculos/${v.id}`, { metodo: 'PATCH', body: { capacidadBultos: 380, costoServicio: 700_000, habilidades: ['Entra a CABA', 'semi'], activo: false } })
    expect(r.status).toBe(200)
    await aplicarLectura(base.db, lecturaChica())
    const [despues] = await base.db.select().from(vehiculos).where(eq(vehiculos.id, v.id))
    expect(despues).toMatchObject({ capacidadBultos: 380, costoServicio: 700_000, habilidades: ['entra_caba', 'semi'], activo: false })
  })

  it('el tipo del vehículo y el teléfono del transportista editados en Flota tampoco los pisa', async () => {
    const [v] = await base.db.select().from(vehiculos).where(eq(vehiculos.odooId, 2))
    // Guardar sin cambiar el tipo (la pantalla lo manda siempre) no lo marca como propio.
    await pedir(`/api/flota/vehiculos/${v.id}`, { metodo: 'PATCH', body: { tipo: v.tipo, color: '#00a8e2' } })
    expect((await base.db.select().from(vehiculos).where(eq(vehiculos.id, v.id)))[0].manuales).not.toContain('tipo')
    expect((await pedir(`/api/flota/vehiculos/${v.id}`, { metodo: 'PATCH', body: { tipo: 'Semi' } })).status).toBe(200)
    const [t] = await base.db.select().from(transportistas).where(eq(transportistas.odooId, 9))
    expect((await pedir(`/api/flota/transportistas/${t.id}`, { metodo: 'PATCH', body: { telefono: '11-5555-0000', email: null, notas: null, activo: true } })).status).toBe(200)
    await aplicarLectura(base.db, lecturaChica())
    expect((await base.db.select().from(vehiculos).where(eq(vehiculos.id, v.id)))[0].tipo).toBe('Semi')
    expect((await base.db.select().from(transportistas).where(eq(transportistas.id, t.id)))[0].telefono).toBe('11-5555-0000')
  })
})

describe('configuración', () => {
  it('mueve el depósito y recalcula los regresos', async () => {
    const [d] = await base.db.select().from(depositos)
    const r = await pedir(`/api/depositos/${d.id}`, { metodo: 'PATCH', body: { direccion: 'Av. Siempreviva 742', lat: -34.65, lng: -58.4 } })
    expect(r.status).toBe(200)
    expect(await estimarRegresos(ctx)).toBeGreaterThanOrEqual(0)
    const [j] = await base.db.select().from(jornadas).where(eq(jornadas.odooCitacionId, 101))
    const reg = j.odoo?.regreso
    expect(reg && reg.deposito).toEqual({ lat: -34.65, lng: -58.4 })
  })

  it('usuarios: sólo el admin; la contraseña al azar se muestra una vez; no se puede quedar sin admin', async () => {
    expect((await pedir('/api/usuarios', { cookie: cookieMonitor })).status).toBe(403)
    const r = await pedir('/api/usuarios', { metodo: 'POST', body: { usuario: 'Nuevo.Analista', nombre: 'Nuevo', rol: 'analista' } })
    expect(r.status).toBe(201)
    const { usuario, contrasena } = await json(r)
    expect(usuario.usuario).toBe('nuevo.analista')
    expect(contrasena).toMatch(/^[a-zA-Z0-9]{12}$/)
    await ingresar('nuevo.analista', contrasena)
    const reset = await json(await pedir(`/api/usuarios/${usuario.id}/contrasena`, { metodo: 'POST' }))
    expect(reset.contrasena).not.toBe(contrasena)
    expect((await pedir(`/api/usuarios/${usuario.id}`, { metodo: 'PATCH', body: { activo: false } })).status).toBe(200)
    const lista = await json(await pedir('/api/usuarios'))
    const yo = lista.find((u: { usuario: string }) => u.usuario === 'jefa')
    expect((await pedir(`/api/usuarios/${yo.id}`, { metodo: 'PATCH', body: { rol: 'analista' } })).status).toBe(400)
  })
})
