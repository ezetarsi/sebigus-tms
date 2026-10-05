/**
 * Un solo proceso por carpeta de datos. PGlite (PostgreSQL embebido) no admite dos procesos sobre
 * la misma carpeta: se corrompería. Se deja DATA_DIR/servidor.pid; si ese proceso sigue vivo, no
 * arrancamos (ni el servidor ni los comandos de consola que abren la base embebida).
 */
import fs from 'node:fs'
import path from 'node:path'

export const LOCK_FILENAME = 'servidor.pid'

export class DataLockError extends Error {
  constructor(
    readonly pid: number,
    readonly file: string,
    message: string,
  ) {
    super(message)
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** PID del proceso que tiene tomada la carpeta (si sigue vivo y no somos nosotros), o null. */
export function lockHolder(dataDir: string): number | null {
  const file = path.join(dataDir, LOCK_FILENAME)
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const other = Number.parseInt(raw.trim(), 10)
  if (!Number.isInteger(other) || other <= 0 || other === process.pid) return null
  return isAlive(other) ? other : null
}

export type DataLock = { file: string; release: () => void }

/** Toma la carpeta. Lanza DataLockError si otro proceso vivo la tiene. */
export function acquireDataLock(dataDir: string): DataLock {
  fs.mkdirSync(dataDir, { recursive: true })
  const file = path.join(dataDir, LOCK_FILENAME)
  const other = lockHolder(dataDir)
  if (other !== null) {
    throw new DataLockError(
      other,
      file,
      `Ya hay otro proceso usando ${dataDir} (PID ${other}). ` +
        `Con la base embebida (sin DATABASE_URL) solo puede haber uno a la vez: frená el servidor primero ` +
        `o usá otra carpeta con DATA_DIR. Si estás seguro de que no hay ninguno corriendo, borrá ${file}.`,
    )
  }
  fs.writeFileSync(file, String(process.pid))
  let released = false
  return {
    file,
    release: () => {
      if (released) return
      released = true
      try {
        if (fs.readFileSync(file, 'utf8').trim() === String(process.pid)) fs.rmSync(file, { force: true })
      } catch {
        /* ya no está */
      }
    },
  }
}
