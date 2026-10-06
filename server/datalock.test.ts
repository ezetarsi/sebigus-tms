/**
 * El candado de la carpeta de datos después de un corte brusco: un servidor.pid viejo cuyo PID ahora
 * es de otro proceso no tiene que dejar al TMS sin arrancar para siempre.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireDataLock, DataLockError, LOCK_FILENAME, lockHolder, type SistemaProcesos } from './datalock'

const carpetas: string[] = []
const nueva = () => {
  const c = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-lock-'))
  carpetas.push(c)
  return c
}
afterEach(() => {
  for (const c of carpetas.splice(0)) fs.rmSync(c, { recursive: true, force: true })
})

const OTRO = 812
/** Un sistema de mentira: qué PIDs están vivos, con qué huella y si son Node. */
function sistema(procesos: Record<number, { huella: string | null; node?: boolean | null }>): SistemaProcesos {
  return {
    vivo: (pid) => pid === process.pid || pid in procesos,
    huella: (pid) => (pid === process.pid ? 'arranque-2:9999' : (procesos[pid]?.huella ?? null)),
    esNode: (pid) => procesos[pid]?.node ?? null,
  }
}

describe('candado de la carpeta de datos', () => {
  it('después de reiniciar la VM, el PID viejo es de otro proceso (PostgreSQL): se pisa el archivo y arranca', () => {
    const dir = nueva()
    fs.writeFileSync(path.join(dir, LOCK_FILENAME), `${OTRO}\narranque-1:4321\n`)
    const s = sistema({ [OTRO]: { huella: 'arranque-2:118' } })
    expect(lockHolder(dir, s)).toBeNull()
    const lock = acquireDataLock(dir, s)
    expect(fs.readFileSync(lock.file, 'utf8')).toBe(`${process.pid}\narranque-2:9999\n`)
    lock.release()
    expect(fs.existsSync(lock.file)).toBe(false)
  })

  it('archivo de antes (sin huella) con un PID que no es Node: tampoco frena', () => {
    const dir = nueva()
    fs.writeFileSync(path.join(dir, LOCK_FILENAME), String(OTRO))
    expect(lockHolder(dir, sistema({ [OTRO]: { huella: 'x', node: false } }))).toBeNull()
  })

  it('si el mismo proceso sigue vivo (misma huella), no arranca un segundo', () => {
    const dir = nueva()
    fs.writeFileSync(path.join(dir, LOCK_FILENAME), `${OTRO}\narranque-2:118\n`)
    expect(() => acquireDataLock(dir, sistema({ [OTRO]: { huella: 'arranque-2:118' } }))).toThrow(DataLockError)
  })

  it('donde no se puede saber la huella (Windows), se confía en el PID como antes', () => {
    const dir = nueva()
    fs.writeFileSync(path.join(dir, LOCK_FILENAME), String(OTRO))
    expect(lockHolder(dir, sistema({ [OTRO]: { huella: null, node: null } }))).toBe(OTRO)
    expect(lockHolder(dir, sistema({}))).toBeNull()
  })
})
