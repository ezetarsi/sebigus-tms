/**
 * Entorno para los tests de la app del chofer y En vivo: base en memoria (PGlite), la app Hono
 * entera y una jornada sembrada con tres paradas.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { crearApp } from '../app'
import { Bus, type EventoBus } from '../bus'
import { loadConfig } from '../config'
import type { Contexto } from '../contexto'
import { openDatabase } from '../db/client'
import { depositos, destinos, jornadas, paradas, pedidos, planes, transportistas, vehiculos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import { OdooApagado } from '../odoo/snapshot'

export async function crearEntorno() {
  const archivosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-chofer-'))
  const database = await openDatabase({ pgliteDir: null })
  const config = loadConfig({ ARCHIVOS_DIR: archivosDir, ODOO_MODO: 'apagado' })
  const bus = new Bus()
  // "Hoy" es el día del plan sembrado: el código de la jornada vence al cerrar ese día.
  const ahora = () => new Date(a(12 * 60))
  const ctx: Contexto = { database, config, log: silentLogger, bus, odoo: new OdooApagado(), geocodificador: { geocodificar: async () => null }, motor: new MotorDistancia(), ahora }
  const app = crearApp(ctx)
  const eventos: EventoBus[] = []
  bus.escuchar(['*'], (e) => eventos.push(e))
  return {
    ctx,
    app,
    db: database.db,
    eventos,
    archivosDir,
    cerrar: async () => {
      await database.close()
      fs.rmSync(archivosDir, { recursive: true, force: true })
    },
  }
}

export type Entorno = Awaited<ReturnType<typeof crearEntorno>>

export const FECHA = '2026-10-01'

/**
 * Plan del 1/10 con una jornada confirmada (código 123456), citada a las 7:00, 8 h pagas, extra a
 * la hora más cercana con 10 min de tolerancia. Tres paradas: A (2 remitos), B (1), C (1).
 */
export async function sembrarJornada(db: Entorno['db'], opciones: { codigo?: string; finModo?: 'ultima_entrega' | 'deposito' } = {}) {
  const [dep] = await db.insert(depositos).values({ nombre: 'PLS', lat: -34.67, lng: -58.42, principal: true }).returning()
  const [t] = await db.insert(transportistas).values({ nombre: 'Transportes Ejemplo', reparte: true }).returning()
  const [v] = await db.insert(vehiculos).values({ nombre: 'Camión 1', patente: 'AB123CD', transportistaId: t.id }).returning()
  const ds = await db
    .insert(destinos)
    .values([
      { clave: 'dir:a', nombre: 'Juguetería A', direccion: 'Av. A 100', lat: -34.6, lng: -58.4 },
      { clave: 'dir:b', nombre: 'Expreso B', direccion: 'Calle B 200', lat: -34.62, lng: -58.45, esExpreso: true },
      { clave: 'dir:c', nombre: 'Cliente C', direccion: 'Calle C 300', lat: -34.65, lng: -58.5 },
    ])
    .returning()
  const [plan] = await db.insert(planes).values({ fecha: FECHA, depositoId: dep.id, estado: 'confirmado' }).returning()
  const [j] = await db
    .insert(jornadas)
    .values({
      planId: plan.id,
      vehiculoId: v.id,
      color: '#df1484',
      inicioMin: 420,
      cargaMin: 45,
      pagasMin: 480,
      finModo: opciones.finModo ?? 'ultima_entrega',
      costoServicio: 600_000,
      costoHoraExtra: 60_000,
      redondeo: { tipo: 'hora_cercana', toleranciaMin: 10 },
      costoRegresoOperario: 15_000,
      estado: 'confirmada',
      codigo: opciones.codigo ?? '123456',
      plan: {
        jornadaId: 'x',
        vueltas: [{ numero: 1, salida: 465, bultos: 40, kg: 0, paradas: [], regreso: null, sobrecarga: false }],
        inicio: 420,
        fin: 840,
        regresoNoPagoMin: 35,
        pagoMin: 420,
        extraMin: 0,
        extraPagaMin: 0,
        manejoMin: 200,
        atencionMin: 60,
        esperaMin: 0,
        cargaMin: 45,
        metros: 50_000,
        bultos: 40,
        paradas: 3,
        productividad: 0.6,
        costo: { servicio: 600_000, extra: 0, km: 0, regresoOperario: 15_000, total: 615_000 },
        avisos: [],
      },
    })
    .returning()
  const ps = await db
    .insert(paradas)
    .values([
      { jornadaId: j.id, destinoId: ds[0].id, vuelta: 1, orden: 1, etaLlegada: 500, etaSalida: 520 },
      { jornadaId: j.id, destinoId: ds[1].id, vuelta: 1, orden: 2, etaLlegada: 600, etaSalida: 630 },
      { jornadaId: j.id, destinoId: ds[2].id, vuelta: 1, orden: 3, etaLlegada: 800, etaSalida: 840 },
    ])
    .returning()
  const rs = await db
    .insert(pedidos)
    .values([
      { nombre: 'R-001', clienteNombre: 'A', destinoId: ds[0].id, bultos: 10, estado: 'planificado', paradaId: ps[0].id },
      { nombre: 'R-002', clienteNombre: 'A', destinoId: ds[0].id, bultos: 5, estado: 'planificado', paradaId: ps[0].id },
      { nombre: 'R-003', clienteNombre: 'B', destinoId: ds[1].id, bultos: 20, estado: 'planificado', paradaId: ps[1].id },
      { nombre: 'R-004', clienteNombre: 'C', destinoId: ds[2].id, bultos: 5, estado: 'planificado', paradaId: ps[2].id },
    ])
    .returning()
  return { deposito: dep, vehiculo: v, destinos: ds, plan, jornada: j, paradas: ps, pedidos: rs }
}

/** Instante de un minuto del día del plan (Buenos Aires, UTC−3). */
export const a = (min: number) => Date.UTC(2026, 9, 1, 3, 0, 0) + min * 60_000

let n = 0
/** Id de operación como los que genera el teléfono. */
export const nuevoId = () => `op-${Date.now().toString(36)}-${(++n).toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** Entra con el código y devuelve un `fetch` con el token del chofer. */
export async function ingresar(e: Entorno, codigo = '123456') {
  const r = await e.app.request('/api/chofer/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ codigo }) })
  if (r.status !== 200) throw new Error(`ingresar: ${r.status} ${await r.text()}`)
  const { token } = (await r.json()) as { token: string }
  const auth = { authorization: `Chofer ${token}` }
  return {
    token,
    get: async <T = unknown>(ruta: string) => {
      const res = await e.app.request(ruta, { headers: auth })
      return { status: res.status, json: (await res.json()) as T }
    },
    post: async <T = unknown>(ruta: string, cuerpo: unknown) => {
      const res = await e.app.request(ruta, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) })
      return { status: res.status, json: (await res.json()) as T }
    },
    multipart: async <T = unknown>(ruta: string, datos: unknown, foto?: Blob) => {
      const fd = new FormData()
      fd.set('datos', JSON.stringify(datos))
      if (foto) fd.set('foto', foto, 'foto.jpg')
      const res = await e.app.request(ruta, { method: 'POST', headers: auth, body: fd })
      return { status: res.status, json: (await res.json()) as T }
    },
  }
}

/** Una "foto" JPEG mínima (los primeros bytes son los que se revisan). */
export const fotoJpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9])], { type: 'image/jpeg' })
