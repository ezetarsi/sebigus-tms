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
import { crearDespachador } from './demo/despachador'
import { ModoDemo } from './demo/modo'
import { GeocodificadorEncadenado } from './geo/geocodificador'
import { MotorDistancia, MotorOsrm, OSRM_DEMO } from './geo/motores'
import { repasarAlArrancar } from './geo/ubicar'
import type { MotorRuteo } from './geo/tipos'
import type { Logger } from './log'
import { OdooApagado, OdooSnapshot } from './odoo/snapshot'
import type { OdooTms } from './odoo/tipos'
import { sincronizarYUbicar } from './rutas/sistema'
import { cortarVivo } from './rutas/vivo'
import { Trabajos } from './trabajos'
import { marcarZona } from './zona'
import path from 'node:path'

/** Espera la promesa, pero no más de `ms`. */
function esperar(p: Promise<unknown>, ms: number): Promise<void> {
  let t: NodeJS.Timeout | undefined
  return Promise.race([p.then(() => undefined), new Promise<void>((ok) => (t = setTimeout(ok, Math.max(0, ms))))]).finally(() => clearTimeout(t))
}

/**
 * Cuánto espera el cierre, contado desde que empieza. index.ts sale igual a los 20 s y systemd mata
 * a los 30 (TimeoutStopSec): los pedidos en curso tienen hasta los 15 s y los trabajos en segundo
 * plano hasta los 17; después se cierra la base igual.
 */
export const PLAZOS_CIERRE = { pedidosMs: 15_000, totalMs: 17_000 }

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
    // La dirección la dio Ezequiel (5/10/2026). Georef no tiene la numeración de esa calle en
    // Avellaneda: el punto es el de la calle en OpenStreetMap (Dock Sud, el tramo de Carlos Pellegrini junto a la terminal Exolgan).
    // El portón exacto se ajusta arrastrando el pin en Configuración.
    direccion: 'Carlos Pellegrini 1101, Dock Sud, Avellaneda',
    lat: -34.6383,
    lng: -58.3547,
    principal: true,
  })
  ctx.log.warn('Creé el depósito "Parque Logístico Sur" en Carlos Pellegrini 1101, Dock Sud, con el punto de la calle: ajustá el pin al portón en Configuración.')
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
    trabajos: new Trabajos(log),
  }
  const trabajos = ctx.trabajos!

  const credenciales = await sembrarUsuarios(database.db, config.dataDir)
  if (credenciales) log.info(`👤 Usuarios iniciales creados: las contraseñas están en ${credenciales}`)
  await sembrarDeposito(ctx)

  // Fuera de zona con la zona configurada (la migración que suma la columna lo deja en falso).
  const zona = await marcarZona(database.db)
  if (zona.cambiados) log.info(`Zona de reparto: ${zona.fuera} destinos fuera (${zona.cambiados} recalculados).`)

  // El modo demo (server/demo): su base se abre recién cuando alguien lo prende. El despachador manda a su app lo de
  // las sesiones que lo tienen prendido (y la app del chofer de sus jornadas); lo demás, a la real.
  const demo = new ModoDemo({ real: ctx, dir: path.join(config.dataDir, 'demo') })
  ctx.demo = demo
  await demo.iniciar()

  const app = crearApp(ctx)
  const despachar = crearDespachador(app, demo)
  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve({ fetch: despachar, port: config.port, hostname: config.host }, () => resolve(s))
    s.once('error', reject)
  })

  // Primera lectura de Odoo si la base está vacía; después, cada ODOO_CADA_MIN minutos. Quedan
  // anotadas (con lo que lanzan: ubicar destinos, la historia) para esperarlas al cerrar: si no,
  // terminan contra una base cerrada y la sincronización queda "en curso" para siempre.
  const [{ n }] = (await database.db.select({ n: sql<number>`count(*)::int` }).from(pedidos)) as { n: number }[]
  if (n === 0 && ctx.odoo.modo !== 'apagado') trabajos.lanzar('Primera lectura de Odoo', sincronizarYUbicar(ctx, 'arranque'))
  // Si cambiaron las reglas del geocodificador, corrige en segundo plano los destinos ya ubicados.
  const pararRepaso = repasarAlArrancar(ctx)
  let timer: NodeJS.Timeout | null = null
  if (config.odoo.cadaMin > 0) {
    timer = setInterval(() => trabajos.lanzar('Lectura periódica de Odoo', sincronizarYUbicar(ctx, 'automatica')), config.odoo.cadaMin * 60_000)
  }

  return {
    port: (server.address() as AddressInfo | null)?.port ?? config.port,
    database,
    ctx,
    close: async () => {
      const t0 = Date.now()
      if (timer) clearInterval(timer)
      pararRepaso()
      // 1. No empieza nada nuevo: lo que llegue recibe 503 y los trabajos largos cortan en el próximo paso.
      trabajos.cerrar()
      // 2. Los streams de /api/vivo no terminan solos (son de una pestaña abierta): se cortan ya. La demo cierra lo suyo
      //    (su simulador, sus pedidos y su base) en paralelo, antes que la base real (su identidad se mira en ésta).
      cortarVivo(ctx)
      const cierreDemo = demo.cerrar().catch((err) => log.error('Cerrando la demo', err))
      // 3. Los pedidos en curso terminan (confirmar un plan escribe en Odoo y después guarda los ids):
      //    se esperan sus handlers, aunque el cliente ya se haya ido. Las conexiones que van quedando
      //    libres se cierran enseguida; sólo al vencer el plazo se corta lo que siga abierto.
      const http = server as Server
      const cerrado = new Promise<void>((ok) => http.close(() => ok()))
      const libres = setInterval(() => http.closeIdleConnections?.(), 100)
      const limitePedidos = t0 + PLAZOS_CIERRE.pedidosMs
      const pedidosSinTerminar = await trabajos.esperarPedidos(limitePedidos)
      await esperar(cerrado, limitePedidos - Date.now())
      clearInterval(libres)
      http.closeAllConnections?.()
      if (pedidosSinTerminar) log.warn(`Cierro con ${pedidosSinTerminar} pedido(s) que no terminaron en ${PLAZOS_CIERRE.pedidosMs / 1000} s.`)
      // 4. Los trabajos en segundo plano (y los que lanzaron los pedidos de recién).
      const trabajosSinTerminar = await trabajos.esperarTrabajos(t0 + PLAZOS_CIERRE.totalMs)
      if (trabajosSinTerminar) log.warn(`Cierro con ${trabajosSinTerminar} trabajo(s) en segundo plano sin terminar: siguen en el próximo arranque.`)
      await cierreDemo
      await database.close()
    },
  }
}
