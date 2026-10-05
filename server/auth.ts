/**
 * Ingreso con usuario y contraseña (cookie de sesión httpOnly) para admin/analista/monitor, y con
 * el código de la jornada para los choferes (token propio por dispositivo, header Authorization).
 */
import { createHash, randomBytes, randomInt } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { and, eq, gt, inArray, isNotNull, lt } from 'drizzle-orm'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import type { Db } from './db/client'
import { dispositivos, jornadas, sesiones, usuarios, type Rol } from './db/schema'
import type { AppEnv, Contexto, UsuarioSesion } from './contexto'
import { getDummyHash, hashPassword, verifyPassword } from './passwords'

export const COOKIE = 'tms_sesion'
const DURACION_SESION_MS = 30 * 24 * 60 * 60 * 1000
const DURACION_DISPOSITIVO_MS = 36 * 60 * 60 * 1000

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

function nuevoToken(): string {
  return randomBytes(32).toString('base64url')
}

/** Contraseña al azar legible (sin caracteres que se confunden). */
export function contrasenaAlAzar(largo = 12): string {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let s = ''
  for (let i = 0; i < largo; i++) s += abc[randomInt(abc.length)]
  return s
}

export async function crearUsuario(db: Db, u: { usuario: string; nombre: string; rol: Rol; contrasena: string }) {
  const [fila] = await db
    .insert(usuarios)
    .values({ usuario: u.usuario.trim().toLowerCase(), nombre: u.nombre, rol: u.rol, hash: await hashPassword(u.contrasena) })
    .returning()
  return fila
}

/**
 * Primer arranque: crea los usuarios iniciales con contraseñas al azar y las deja en
 * DATA_DIR/credenciales-iniciales.txt (600). Si ya hay usuarios, no hace nada.
 */
export async function sembrarUsuarios(db: Db, dataDir: string): Promise<string | null> {
  const ya = await db.select({ id: usuarios.id }).from(usuarios).limit(1)
  if (ya.length) return null
  const iniciales: { usuario: string; nombre: string; rol: Rol }[] = [
    { usuario: 'ezequiel', nombre: 'Ezequiel', rol: 'admin' },
    { usuario: 'logistica', nombre: 'Analista logístico', rol: 'analista' },
    { usuario: 'monitor', nombre: 'Monitor', rol: 'monitor' },
  ]
  const lineas = ['# TMS Sebigus — usuarios iniciales (cambiá las contraseñas y borrá este archivo)', '']
  for (const u of iniciales) {
    const contrasena = contrasenaAlAzar()
    await crearUsuario(db, { ...u, contrasena })
    lineas.push(`${u.usuario.padEnd(12)} ${contrasena}   (${u.rol})`)
  }
  const archivo = path.join(dataDir, 'credenciales-iniciales.txt')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(archivo, lineas.join('\n') + '\n', { mode: 0o600 })
  return archivo
}

async function usuarioDeCookie(db: Db, token: string | undefined): Promise<UsuarioSesion | null> {
  if (!token) return null
  const [fila] = await db
    .select({ id: usuarios.id, usuario: usuarios.usuario, nombre: usuarios.nombre, rol: usuarios.rol, tema: usuarios.tema, activo: usuarios.activo })
    .from(sesiones)
    .innerJoin(usuarios, eq(usuarios.id, sesiones.usuarioId))
    .where(and(eq(sesiones.tokenHash, hashToken(token)), gt(sesiones.expira, new Date())))
  if (!fila || !fila.activo) return null
  return { id: fila.id, usuario: fila.usuario, nombre: fila.nombre, rol: fila.rol, tema: fila.tema }
}

/** Carga el usuario o el chofer de la petición (si hay) en c.var. No corta nada. */
export function cargarIdentidad(ctx: Contexto): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const db = ctx.database.db
    const u = await usuarioDeCookie(db, getCookie(c, COOKIE))
    if (u) c.set('usuario', u)
    const auth = c.req.header('authorization')
    if (auth?.startsWith('Chofer ')) {
      const tokenHash = hashToken(auth.slice(7).trim())
      const [d] = await db
        .select({ jornadaId: dispositivos.jornadaId, creado: dispositivos.creado })
        .from(dispositivos)
        .where(eq(dispositivos.tokenHash, tokenHash))
      if (d && Date.now() - d.creado.getTime() < DURACION_DISPOSITIVO_MS) {
        c.set('chofer', { jornadaId: d.jornadaId, tokenHash })
        // Sin await: no frena la petición por actualizar "visto por última vez".
        void db.update(dispositivos).set({ ultimo: new Date() }).where(eq(dispositivos.tokenHash, tokenHash)).catch(() => {})
      }
    }
    await next()
  }
}

/** Exige un usuario con alguno de estos roles (admin pasa siempre). */
export function requiereRol(...roles: Rol[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const u = c.get('usuario')
    if (!u) return c.json({ error: 'Tenés que ingresar.' }, 401)
    if (u.rol !== 'admin' && roles.length && !roles.includes(u.rol)) return c.json({ error: 'No tenés permiso para esto.' }, 403)
    await next()
  }
}

/** Cualquier usuario logueado (incluido monitor). */
export const requiereUsuario = requiereRol()

export function requiereChofer(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!c.get('chofer')) return c.json({ error: 'El código de la jornada venció o no es válido. Volvé a ingresarlo.' }, 401)
    await next()
  }
}

