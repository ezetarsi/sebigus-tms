/**
 * El modo demo del servidor: para mostrar el TMS (por ejemplo a la dirección) sin depender de los pedidos reales del
 * día. Es POR PERSONA: quien lo prende (admin o analista) ve los datos de la demo y los demás siguen con lo real.
 *
 * - La demo vive en una BASE APARTE (PGlite en DATA_DIR/demo, también en producción, donde lo real es PostgreSQL) que
 *   se abre recién cuando alguien la usa y se cierra sola cuando nadie la usa (base.ts). Su Odoo es de mentira: nunca
 *   le escribe al Odoo de verdad.
 * - "Demo prendida" es una marca en la sesión de la base REAL (sesiones.demo): sobrevive a recargas y reinicios.
 * - El despachador (despachador.ts) manda /api/* a la app de la demo si la sesión la tiene prendida (salvo /api/auth,
 *   /api/demo y /api/usuarios, que atiende la real), y la app del chofer por el código (empieza con 9) o el token
 *   (empieza con PREFIJO_TOKEN_DEMO). Quién es el usuario lo dice la app real por un canal interno firmado
 *   (CanalInterno): el cliente no lo puede falsificar.
 * - El reloj de la demo se congela si nadie la mira (los camiones no se teletransportan al volver).
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import { and, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm'
import { hashToken, PREFIJO_TOKEN_DEMO } from '../auth'
import type { Contexto, UsuarioSesion } from '../contexto'
import { jornadas, pedidos, planes, sesiones, usuarios } from '../db/schema'
import { cortarVivoDeSesion } from '../rutas/vivo'
import { fechaBA } from '../../shared/tiempo'
import { crearAzar } from './azar'
import { abrirBaseDemo, type BaseDemo } from './base'
import { armarDia, camionesEnViaje, diaCompleto, ErrorDemo, historia, pedidosNuevos } from './escenarios'
import type { Velocidad } from './reloj'
import type { ResumenSimulador } from './simulador'

/** El header del canal interno (la identidad que la app real le pasa a la de la demo). */
export const HEADER_IDENTIDAD = 'x-tms-demo-identidad'

/** Sin nadie mirando la demo este rato, su reloj se congela. */
export const PAUSA_SIN_MIRAR_MS = 3 * 60_000
/** Sin uso este rato (o un minuto después de que la apague el último), la base de la demo se cierra (queda en disco). */
export const CIERRE_SIN_USO_MS = 20 * 60_000
/** Días hábiles de historia que arma "Día completo" (para que Costos no quede vacío). */
export const DIAS_HISTORIA = 10

/**
 * La identidad firmada que viaja de la app real a la de la demo. La firma es con una clave al azar de este proceso
 * (nunca sale de la memoria): aunque alguien mandara el header (el despachador igual lo borra), no la puede armar.
 */
export class CanalInterno {
  private readonly clave = randomBytes(32)

  firmar(u: UsuarioSesion): string {
    const datos = Buffer.from(JSON.stringify({ id: u.id, usuario: u.usuario, nombre: u.nombre, rol: u.rol, tema: u.tema })).toString('base64url')
    return `${datos}.${this.firma(datos)}`
  }

  leer(valor: string | null | undefined): UsuarioSesion | null {
    if (!valor) return null
    const [datos, firma, ...resto] = valor.split('.')
    if (!datos || !firma || resto.length) return null
    const a = Buffer.from(firma)
    const b = Buffer.from(this.firma(datos))
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null
    try {
      const u = JSON.parse(Buffer.from(datos, 'base64url').toString('utf8')) as UsuarioSesion
      if (typeof u?.id !== 'number' || typeof u.usuario !== 'string' || !['admin', 'analista', 'monitor'].includes(u.rol)) return null
      return u
    } catch {
      return null
    }
  }

  private firma(datos: string): string {
    return createHmac('sha256', this.clave).update(datos).digest('base64url')
  }
}

/** La cookie de sesión de un pedido crudo (el despachador está antes que Hono). */
export function cookieDe(req: Request, nombre: string): string | undefined {
  const h = req.headers.get('cookie')
  if (!h) return undefined
  for (const parte of h.split(';')) {
    const i = parte.indexOf('=')
    if (i < 0 || parte.slice(0, i).trim() !== nombre) continue
    const v = parte.slice(i + 1).trim()
    try {
      return decodeURIComponent(v)
    } catch {
      return v
    }
  }
  return undefined
}

