/**
 * Ingreso con usuario y contraseña (cookie de sesión httpOnly) para admin/analista/monitor, y con
 * el código de la jornada para los choferes (token propio por dispositivo, header Authorization).
 */
import { createHash, randomBytes, randomInt } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getConnInfo } from '@hono/node-server/conninfo'
import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne } from 'drizzle-orm'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { CIERRE_DEL_DIA_MIN } from '../shared/chofer'
import { fechaBA } from '../shared/tiempo'
import type { Db, Executor } from './db/client'
import { dispositivos, jornadas, planes, sesiones, usuarios, type Rol } from './db/schema'
import { ahoraDe, type AppEnv, type ChoferSesion, type Contexto, type UsuarioSesion } from './contexto'
import { getDummyHash, hashPassword, verifyPassword } from './passwords'

export const COOKIE = 'tms_sesion'
const DURACION_SESION_MS = 30 * 24 * 60 * 60 * 1000
const DURACION_DISPOSITIVO_MS = 36 * 60 * 60 * 1000

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

/**
 * Los tokens de los teléfonos de las jornadas del modo demo empiezan con esto ('~' no sale en base64url: un token real
 * nunca lo tiene). Con eso el despachador (server/demo) manda /api/chofer/* a la base de la demo.
 */
export const PREFIJO_TOKEN_DEMO = 'demo~'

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

/** El usuario de la sesión de esa cookie, si sigue vigente (no venció, no se cerró y el usuario está activo). */
export async function usuarioDeCookie(db: Db, token: string | undefined): Promise<UsuarioSesion | null> {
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
    // La base de la demo no tiene sesiones: al usuario lo autenticó la app real (server/demo/despachador.ts).
    const u = ctx.identidad ? ctx.identidad.deLaPeticion(c) : await usuarioDeCookie(db, getCookie(c, COOKIE))
    if (u) c.set('usuario', u)
    const auth = c.req.header('authorization')
    if (auth?.startsWith('Chofer ')) {
      const tokenHash = hashToken(auth.slice(7).trim())
      const [d] = await db
        .select({ jornadaId: dispositivos.jornadaId, creado: dispositivos.creado, revocado: dispositivos.revocado, desfaseMs: dispositivos.desfaseMs, estado: jornadas.estado })
        .from(dispositivos)
        .innerJoin(jornadas, eq(jornadas.id, dispositivos.jornadaId))
        .where(eq(dispositivos.tokenHash, tokenHash))
      const chofer = d && Date.now() - d.creado.getTime() < DURACION_DISPOSITIVO_MS ? sesionDeChofer(d) : null
      if (chofer) {
        c.set('chofer', { ...chofer, tokenHash })
        // Sin await: no frena la petición por actualizar "visto por última vez" (un teléfono de una jornada cerrada no cuenta).
        // Con la hora del contexto: en la demo, la de su reloj (con la que En vivo mide el último contacto).
        if (!chofer.revocado) void db.update(dispositivos).set({ ultimo: ahoraDe(ctx) }).where(eq(dispositivos.tokenHash, tokenHash)).catch(() => {})
      }
    }
    await next()
  }
}