/** Código de 6 dígitos único entre las jornadas que tienen código. */
export async function nuevoCodigoJornada(db: Db): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const codigo = String(randomInt(100000, 1000000))
    const [ya] = await db.select({ id: jornadas.id }).from(jornadas).where(eq(jornadas.codigo, codigo))
    if (!ya) return codigo
  }
  throw new Error('No pude generar un código de jornada único')
}

const intentos = new Map<string, { n: number; desde: number }>()
/** Frena la fuerza bruta: 10 intentos fallidos por IP cada 15 minutos. */
function limitar(clave: string): boolean {
  const ahora = Date.now()
  const r = intentos.get(clave)
  if (!r || ahora - r.desde > 15 * 60_000) {
    intentos.set(clave, { n: 0, desde: ahora })
    return true
  }
  return r.n < 10
}
function fallo(clave: string) {
  const r = intentos.get(clave)
  if (r) r.n++
}

function ipDe(c: Context<AppEnv>): string {
  return c.req.header('x-real-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'
}

export function registrarAuth(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.post('/api/auth/ingresar', async (c) => {
    const ip = ipDe(c)
    if (!limitar(`u:${ip}`)) return c.json({ error: 'Demasiados intentos. Esperá unos minutos.' }, 429)
    const body = z.object({ usuario: z.string().min(1).max(80), contrasena: z.string().min(1).max(200) }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Completá usuario y contraseña.' }, 400)
    const [u] = await db.select().from(usuarios).where(eq(usuarios.usuario, body.data.usuario.trim().toLowerCase()))
    const ok = await verifyPassword(body.data.contrasena, u?.hash ?? (await getDummyHash()))
    if (!u || !ok || !u.activo) {
      fallo(`u:${ip}`)
      return c.json({ error: 'Usuario o contraseña incorrectos.' }, 401)
    }
    const token = nuevoToken()
    await db.insert(sesiones).values({
      tokenHash: hashToken(token),
      usuarioId: u.id,
      expira: new Date(Date.now() + DURACION_SESION_MS),
      ip,
      agente: c.req.header('user-agent')?.slice(0, 300),
    })
    await db.update(usuarios).set({ ultimoIngreso: new Date() }).where(eq(usuarios.id, u.id))
    // Limpieza de paso: sesiones vencidas.
    await db.delete(sesiones).where(lt(sesiones.expira, new Date()))
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      secure: ctx.config.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: DURACION_SESION_MS / 1000,
    })
    return c.json({ usuario: { id: u.id, usuario: u.usuario, nombre: u.nombre, rol: u.rol, tema: u.tema } })
  })

  app.post('/api/auth/salir', async (c) => {
    const token = getCookie(c, COOKIE)
    if (token) await db.delete(sesiones).where(eq(sesiones.tokenHash, hashToken(token)))
    deleteCookie(c, COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  app.get('/api/auth/yo', (c) => {
    const u = c.get('usuario')
    if (!u) return c.json({ error: 'Sin sesión' }, 401)
    return c.json({ usuario: u })
  })

  app.put('/api/auth/tema', requiereUsuario, async (c) => {
    const body = z.object({ tema: z.enum(['dark', 'light', 'system']) }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Tema inválido' }, 400)
    await db.update(usuarios).set({ tema: body.data.tema }).where(eq(usuarios.id, c.get('usuario')!.id))
    return c.json({ ok: true })
  })

  app.put('/api/auth/contrasena', requiereUsuario, async (c) => {
    const body = z.object({ actual: z.string().min(1), nueva: z.string().min(8).max(200) }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'La nueva contraseña tiene que tener al menos 8 caracteres.' }, 400)
    const yo = c.get('usuario')!
    const [u] = await db.select().from(usuarios).where(eq(usuarios.id, yo.id))
    if (!u || !(await verifyPassword(body.data.actual, u.hash))) return c.json({ error: 'La contraseña actual no es correcta.' }, 400)
    await db.update(usuarios).set({ hash: await hashPassword(body.data.nueva) }).where(eq(usuarios.id, yo.id))
    return c.json({ ok: true })
  })

  /** El chofer entra con el código de 6 dígitos de su jornada y recibe un token para su dispositivo. */
  app.post('/api/chofer/ingresar', async (c) => {
    const ip = ipDe(c)
    if (!limitar(`c:${ip}`)) return c.json({ error: 'Demasiados intentos. Esperá unos minutos.' }, 429)
    const body = z.object({ codigo: z.string().regex(/^\d{6}$/), nombre: z.string().max(80).optional() }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'El código tiene 6 números.' }, 400)
    const [j] = await db
      .select({ id: jornadas.id, estado: jornadas.estado })
      .from(jornadas)
      .where(and(eq(jornadas.codigo, body.data.codigo), isNotNull(jornadas.codigo), inArray(jornadas.estado, ['confirmada', 'en_curso'])))
    if (!j) {
      fallo(`c:${ip}`)
      return c.json({ error: 'No encontré una jornada confirmada con ese código.' }, 404)
    }
    const token = nuevoToken()
    await db.insert(dispositivos).values({
      tokenHash: hashToken(token),
      jornadaId: j.id,
      agente: c.req.header('user-agent')?.slice(0, 300),
      nombre: body.data.nombre,
    })
    if (body.data.nombre) await db.update(jornadas).set({ choferNombre: body.data.nombre }).where(eq(jornadas.id, j.id))
    return c.json({ token, jornadaId: j.id })
  })
}