export type EstadoDemo = {
  prendida: boolean
  /** Puede prenderla (admin o analista). */
  puede: boolean
  /** Qué escenario se está armando ahora. */
  ocupado?: string | null
  /** La historia para Costos que se arma de fondo (días hechos de cuántos). */
  historia?: { hechos: number; total: number } | null
  /** Cambia cada vez que la demo se rearma (un escenario, un reinicio): las pestañas abiertas se recargan. */
  generacion?: number
  reloj?: { ahora: number; real: number; velocidad: Velocidad; pausado: boolean; pausaManual: boolean }
  resumen?: ResumenDemo
}

export type ResumenDemo = {
  fecha: string
  /** Jornadas confirmadas de hoy que todavía no salieron con el simulador. */
  porSalir: number
  remitos: number
  pendientes: number
  entregados: number
  noEntregados: number
  jornadas: number
  enViaje: number
  terminadas: number
  simulador: ResumenSimulador
}

export type OpcionesModo = {
  real: Contexto
  /** Carpeta de la demo (DATA_DIR/demo); null = en memoria (los tests). */
  dir: string | null
  ahoraReal?: () => number
  /** El simulador avanza solo (los tests lo mueven a mano). */
  simuladorSolo?: boolean
  /** Cada cuánto se mira si alguien usa la demo (0 = nunca: los tests). */
  revisarCadaMs?: number
}

export class ModoDemo {
  readonly canal = new CanalInterno()
  /** Las sesiones (hash del token) con la demo prendida: el despachador no consulta la base por las demás. */
  private sesiones = new Set<string>()
  private base: BaseDemo | null = null
  private cola: Promise<unknown> = Promise.resolve()
  private ocupado: string | null = null
  private ultimaActividad = Date.now()
  private ultimaSesion = Date.now()
  private timer: ReturnType<typeof setInterval> | null = null
  private cerrado = false
  /** Sube con cada escenario o reinicio (ver EstadoDemo.generacion). */
  private generacion = 0

  constructor(private readonly o: OpcionesModo) {}

  private get real(): Contexto {
    return this.o.real
  }

  get log() {
    return this.o.real.log
  }

  /** Al arrancar el servidor: qué sesiones tienen la demo prendida. */
  async iniciar(): Promise<void> {
    const filas = await this.real.database.db
      .select({ h: sesiones.tokenHash })
      .from(sesiones)
      .where(and(isNotNull(sesiones.demo), gt(sesiones.expira, new Date())))
    this.sesiones = new Set(filas.map((f) => f.h))
    const cada = this.o.revisarCadaMs ?? 20_000
    if (cada > 0) {
      this.timer = setInterval(() => this.revisar(), cada)
      this.timer.unref?.()
    }
    if (this.sesiones.size) this.log.info(`Modo demo: ${this.sesiones.size} sesión(es) con la demo prendida.`)
  }

  /** ¿Hay alguien con la demo prendida? (Sin nadie, el despachador ni mira.) */
  get haySesiones(): boolean {
    return this.sesiones.size > 0
  }

  get abierta(): boolean {
    return this.base != null
  }

  /** La base abierta, si está (para los tests y el estado). */
  get baseAbierta(): BaseDemo | null {
    return this.base
  }

  /**
   * ¿A qué app va este pedido de /api? `null` = a la real. Con `usuario`: es de una sesión con la demo prendida (se
   * le pasa la identidad); sin él: la app del chofer de una jornada de la demo (código 9xxxxx o token de la demo).
   */
  async destinoDe(req: Request, ruta: string): Promise<{ usuario: UsuarioSesion | null } | null> {
    if (ruta.startsWith('/api/chofer/')) {
      const auth = req.headers.get('authorization')
      if (auth?.startsWith('Chofer ')) return auth.slice(7).trim().startsWith(PREFIJO_TOKEN_DEMO) ? { usuario: null } : null
      if (ruta === '/api/chofer/ingresar' && req.method === 'POST') {
        const cuerpo = (await req
          .clone()
          .json()
          .catch(() => null)) as { codigo?: unknown } | null
        return typeof cuerpo?.codigo === 'string' && /^9\d{5}$/.test(cuerpo.codigo) ? { usuario: null } : null
      }
    }
    if (!this.sesiones.size) return null
    const token = cookieDe(req, 'tms_sesion')
    if (!token || !this.sesiones.has(hashToken(token))) return null
    const usuario = await this.usuarioEnDemo(token)
    return usuario ? { usuario } : null
  }

