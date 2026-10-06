/**
 * Un solo proceso por carpeta de datos. PGlite (PostgreSQL embebido) no admite dos procesos sobre
 * la misma carpeta: se corrompería. Se deja DATA_DIR/servidor.pid; si ese proceso sigue vivo, no
 * arrancamos (ni el servidor ni los comandos de consola que abren la base embebida).
 *
 * Después de un corte brusco (la VM se reinicia de golpe) el archivo queda con un PID viejo que en
 * el arranque nuevo puede ser de otro proceso (PostgreSQL, Odoo, nginx…). Por eso, además del PID,
 * se anota la huella del proceso (en Linux: el arranque del sistema y el instante en que arrancó el
 * proceso). Si el PID está vivo pero la huella no coincide, es otro proceso y el archivo se pisa.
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

/** Lo que se le pregunta al sistema operativo (se reemplaza en los tests). */
export type SistemaProcesos = {
  /** ¿Existe un proceso con ese PID? (EPERM = existe, de otro usuario). */
  vivo: (pid: number) => boolean
  /** Huella que identifica a ESE proceso (cambia si el PID se reusa o si se reinició la máquina); null si no se puede saber. */
  huella: (pid: number) => string | null
  /** ¿Ese proceso es un Node? null si no se puede saber (para los archivos viejos, sin huella). */
  esNode: (pid: number) => boolean | null
}

function leer(archivo: string): string | null {
  try {
    return fs.readFileSync(archivo, 'utf8')
  } catch {
    return null
  }
}

export const sistemaReal: SistemaProcesos = {
  vivo(pid) {
    try {
      process.kill(pid, 0)
      return true
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EPERM'
    }
  },
  huella(pid) {
    // Linux: /proc/sys/kernel/random/boot_id cambia en cada arranque; el campo 22 de /proc/<pid>/stat
    // es cuándo arrancó el proceso. En Windows/macOS no hay /proc: null (se confía en el PID).
    const arranque = leer('/proc/sys/kernel/random/boot_id')?.trim()
    const stat = leer(`/proc/${pid}/stat`)
    if (!arranque || !stat) return null
    // El nombre del programa (campo 2) va entre paréntesis y puede tener espacios: se cuenta desde el último ')'.
    const inicio = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    return inicio ? `${arranque}:${inicio}` : null
  },
  esNode(pid) {
    const linea = leer(`/proc/${pid}/cmdline`)
    if (linea == null) return null
    // Los argumentos van separados por \0; el primero es el programa (/opt/tms/node/bin/node).
    return path.posix.basename(linea.split('\0')[0] ?? '').startsWith('node')
  },
}

/** PID del proceso que tiene tomada la carpeta (si sigue vivo, es el mismo proceso y no somos nosotros), o null. */
export function lockHolder(dataDir: string, sistema: SistemaProcesos = sistemaReal): number | null {
  const raw = leer(path.join(dataDir, LOCK_FILENAME))
  if (raw == null) return null
  const [pidTexto, huellaGuardada] = raw.split('\n').map((s) => s.trim())
  const other = Number.parseInt(pidTexto, 10)
  if (!Number.isInteger(other) || other <= 0 || other === process.pid) return null
  if (!sistema.vivo(other)) return null
  if (huellaGuardada) {
    const actual = sistema.huella(other)
    // Mismo PID, otro proceso (se reusó o la máquina se reinició): el archivo quedó de un corte.
    if (actual !== null && actual !== huellaGuardada) return null
  } else if (sistema.esNode(other) === false) {
    // Archivo de una versión anterior (sin huella): si ese PID ni siquiera es un Node, no es el TMS.
    return null
  }
  return other
}

export type DataLock = { file: string; release: () => void }

/** Toma la carpeta. Lanza DataLockError si otro proceso vivo la tiene. */
export function acquireDataLock(dataDir: string, sistema: SistemaProcesos = sistemaReal): DataLock {
  fs.mkdirSync(dataDir, { recursive: true })
  const file = path.join(dataDir, LOCK_FILENAME)
  const other = lockHolder(dataDir, sistema)
  if (other !== null) {
    throw new DataLockError(
      other,
      file,
      `Ya hay otro proceso usando ${dataDir} (PID ${other}). ` +
        `Con la base embebida (sin DATABASE_URL) solo puede haber uno a la vez: frená el servidor primero ` +
        `o usá otra carpeta con DATA_DIR. Si estás seguro de que no hay ninguno corriendo, borrá ${file}.`,
    )
  }
  const huella = sistema.huella(process.pid)
  fs.writeFileSync(file, huella ? `${process.pid}\n${huella}\n` : String(process.pid))
  let released = false
  return {
    file,
    release: () => {
      if (released) return
      released = true
      try {
        if (fs.readFileSync(file, 'utf8').split('\n')[0].trim() === String(process.pid)) fs.rmSync(file, { force: true })
      } catch {
        /* ya no está */
      }
    },
  }
}
