/**
 * Usuarios desde la consola:
 *   npm run users -- listar
 *   npm run users -- crear <usuario> "<Nombre>" <admin|analista|monitor>   (imprime la contraseña)
 *   npm run users -- contrasena <usuario>                                  (genera una nueva y cierra sus sesiones)
 *   printf '%s' '<clave>' | npm run users -- fijar <usuario>               (la que eligió la persona; cierra sus sesiones)
 *   npm run users -- desactivar <usuario>
 * Con la base embebida (PGlite) el servidor tiene que estar frenado.
 */
import { eq } from 'drizzle-orm'
import { contrasenaAlAzar, crearUsuario } from '../auth'
import { loadConfig } from '../config'
import { acquireDataLock } from '../datalock'
import { openDatabase } from '../db/client'
import { sesiones, usuarios, type Rol } from '../db/schema'
import { loadDotEnv } from '../env'
import { hashPassword } from '../passwords'
import path from 'node:path'

loadDotEnv()
const config = loadConfig()
const lock = config.databaseUrl ? null : acquireDataLock(config.dataDir)
const { db, close } = await openDatabase({ databaseUrl: config.databaseUrl, pgliteDir: config.databaseUrl ? null : path.join(config.dataDir, 'pglite') })
const [cmd, ...args] = process.argv.slice(2)
try {
  if (cmd === 'listar' || !cmd) {
    for (const u of await db.select().from(usuarios)) console.log(`${u.usuario.padEnd(14)} ${u.rol.padEnd(9)} ${u.activo ? 'activo' : 'INACTIVO'}  ${u.nombre}`)
  } else if (cmd === 'crear') {
    const [usuario, nombre, rol] = args
    if (!usuario || !nombre || !['admin', 'analista', 'monitor'].includes(rol)) throw new Error('Uso: crear <usuario> "<Nombre>" <admin|analista|monitor>')
    const contrasena = contrasenaAlAzar()
    await crearUsuario(db, { usuario, nombre, rol: rol as Rol, contrasena })
    console.log(`Creado ${usuario} (${rol}). Contraseña: ${contrasena}`)
  } else if (cmd === 'contrasena') {
    const contrasena = contrasenaAlAzar()
    const r = await db.update(usuarios).set({ hash: await hashPassword(contrasena) }).where(eq(usuarios.usuario, args[0] ?? '')).returning()
    if (!r.length) throw new Error(`No existe ${args[0]}`)
    // Es lo que se usa cuando se sospecha que le robaron la cuenta: las sesiones abiertas se cierran todas.
    await db.delete(sesiones).where(eq(sesiones.usuarioId, r[0].id))
    console.log(`Nueva contraseña de ${args[0]}: ${contrasena} (se cerraron sus sesiones abiertas)`)
  } else if (cmd === 'fijar') {
    // La que eligió la persona. Llega por la entrada estándar y no como argumento (así no queda en el historial ni
    // en la lista de procesos), con la misma regla que el cambio desde la app, que también cierra las otras sesiones.
    process.stdin.setEncoding('utf8')
    let contrasena = ''
    for await (const parte of process.stdin) contrasena += parte
    contrasena = contrasena.replace(/\r?\n$/, '')
    if (contrasena.length < 8 || contrasena.length > 200) throw new Error('La contraseña tiene que tener entre 8 y 200 caracteres (la misma regla que en la app).')
    const r = await db.update(usuarios).set({ hash: await hashPassword(contrasena) }).where(eq(usuarios.usuario, args[0] ?? '')).returning()
    if (!r.length) throw new Error(`No existe ${args[0]}`)
    await db.delete(sesiones).where(eq(sesiones.usuarioId, r[0].id))
    console.log(`Contraseña de ${args[0]} cambiada (se cerraron sus sesiones abiertas).`)
  } else if (cmd === 'desactivar') {
    const r = await db.update(usuarios).set({ activo: false }).where(eq(usuarios.usuario, args[0] ?? '')).returning()
    if (!r.length) throw new Error(`No existe ${args[0]}`)
    console.log(`Desactivado ${args[0]}`)
  } else throw new Error(`No conozco el comando "${cmd}"`)
} catch (err) {
  console.error((err as Error).message)
  process.exitCode = 1
} finally {
  await close()
  lock?.release()
}