  /** El usuario de esa cookie si la sesión sigue vigente y con la demo prendida (lo mira en la base real). */
  async usuarioEnDemo(token: string | undefined): Promise<UsuarioSesion | null> {
    if (!token) return null
    const h = hashToken(token)
    const [f] = await this.real.database.db
      .select({ id: usuarios.id, usuario: usuarios.usuario, nombre: usuarios.nombre, rol: usuarios.rol, tema: usuarios.tema, activo: usuarios.activo, demo: sesiones.demo })
      .from(sesiones)
      .innerJoin(usuarios, eq(usuarios.id, sesiones.usuarioId))
      .where(and(eq(sesiones.tokenHash, h), gt(sesiones.expira, new Date())))
    if (!f || !f.demo) {
      this.sesiones.delete(h)
      return null
    }
    if (!f.activo) return null
    return { id: f.id, usuario: f.usuario, nombre: f.nombre, rol: f.rol, tema: f.tema }
  }

  /** Una cosa a la vez con la base (abrirla, cerrarla, reiniciarla): nadie usa una que se está cerrando. */
  private exclusivo<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.cola.then(fn, fn)
    this.cola = r.catch(() => undefined)
    return r
  }

  private abrir(): Promise<BaseDemo> {
    return abrirBaseDemo({
      real: this.real,
      dir: this.o.dir,
      log: this.log,
      ahoraReal: this.o.ahoraReal,
      simuladorSolo: this.o.simuladorSolo,
      identidad: {
        deLaPeticion: (c) => this.canal.leer(c.req.header(HEADER_IDENTIDAD)),
        sigueVigente: async (token) => !!(await this.usuarioEnDemo(token)),
      },
    })
  }

  /** La base de la demo, abierta (la abre si hace falta). */
  async asegurar(): Promise<BaseDemo> {
    if (this.cerrado) throw new ErrorDemo(503, 'El TMS se está reiniciando: probá de nuevo en unos segundos.')
    if (this.base) return this.base
    return this.exclusivo(async () => {
      if (this.base) return this.base
      this.base = await this.abrir()
      return this.base
    })
  }

  /** Alguien usó la demo: si el reloj se había congelado por eso, sigue. */
  actividad(): void {
    this.ultimaActividad = Date.now()
    const b = this.base
    if (b?.pausadoPorInactividad) {
      b.pausadoPorInactividad = false
      if (!b.reloj.pausaManual) b.reloj.reanudar()
    }
  }

  /** Cada tanto: si nadie la mira, se congela el reloj; si nadie la usa, se cierra la base (queda en disco). */
  private revisar(): void {
    const b = this.base
    if (!b || this.ocupado || this.historia) return
    const quieto = Date.now() - this.ultimaActividad
    if (quieto > PAUSA_SIN_MIRAR_MS && !b.reloj.pausado) {
      b.reloj.pausar()
      b.pausadoPorInactividad = true
    }
    void b.guardarReloj().catch(() => {})
    if (this.sesiones.size) this.ultimaSesion = Date.now()
    const sinNadie = !this.sesiones.size && Date.now() - this.ultimaSesion > 60_000 && quieto > 60_000
    if (quieto > CIERRE_SIN_USO_MS || sinNadie) {
      void this.exclusivo(async () => {
        if (this.base !== b || this.ocupado || this.historia) return
        this.base = null
        await b.cerrar()
        this.log.info('Modo demo: nadie la está usando, cerré su base (queda guardada).')
      }).catch((err) => this.log.error('Cerrando la base de la demo', err))
    }
  }

  // ───────────────────────────── Prender y apagar ─────────────────────────────

  async prender(token: string, u: UsuarioSesion): Promise<void> {
    if (u.rol !== 'admin' && u.rol !== 'analista') throw new ErrorDemo(409, 'El modo demo lo prenden los administradores y los analistas.')
    const h = hashToken(token)
    await this.real.database.db.update(sesiones).set({ demo: new Date() }).where(eq(sesiones.tokenHash, h))
    this.sesiones.add(h)
    this.ultimaSesion = Date.now()
    // La conexión en vivo de esta sesión era de lo real: se corta y se vuelve a conectar (ya a la demo).
    cortarVivoDeSesion(this.real, token)
    const b = await this.asegurar()
    await b.espejar(u)
    this.actividad()
    this.log.info(`Modo demo: ${u.usuario} la prendió.`)
  }

  async apagar(token: string, u: UsuarioSesion): Promise<void> {
    const h = hashToken(token)
    await this.real.database.db.update(sesiones).set({ demo: null }).where(eq(sesiones.tokenHash, h))
    this.sesiones.delete(h)
    if (this.base) cortarVivoDeSesion(this.base.ctx, token)
    this.log.info(`Modo demo: ${u.usuario} la apagó.`)
  }

  async estadoPara(token: string | undefined, u: UsuarioSesion): Promise<EstadoDemo> {
    const puede = u.rol === 'admin' || u.rol === 'analista'
    const prendida = !!token && this.sesiones.has(hashToken(token)) && !!(await this.usuarioEnDemo(token))
    if (!prendida) return { prendida: false, puede }
    const b = await this.asegurar()
    this.actividad()
    const { ahora, real, velocidad, pausado, pausaManual } = b.reloj.estado()
    const historia = this.historia ? { hechos: this.historia.hechos, total: this.historia.total } : null
    return { prendida, puede, ocupado: this.ocupado, historia, generacion: this.generacion, reloj: { ahora, real, velocidad, pausado, pausaManual }, resumen: await this.resumen(b) }
  }

  private async resumen(b: BaseDemo): Promise<ResumenDemo> {
    const db = b.ctx.database.db
    const fecha = fechaBA(b.reloj.ahora())
    const porEstado = await db.select({ estado: pedidos.estado, n: sql<number>`count(*)::int` }).from(pedidos).groupBy(pedidos.estado)
    const n = (e: string) => Number(porEstado.find((x) => x.estado === e)?.n ?? 0)
    const js = await db
      .select({ estado: jornadas.estado, n: sql<number>`count(*)::int` })
      .from(jornadas)
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .where(and(eq(planes.fecha, fecha), inArray(jornadas.estado, ['confirmada', 'en_curso', 'terminada'])))
      .groupBy(jornadas.estado)
    const j = (e: string) => Number(js.find((x) => x.estado === e)?.n ?? 0)
    // Confirmadas de hoy que el simulador todavía no puso en la calle ("Camiones en viaje" las saca).
    const simuladas = new Set(b.simulador.camiones.map((c) => c.jornadaId))
    const confirmadas = await db
      .select({ id: jornadas.id })
      .from(jornadas)
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .where(and(eq(planes.fecha, fecha), eq(jornadas.estado, 'confirmada'), eq(jornadas.origen, 'tms')))
    return {
      porSalir: confirmadas.filter((x) => !simuladas.has(x.id)).length,
      fecha,
      remitos: porEstado.reduce((s, x) => s + Number(x.n), 0),
      pendientes: n('pendiente'),
      entregados: n('entregado'),
      noEntregados: n('no_entregado'),
      jornadas: j('confirmada') + j('en_curso') + j('terminada'),
      enViaje: j('en_curso'),
      terminadas: j('terminada'),
      simulador: b.simulador.resumen(),
    }
  }

  // ───────────────────────────── Escenarios ─────────────────────────────

  private async correr<T>(que: string, fn: () => Promise<T>, o: { cortaLaHistoria?: boolean } = {}): Promise<T> {
    if (this.ocupado) throw new ErrorDemo(409, `Ya estoy ${this.ocupado}: esperá a que termine.`)
    if (this.historia) {
      if (!o.cortaLaHistoria) throw new ErrorDemo(409, `Estoy armando la historia para Costos (${this.historia.hechos} de ${this.historia.total} días): esperá unos segundos.`)
      await this.cortarHistoria()
    }
    this.ocupado = que
    try {
      const r = await fn()
      this.generacion++
      return r
    } finally {
      this.ocupado = null
      this.actividad()
    }
  }

  /** La historia de Costos que se arma de fondo después de "Día completo" (null = no se está armando). */
  private historia: { hechos: number; total: number; cortar: boolean; tarea: Promise<unknown> } | null = null

  private lanzarHistoria(b: BaseDemo, u: UsuarioSesion): void {
    const estado = { hechos: 0, total: DIAS_HISTORIA, cortar: false, tarea: Promise.resolve() as Promise<unknown> }
    estado.tarea = historia(b, u, semilla(), {
      hasta: fechaBA(b.reloj.ahora()),
      dias: DIAS_HISTORIA,
      alAvanzar: (hechos, total) => Object.assign(estado, { hechos, total }),
      cancelado: () => estado.cortar,
    }).finally(() => {
      if (this.historia === estado) this.historia = null
    })
    this.historia = estado
    b.ctx.trabajos!.lanzar('Historia de la demo', estado.tarea)
  }

  private async cortarHistoria(): Promise<void> {
    const h = this.historia
    if (!h) return
    h.cortar = true
    await h.tarea.catch(() => undefined)
  }

  /** Borra la base de la demo y vuelve a la demo vacía (el depósito real y la flota de la demo). */
  async reiniciar(): Promise<BaseDemo> {
    return this.exclusivo(async () => {
      const vieja = this.base
      this.base = null
      if (vieja) await vieja.cerrar()
      if (this.o.dir) borrarCarpeta(this.o.dir)
      this.base = await this.abrir()
      this.log.info('Modo demo: base reiniciada.')
      return this.base
    })
  }

  reiniciarDemo(): Promise<void> {
    return this.correr(
      'reiniciando la demo',
      async () => {
        await this.reiniciar()
      },
      { cortaLaHistoria: true },
    )
  }

  /** Todo de una sobre una demo nueva; después, de fondo, los 10 días hábiles anteriores (para Costos). */
  diaCompleto(u: UsuarioSesion, opciones: { historia?: boolean } = {}) {
    return this.correr(
      'armando el día completo',
      async () => {
        const b = await this.reiniciar()
        await b.espejar(u)
        const r = await diaCompleto(b, u, semilla())
        if (opciones.historia !== false) this.lanzarHistoria(b, u)
        return r
      },
      { cortaLaHistoria: true },
    )
  }

  /** Para los tests: espera la historia que se esté armando. */
  async esperarHistoria(): Promise<void> {
    await this.historia?.tarea.catch(() => undefined)
  }

  pedidosNuevos() {
    return this.correr('sumando pedidos nuevos', async () => {
      const b = await this.asegurar()
      const azar = crearAzar(semilla())
      // Sin nada pendiente, los de un día entero; si ya había, una tanda más ("llegaron más pedidos").
      const [{ n }] = await b.ctx.database.db.select({ n: sql<number>`count(*)::int` }).from(pedidos).where(eq(pedidos.estado, 'pendiente'))
      return pedidosNuevos(b, azar, { fecha: fechaBA(b.reloj.ahora()), cantidad: Number(n) ? azar.entre(8, 14) : azar.entre(28, 36) })
    })
  }

  armarDia(u: UsuarioSesion) {
    return this.correr('armando el día', async () => {
      const b = await this.asegurar()
      return armarDia(b, u, { fecha: fechaBA(b.reloj.ahora()), citacionTarde: 11 * 60 })
    })
  }

  camionesEnViaje() {
    return this.correr('poniendo los camiones en la calle', async () => {
      const b = await this.asegurar()
      const r = await camionesEnViaje(b, semilla(), { fecha: fechaBA(b.reloj.ahora()) })
      b.reloj.pausaManual = false
      b.reloj.reanudar()
      if (b.reloj.velocidad === 1) b.reloj.velocidad = 5
      await b.guardarReloj()
      return r
    })
  }

  async reloj(cambio: { velocidad?: Velocidad; pausado?: boolean }): Promise<void> {
    const b = await this.asegurar()
    if (cambio.velocidad) b.reloj.velocidad = cambio.velocidad
    if (cambio.pausado === true) {
      b.reloj.pausar()
      b.reloj.pausaManual = true
    } else if (cambio.pausado === false) {
      b.reloj.pausaManual = false
      b.pausadoPorInactividad = false
      b.reloj.reanudar()
    }
    await b.guardarReloj()
    this.actividad()
  }

  /** Al apagarse el servidor: la base de la demo se cierra prolija (el simulador y el reloj quedan guardados). */
  async cerrar(): Promise<void> {
    this.cerrado = true
    if (this.timer) clearInterval(this.timer)
    if (this.historia) this.historia.cortar = true
    await this.exclusivo(async () => {
      const b = this.base
      this.base = null
      if (b) await b.cerrar()
    })
  }
}

const semilla = () => (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0

/** Borra la carpeta de la demo. En Windows un archivo puede tardar en soltarse: se reintenta, o se aparta para después. */
function borrarCarpeta(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
  } catch {
    const aparte = `${dir}-borrar-${Date.now()}`
    fs.renameSync(dir, aparte)
    setTimeout(() => fs.rm(aparte, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }, () => {}), 5_000).unref?.()
  }
}