const METODO_SEGURO = /^(GET|HEAD|OPTIONS)$/
// Lo que un <form> (o un fetch "no-cors") de otra página puede mandar sin pedir permiso antes.
const CUERPO_DE_FORMULARIO = /^\s*(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\b/i

/**
 * Contra CSRF. La cookie de sesión es SameSite=Lax, pero eso no frena a otro subdominio de
 * sebigus.com.ar (para el navegador es "el mismo sitio": Odoo, la pizarra, el ERP…). Un pedido que
 * escribe y viaja con la cookie tiene que venir de esta misma página: lo dice el navegador en
 * Sec-Fetch-Site u Origin (el JavaScript de otra página no los puede falsificar). Los que no traen
 * la cookie (la app del chofer con su token, el WMS con su clave) no se tocan.
 */
export function soloDeEstaPagina(ctx: Contexto): MiddlewareHandler<AppEnv> {
  const publico = (() => {
    try {
      return new URL(ctx.config.publicUrl).host
    } catch {
      return null
    }
  })()
  return async (c, next) => {
    if (METODO_SEGURO.test(c.req.method) || !getCookie(c, COOKIE)) return next()
    const sitio = c.req.header('sec-fetch-site')
    if (sitio === 'same-origin') return next()
    const origen = c.req.header('origin')
    if (origen) {
      let host = ''
      try {
        host = new URL(origen).host
      } catch {
        /* Origin: null u otra cosa rara */
      }
      if (host && (host === c.req.header('host') || host === publico)) return next()
    } else if (!sitio && !CUERPO_DE_FORMULARIO.test(c.req.header('content-type') ?? '')) {
      // Sin Origin ni Sec-Fetch-Site no es un navegador (un script con la cookie, los tests): pasa
      // si manda JSON, que desde otra página exigiría un permiso CORS que no damos.
      return next()
    }
    return c.json({ error: 'Pedido rechazado: no salió de esta página del TMS. Recargá y probá de nuevo.' }, 403)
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

/**
 * Qué puede hacer el token de un teléfono según cómo está su jornada:
 *  - confirmada o en curso, sin revocar: todo.
 *  - terminada (`revocado` no null en la sesión): sirve para ver cómo quedó (la app deja de rastrear al verla
 *    terminada) y para mandar lo que se hizo ANTES del cierre de la JORNADA (la cola sin señal): antes del "Terminé"
 *    del chofer, o en su día si se cerró sola (servicio.ts lo controla). Vale también para un token que había quedado
 *    revocado antes (al volver a borrador): lo que el chofer hizo sin señal no se pierde porque la jornada terminó
 *    antes de que volviera a entrar. Las posiciones de después y los latidos se rechazan.
 *  - en borrador o cancelada, o revocado y la jornada se volvió a confirmar: nada (401). La app guarda lo que tiene
 *    en la cola y pide el código otra vez: cuando logística vuelve a confirmar, entra y lo manda.
 * Un teléfono que logística desconecta a propósito (el código se compartió de más) se borra: no vuelve nunca.
 */
export function sesionDeChofer(d: { jornadaId: number; revocado: Date | null; desfaseMs?: number | null; estado: string }): Omit<ChoferSesion, 'tokenHash'> | null {
  if (d.estado === 'terminada') return { jornadaId: d.jornadaId, revocado: d.revocado ?? new Date(), desfaseMs: d.desfaseMs ?? null }
  if (d.estado !== 'confirmada' && d.estado !== 'en_curso') return null
  if (d.revocado) return null
  return { jornadaId: d.jornadaId, revocado: null, desfaseMs: d.desfaseMs ?? null }
}

/** Revoca los tokens de los teléfonos de esas jornadas (al terminar, al cerrarse solas, al cancelar o volver a borrador). */
export async function revocarDispositivos(db: Executor, jornadaIds: number[], cuando = new Date()): Promise<number> {
  if (!jornadaIds.length) return 0
  const filas = await db
    .update(dispositivos)
    .set({ revocado: cuando })
    .where(and(inArray(dispositivos.jornadaId, jornadaIds), isNull(dispositivos.revocado)))
    .returning({ tokenHash: dispositivos.tokenHash })
  return filas.length
}

export function requiereChofer(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!c.get('chofer')) return c.json({ error: 'El código de la jornada venció o no es válido. Volvé a ingresarlo.' }, 401)
    await next()
  }
}

/**
 * Código de 6 dígitos único entre las jornadas que tienen código. Los de la base del modo demo empiezan con 9 y los
 * reales nunca (100000–899999): así el despachador sabe a qué base va el ingreso del chofer.
 */
export async function nuevoCodigoJornada(db: Db, demo = false): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const codigo = String(demo ? randomInt(900000, 1000000) : randomInt(100000, 900000))
    const [ya] = await db.select({ id: jornadas.id }).from(jornadas).where(eq(jornadas.codigo, codigo))
    if (!ya) return codigo
  }
  throw new Error('No pude generar un código de jornada único')
}

/**
 * Freno de la fuerza bruta: 10 intentos fallidos por clave (IP, usuario) cada 15 minutos.
 *
 * El intento se reserva ANTES del primer await (de forma sincrónica): si se contara recién al
 * fallar, todos los pedidos que llegan juntos pasarían el control antes de que alguno sume, y una
 * ráfaga en paralelo probaría cientos de contraseñas o códigos. Si sale bien, se devuelve.
 */
export const FRENO = { maximo: 10, ventanaMs: 15 * 60_000 }
const intentos = new Map<string, { n: number; desde: number }>()
let podadoEn = 0

