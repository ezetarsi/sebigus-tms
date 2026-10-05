/**
 * Hash de contraseñas con scrypt (node:crypto).
 * Formato: scrypt$N$r$p$salt_b64$hash_b64 — los parámetros viajan en el hash, así que
 * se pueden subir en el futuro sin romper los existentes.
 */
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'

const N = 2 ** 15
const R = 8
const P = 1
const KEYLEN = 64
const SALT_BYTES = 16

function scryptAsync(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)))
  })
}

/** Memoria máxima que necesita scrypt con estos parámetros (+ margen). */
function maxmemFor(n: number, r: number): number {
  return 128 * n * r * 2 + 1024 * 1024
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES)
  const key = await scryptAsync(password, salt, KEYLEN, { N, r: R, p: P, maxmem: maxmemFor(N, R) })
  return ['scrypt', N, R, P, salt.toString('base64'), key.toString('base64')].join('$')
}

/** Verifica en tiempo constante. Hash mal formado → false. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const n = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  if (![n, r, p].every((x) => Number.isInteger(x) && x > 0) || n > 2 ** 20 || r > 32 || p > 16) return false
  const salt = Buffer.from(parts[4], 'base64')
  const expected = Buffer.from(parts[5], 'base64')
  if (!salt.length || !expected.length) return false
  try {
    const key = await scryptAsync(password, salt, expected.length, { N: n, r, p, maxmem: maxmemFor(n, r) })
    return key.length === expected.length && timingSafeEqual(key, expected)
  } catch {
    return false
  }
}

let dummyHash: Promise<string> | null = null

/**
 * Hash de relleno para cuando el usuario no existe: verificamos igual contra algo para que el
 * tiempo de respuesta no revele qué usuarios existen.
 */
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(18).toString('base64'))
  return dummyHash
}
