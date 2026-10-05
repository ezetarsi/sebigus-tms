/**
 * Conexión a la base: PostgreSQL de verdad (node-postgres) si hay DATABASE_URL; si no, PostgreSQL
 * embebido (PGlite) persistido en DATA_DIR/pglite, o en memoria para los tests.
 *
 * Las migraciones (server/db/migrations, generadas por drizzle-kit) se aplican al abrir con el
 * migrador de Drizzle que corresponde al driver.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { sql, type SQL } from 'drizzle-orm'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import pg from 'pg'
import type { Logger } from '../log'
import * as schema from './schema'

export type Schema = typeof schema
/** Base de datos Drizzle (cualquiera de los dos drivers). */
export type Db = PgDatabase<PgQueryResultHKT, Schema>
/** Una transacción abierta (se usa igual que Db). */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
/** Db o transacción: las funciones que escriben aceptan cualquiera de las dos. */
export type Executor = Db | Tx

export type DbEngine = 'postgresql' | 'pglite'

export type Database = {
  db: Db
  engine: DbEngine
  /** Dónde está: "memoria", la carpeta de PGlite o el host de PostgreSQL (sin usuario ni contraseña). */
  location: string
  close: () => Promise<void>
}

export type OpenOptions = {
  /** postgres://… — si está, se usa PostgreSQL. */
  databaseUrl?: string
  /** Carpeta de PGlite. null = en memoria (tests). */
  pgliteDir: string | null
  log?: Logger
  /** Aplica las migraciones pendientes (por defecto sí). */
  migrate?: boolean
  /** Carpeta de migraciones (por defecto se busca, ver findMigrationsFolder). */
  migrationsFolder?: string
}

/** Clave del advisory lock con el que se serializan migraciones concurrentes en PostgreSQL. */
const MIGRATION_LOCK_KEY = 7_204_117_001

export const MIGRATIONS_TABLE = '__drizzle_migrations'
export const MIGRATIONS_SCHEMA = 'drizzle'

/**
 * Carpeta de migraciones. En desarrollo (tsx) está al lado de este archivo; en el build
 * (dist-server/index.js o dist-server/cli/*.js, bundles de esbuild) `import.meta.url` apunta al
 * bundle, así que se busca hacia arriba `server/db/migrations` (el deploy copia la carpeta server/db/migrations
 * junto a dist-server/). MIGRATIONS_DIR la fuerza.
 */
export function findMigrationsFolder(env: Record<string, string | undefined> = process.env): string {
  const forced = env.MIGRATIONS_DIR?.trim()
  const isFolder = (dir: string) => fs.existsSync(path.join(dir, 'meta', '_journal.json'))
  if (forced) {
    const dir = path.resolve(forced)
    if (!isFolder(dir)) throw new Error(`MIGRATIONS_DIR=${forced} no tiene migraciones (falta meta/_journal.json)`)
    return dir
  }
  const tried: string[] = []
  let dir = path.dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 5; i++) {
    for (const candidate of [path.join(dir, 'migrations'), path.join(dir, 'db', 'migrations'), path.join(dir, 'server', 'db', 'migrations')]) {
      tried.push(candidate)
      if (isFolder(candidate)) return candidate
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  const fromCwd = path.resolve('server', 'db', 'migrations')
  if (isFolder(fromCwd)) return fromCwd
  throw new Error(
    `No encontré la carpeta de migraciones (server/db/migrations). Probé:\n  ${[...tried, fromCwd].join('\n  ')}\n` +
      'Copiala junto al build o indicá dónde está con MIGRATIONS_DIR.',
  )
}

/** Host/base de una URL de PostgreSQL, sin credenciales (para logs y /api/sistema/estado). */
export function describeDatabaseUrl(url: string): string {
  try {
    const u = new URL(url)
    const db = u.pathname.replace(/^\//, '')
    return `${u.hostname}${u.port ? `:${u.port}` : ''}${db ? `/${db}` : ''}`
  } catch {
    return 'PostgreSQL'
  }
}

export async function openDatabase(opts: OpenOptions): Promise<Database> {
  const migrationsFolder = opts.migrate === false ? '' : (opts.migrationsFolder ?? findMigrationsFolder())
  const migrationConfig = { migrationsFolder, migrationsTable: MIGRATIONS_TABLE, migrationsSchema: MIGRATIONS_SCHEMA }

  if (opts.databaseUrl) {
    const pool = new pg.Pool({ connectionString: opts.databaseUrl, max: 10, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 })
    // Un error en una conexión ociosa (ej. se reinició PostgreSQL) no tiene que tirar el proceso.
    pool.on('error', (err) => opts.log?.warn('PostgreSQL: se cortó una conexión ociosa', err.message))
    const db = drizzlePg({ client: pool, schema })
    try {
      if (opts.migrate !== false) {
        // Conexión dedicada con advisory lock: si arrancan dos procesos a la vez (servidor + consola),
        // uno espera al otro en vez de aplicar la misma migración dos veces.
        const client = await pool.connect()
        try {
          await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY])
          try {
            await migratePg(drizzlePg({ client, schema }), migrationConfig)
          } finally {
            await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
          }
        } finally {
          client.release()
        }
      }
    } catch (err) {
      await pool.end().catch(() => {})
      throw err
    }
    let closed: Promise<void> | null = null
    return {
      db: db as unknown as Db,
      engine: 'postgresql',
      location: describeDatabaseUrl(opts.databaseUrl),
      close: () => (closed ??= pool.end()),
    }
  }

  let client: PGlite
  if (opts.pgliteDir) {
    fs.mkdirSync(opts.pgliteDir, { recursive: true })
    client = await PGlite.create(opts.pgliteDir)
  } else {
    client = await PGlite.create()
  }
  const db = drizzlePglite({ client, schema })
  try {
    if (opts.migrate !== false) await migratePglite(db, migrationConfig)
  } catch (err) {
    await client.close().catch(() => {})
    throw err
  }
  let closed: Promise<void> | null = null
  return {
    db: db as unknown as Db,
    engine: 'pglite',
    location: opts.pgliteDir ?? 'memoria',
    close: () => (closed ??= client.closed ? Promise.resolve() : client.close()),
  }
}

/** Filas de un SQL crudo (los dos drivers devuelven `{ rows }`). */
export async function queryRows<T extends Record<string, unknown>>(db: Executor, query: SQL): Promise<T[]> {
  const res = (await db.execute(query)) as unknown as { rows?: T[] }
  return res.rows ?? []
}

/** "PostgreSQL 18.3" (sin el resto del banner de version()). */
export async function serverVersion(db: Db): Promise<string> {
  const [row] = await queryRows<{ v: string }>(db, sql`select version() as v`)
  const m = /^PostgreSQL\s+[\d.]+/.exec(row?.v ?? '')
  return m ? m[0] : (row?.v ?? 'PostgreSQL')
}

/** Cantidad de migraciones aplicadas. */
export async function appliedMigrations(db: Db): Promise<number> {
  try {
    const [row] = await queryRows<{ n: number }>(
      db,
      sql`select count(*)::int as n from ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)}`,
    )
    return Number(row?.n ?? 0)
  } catch {
    return 0
  }
}

/** true si la base responde. */
export async function ping(db: Db): Promise<boolean> {
  try {
    await db.execute(sql`select 1`)
    return true
  } catch {
    return false
  }
}
