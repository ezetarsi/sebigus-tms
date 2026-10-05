/**
 * Punto de entrada del servidor: `npm run dev:server` (tsx) o `npm start` (dist-server/index.js).
 */
import { configWarnings, loadConfig } from './config'
import { acquireDataLock, DataLockError, type DataLock } from './datalock'
import { loadDotEnv } from './env'
import { consoleLogger as log } from './log'
import { startServer, type RunningServer } from './server'
import { APP_VERSION } from './version'

loadDotEnv()

let running: RunningServer | null = null
let shuttingDown = false
let lock: DataLock | null = null

async function shutdown(signal: string, code = 0): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  log.info(`${signal} recibido: terminando los trabajos en curso y cerrando…`)
  const force = setTimeout(() => {
    log.error('El cierre tardó demasiado; saliendo igual.')
    lock?.release()
    process.exit(code || 1)
  }, 20_000)
  force.unref()
  try {
    await running?.close()
    log.info('Listo. ¡Hasta luego! 👋')
  } catch (err) {
    log.error('Error al cerrar', err)
    code = code || 1
  }
  lock?.release()
  process.exit(code)
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
// Windows: SIGHUP = se cerró la ventana de la consola (hay ~10 s antes del cierre forzado);
// SIGBREAK = Ctrl+Break. En ambos casos cerramos prolijo (PGlite tiene que cerrar bien su carpeta).
process.on('SIGHUP', () => void shutdown('SIGHUP'))
if (process.platform === 'win32') process.on('SIGBREAK', () => void shutdown('SIGBREAK'))
process.on('unhandledRejection', (reason) => log.error('Promesa rechazada sin manejar', reason))
process.on('uncaughtException', (err) => {
  log.error('Excepción no manejada', err)
  void shutdown('uncaughtException', 1)
})

try {
  const config = loadConfig()
  // Con PostgreSQL de verdad pueden convivir varios procesos; con PGlite, uno solo por carpeta.
  // El lock se toma igual: también protege credenciales-iniciales.txt.
  lock = acquireDataLock(config.dataDir)
  running = await startServer({ config, log })
  const where = `http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${running.port}`
  log.info(`🚚 TMS Sebigus ${APP_VERSION} escuchando en ${where} (${config.isProduction ? 'producción' : 'desarrollo'})`)
  log.info(
    `   Base de datos: ${running.database.engine === 'pglite' ? `PostgreSQL embebido (PGlite) en ${running.database.location}` : `PostgreSQL en ${running.database.location}`}`,
  )
  log.info(`   Odoo: ${running.ctx.odoo.modo}${running.ctx.odoo.escribe && config.odoo.escritura ? ' (escribe)' : ' (sólo lectura)'} · Mapa vial: ${running.ctx.motor.nombre}`)
  if (config.isProduction) log.info(`   Sirviendo el cliente desde ${config.staticDir}`)
  for (const warning of configWarnings(config)) log.warn(warning)
} catch (err) {
  const e = err as NodeJS.ErrnoException
  if (err instanceof DataLockError) log.error(err.message)
  else if (e?.code === 'EADDRINUSE') {
    const key = process.env.NODE_ENV === 'production' ? 'PORT' : 'API_PORT'
    log.error(`El puerto ya está en uso. Probá con otro, por ejemplo ${key}=8800.`)
  } else log.error('No se pudo iniciar el servidor', err)
  lock?.release()
  process.exit(1)
}