/**
 * Tope de TODOS los códigos de chofer equivocados juntos (de cualquier IP) en la ventana. Con muchas IPs (una botnet)
 * el freno por IP no alcanza: pasado este tope, cada IP tiene 3 intentos fallidos por ventana en vez de 10.
 *
 * El compromiso, a sabiendas: mientras dura (15 min desde el primer fallo de la ventana), una IP que ya juntó 3 códigos
 * equivocados en esos 15 min recibe 429 aunque después ponga el bueno (antes de mirar el código: si no, cada intento
 * de más sería un intento más para la botnet). Un chofer que se equivoca una o dos veces sigue entrando; el que comparte
 * IP (el CGNAT del celular) con otros que se equivocaron puede tener que esperar o entrar por otra red (el wifi del
 * depósito). Quien lo provoque a propósito necesita 200 fallos y sólo consigue bajar el freno de 10 a 3 por IP. Queda
 * avisado en el log.
 */
export const FRENO_GLOBAL_CODIGOS = { maximo: 200, porIp: 3 }
let fallosCodigos = { n: 0, desde: 0, avisado: false }

function codigosBajoAtaque(ahora: number): boolean {
  if (ahora - fallosCodigos.desde > FRENO.ventanaMs) fallosCodigos = { n: 0, desde: ahora, avisado: false }
  return fallosCodigos.n >= FRENO_GLOBAL_CODIGOS.maximo
}

/** Para los tests: arranca de cero los frenos. */
export function reiniciarFrenos() {
  intentos.clear()
  fallosCodigos = { n: 0, desde: 0, avisado: false }
}

function podar(ahora: number) {
  if (ahora - podadoEn < 60_000) return
  podadoEn = ahora
  for (const [clave, r] of intentos) if (ahora - r.desde > FRENO.ventanaMs) intentos.delete(clave)
}

/** Reserva un intento. false = ya se pasó del límite: contestar 429 sin mirar nada. */
export function reservarIntento(clave: string, ahora = Date.now(), maximo = FRENO.maximo): boolean {
  podar(ahora)
  let r = intentos.get(clave)
  if (!r || ahora - r.desde > FRENO.ventanaMs) {
    r = { n: 0, desde: ahora }
    intentos.set(clave, r)
  }
  if (r.n >= maximo) return false
  r.n++
  return true
}

/** El intento reservado no fue un fallo (entró bien, o el pedido venía mal armado): no cuenta. */
function devolverIntento(clave: string) {
  const r = intentos.get(clave)
  if (r && r.n > 0) r.n--
}

/**
 * La IP de quien pide. En producción la pone nginx en X-Real-IP ($remote_addr: el cliente no la
 * puede falsificar). X-Forwarded-For NO se mira: el cliente le agrega lo que quiera y así cambiaría
 * de "IP" en cada intento. Sin nginx adelante (desarrollo), la del socket.
 */
export function ipDe(c: Context<AppEnv>): string {
  const real = c.req.header('x-real-ip')?.trim()
  if (real) return real
  try {
    return getConnInfo(c).remote.address ?? 'local'
  } catch {
    return 'local'
  }
}

const DEMASIADOS = 'Demasiados intentos. Esperá unos minutos.'

