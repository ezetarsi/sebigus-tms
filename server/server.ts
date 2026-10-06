/**
 * Arranque: base, servicios, usuarios iniciales, depósito, la app HTTP y la sincronización
 * periódica con Odoo.
 */
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { sql } from 'drizzle-orm'
import { crearApp } from './app'
import { sembrarUsuarios } from './auth'
import { Bus } from './bus'
import type { Config } from './config'
import type { Contexto } from './contexto'
import { openDatabase, type Database } from './db/client'
import { depositos, pedidos } from './db/schema'
import { GeocodificadorEncadenado } from './geo/geocodificador'
import { MotorDistancia, MotorOsrm, OSRM_DEMO } from './geo/motores'
import type { MotorRuteo } from './geo/tipos'
import type { Logger } from './log'
import { OdooApagado, OdooSnapshot } from './odoo/snapshot'
import type { OdooTms } from './odoo/tipos'
import { sincronizarYUbicar } from './rutas/sistema'
import { cortarVivo } from './rutas/vivo'
import { marcarZona } from './zona'
import path from 'node:path'

/** Espera la promesa, pero no más de `ms`. */
function esperar(p: Promise<unknown>, ms: number): Promise<void> {
  let t: NodeJS.Timeout | undefined
  return Promise.race([p.then(() => undefined), new Promise<void>((ok) => (t = setTimeout(ok, ms)))]).finally(() => clearTimeout(t))
}

export type RunningServer = { port: number; database: Database; ctx: Contexto; close: () => Promise<void> }

export async function crearOdoo(config: Config, log: Logger): Promise<OdooTms> {
  if (config.odoo.modo === 'apagado') return new OdooApagado()
  if (config.odoo.modo === 'jsonrpc') {
    // Import diferido: el adaptador JSON-RPC es opcional en desarrollo.
    const { OdooJsonRpc } = await import('./odoo/jsonrpc')
    return new OdooJsonRpc(config, log)
  }
  return new OdooSnapshot(config.odoo.snapshot, log, { pendientesComoHoy: !config.isProduction })
}

export function crearMotor(config: Config, log: Logger): MotorRuteo {
  if (config.osrm.url) return new MotorOsrm(config.osrm.url, log)
  if (config.osrm.demo) return new MotorOsrm(OSRM_DEMO, log, { demo: true })
  return new MotorDistancia()
}

/** Primer arranque: el depósito principal. La ubicación real se corrige en Configuración. */
async function sembrarDeposito(ctx: Contexto) {
  const db = ctx.database.db
  const ya = await db.select({ id: depositos.id }).from(depositos).limit(1)
  if (ya.length) return
  await db.insert(depositos).values({
    nombre: 'Parque Logístico Sur (PLS)',
    direccion: 'Ubicación a confirmar en Configuración',
    lat: -34.6705,
    lng: -58.4195,
    principal: true,
  })
  ctx.log.warn('Creé el depósito "Parque Logístico Sur" con una ubicación PROVISORIA: corregila en Configuración.')
}

export async function startServer({ config, log }: { config: Config; log: Logger }): Promise<RunningServer> {
  const database = await openDatabase({ databaseUrl: config.databaseUrl, pgliteDir: config.databaseUrl ? null : path.join(config.dataDir, 'pglite'), log })
  const ctx: Contexto = {
    database,
    config,
    log,
    bus: new Bus(),
    odoo: await crearOdoo(config, log),
    geocodificador: new GeocodificadorEncadenado(database.db, log, { orden: config.geocoder.orden, nominatimEmail: config.geocoder.nominatimEmail }),
    motor: crearMotor(config, log),
  }

  const credenciales = await sembrarUsuarios(database.db, config.dataDir)
  if (credenciales) log.info(`👤 Usuarios iniciales creados: las contraseñas están en ${credenciales}`)
  await sembrarDeposito(ctx)

  // Fuera de zona con la zona configurada (la migración que suma la columna lo deja en falso).
  const zona = await marcarZona(database.db)
  if (zona.cambiados) log.info(`Zona de reparto: ${zona.fuera} destinos fuera (${zona.cambiados} recalculados).`)

  const app = crearApp(ctx)
  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () => resolve(s))
    s.once('error', reject)
  })

  // Las lecturas de Odoo que lanza el servidor se anotan: al cerrar se esperan antes de cerrar la
  // base (si no, terminan contra una base cerrada y la sincronización queda "en curso" para siempre).
  const trabajos = new Set<Promise<unknown>>()
  const seguir = (p: Promise<unknown>, que: string) => {
    const t = p.catch((err) => log.error(que, err))
    trabajos.add(t)
    void t.finally(() => trabajos.delete(t))
  }

  // Primera lectura de Odoo si la base está vacía; después, cada ODOO_CADA_MIN minutos.
  const [{ n }] = (await database.db.select({ n: sql<number>`count(*)::int` }).from(pedidos)) as { n: number }[]
  if (n === 0 && ctx.odoo.modo !== 'apagado') seguir(sincronizarYUbicar(ctx, 'arranque'), 'Primera lectura de Odoo')
  let timer: NodeJS.Timeout | null = null
  if (config.odoo.cadaMin > 0) {
    timer = setInterval(() => seguir(sincronizarYUbicar(ctx, 'automatica'), 'Lectura periódica de Odoo'), config.odoo.cadaMin * 60_000)
  }

  return {
    port: (server.address() as AddressInfo | null)?.port ?? config.port,
    database,
    ctx,
    close: async () => {
      if (timer) clearInterval(timer)
      // server.close() espera a que terminen todas las conexiones. Los streams de /api/vivo no
      // terminan solos (son de una pestaña abierta): se cortan; las conexiones que van quedando
      // libres se cierran enseguida y lo que siga abierto a los 5 s se corta igual.
      cortarVivo(ctx)
      const http = server as Server
      const cerrado = new Promise<void>((ok) => http.close(() => ok()))
      const libres = setInterval(() => http.closeIdleConnections?.(), 100)
      const corte = setTimeout(() => http.closeAllConnections?.(), 5_000)
      await cerrado
      clearInterval(libres)
      clearTimeout(corte)
      await esperar(Promise.allSettled([...trabajos]), 10_000)
      await database.close()
    },
  }
}