export function registrarAuth(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.post('/api/auth/ingresar', async (c) => {
    const ip = ipDe(c)
    const clave = `u:${ip}`
    if (!reservarIntento(clave)) return c.json({ error: DEMASIADOS }, 429)
    const body = z.object({ usuario: z.string().min(1).max(80), contrasena: z.string().min(1).max(200) }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      devolverIntento(clave)
      return c.json({ error: 'Completá usuario y contraseña.' }, 400)
    }
    const [u] = await db.select().from(usuarios).where(eq(usuarios.usuario, body.data.usuario.trim().toLowerCase()))
    const ok = await verifyPassword(body.data.contrasena, u?.hash ?? (await getDummyHash()))
    if (!u || !ok || !u.activo) return c.json({ error: 'Usuario o contraseña incorrectos.' }, 401)
    devolverIntento(clave)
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

  /**
   * Cambiar la propia contraseña. La actual pasa por el mismo freno que el ingreso (con una sesión
   * robada no se la puede adivinar sin límite) y, si cambia, se cierran todas las otras sesiones de
   * esa persona: quien tuviera una cookie robada se queda afuera.
   */
  app.put('/api/auth/contrasena', requiereUsuario, async (c) => {
    const yo = c.get('usuario')!
    const clave = `contrasena:${yo.id}`
    if (!reservarIntento(clave)) return c.json({ error: DEMASIADOS }, 429)
    const body = z.object({ actual: z.string().min(1), nueva: z.string().min(8).max(200) }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      devolverIntento(clave)
      return c.json({ error: 'La nueva contraseña tiene que tener al menos 8 caracteres.' }, 400)
    }
    const [u] = await db.select().from(usuarios).where(eq(usuarios.id, yo.id))
    if (!u || !(await verifyPassword(body.data.actual, u.hash))) return c.json({ error: 'La contraseña actual no es correcta.' }, 400)
    devolverIntento(clave)
    await db.update(usuarios).set({ hash: await hashPassword(body.data.nueva) }).where(eq(usuarios.id, yo.id))
    const esta = hashToken(getCookie(c, COOKIE) ?? '')
    await db.delete(sesiones).where(and(eq(sesiones.usuarioId, yo.id), ne(sesiones.tokenHash, esta)))
    return c.json({ ok: true })
  })

  /**
   * El chofer entra con el código de 6 dígitos de su jornada y recibe un token para su dispositivo.
   * El código sólo sirve para las jornadas confirmadas o en curso de hoy (hasta que cierra el día: las 4 de la
   * mañana del siguiente) o de mañana (el plan se confirma la tarde anterior y la app baja la ruta). Nunca para las de
   * días que ya pasaron ni para las de más adelante.
   */
  app.post('/api/chofer/ingresar', async (c) => {
    const clave = `c:${ipDe(c)}`
    const ataque = codigosBajoAtaque(Date.now())
    if (!reservarIntento(clave, Date.now(), ataque ? FRENO_GLOBAL_CODIGOS.porIp : FRENO.maximo)) return c.json({ error: DEMASIADOS }, 429)
    const body = z.object({ codigo: z.string().regex(/^\d{6}$/), nombre: z.string().max(80).optional() }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      devolverIntento(clave)
      return c.json({ error: 'El código tiene 6 números.' }, 400)
    }
    const ahora = (ctx.ahora?.() ?? new Date()).getTime()
    const desde = fechaBA(new Date(ahora - (CIERRE_DEL_DIA_MIN - 24 * 60) * 60_000))
    const hasta = fechaBA(new Date(ahora + 24 * 60 * 60_000))
    const [j] = await db
      .select({ id: jornadas.id, estado: jornadas.estado })
      .from(jornadas)
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .where(
        and(
          eq(jornadas.codigo, body.data.codigo),
          isNotNull(jornadas.codigo),
          inArray(jornadas.estado, ['confirmada', 'en_curso']),
          gte(planes.fecha, desde),
          lte(planes.fecha, hasta),
        ),
      )
    if (!j) {
      fallosCodigos.n++
      if (fallosCodigos.n >= FRENO_GLOBAL_CODIGOS.maximo && !fallosCodigos.avisado) {
        fallosCodigos.avisado = true
        ctx.log.warn(
          `Ingreso de choferes: ${fallosCodigos.n} códigos equivocados en 15 minutos (¿están probando códigos?). Cada IP tiene ${FRENO_GLOBAL_CODIGOS.porIp} intentos hasta que baje: un chofer que se equivocó más veces espera unos minutos.`,
        )
      }
      return c.json({ error: 'No encontré una jornada confirmada de hoy con ese código.' }, 404)
    }
    devolverIntento(clave)
    // El nombre de la jornada es el del primer teléfono que entró (el que se sigue en En vivo). Otro teléfono con la
    // jornada en curso (el acompañante, alguien que miró la ruta) guarda su nombre en su dispositivo y no lo pisa.
    const nombre = body.data.nombre?.trim()
    if (nombre) {
      const [otro] = await db
        .select({ t: dispositivos.tokenHash })
        .from(dispositivos)
        .where(and(eq(dispositivos.jornadaId, j.id), isNull(dispositivos.revocado)))
        .limit(1)
      await db
        .update(jornadas)
        .set({ choferNombre: nombre })
        .where(otro ? and(eq(jornadas.id, j.id), isNull(jornadas.choferNombre)) : eq(jornadas.id, j.id))
    }
    const token = ctx.esDemo ? PREFIJO_TOKEN_DEMO + nuevoToken() : nuevoToken()
    await db.insert(dispositivos).values({
      tokenHash: hashToken(token),
      jornadaId: j.id,
      agente: c.req.header('user-agent')?.slice(0, 300),
      nombre: nombre || null,
    })
    return c.json({ token, jornadaId: j.id })
  })
}
