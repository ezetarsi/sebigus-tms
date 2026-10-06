/**
 * La base del modo demo, abierta: su PGlite (DATA_DIR/demo, también en producción, donde lo real es PostgreSQL), su
 * contexto (su bus, sus trabajos en segundo plano, el Odoo de mentira, el geocodificador de la demo, el reloj
 * acelerable) con el mismo motor de ruteo que lo real, y una app Hono armada con la MISMA función que la real
 * (crearApp): la demo es el TMS de verdad, con otros datos.
 *
 * Al abrirla por primera vez se siembra: el depósito y los parámetros de lo real (se copian), y la flota de la demo
 * (en el Odoo de mentira, y de ahí al TMS con la sincronización de siempre).
 */
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import type { Hono } from 'hono'
import { crearApp } from '../app'
import { Bus } from '../bus'
import type { AppEnv, Contexto, IdentidadExterna, UsuarioSesion } from '../contexto'
import { openDatabase } from '../db/client'
import { config as tablaConfig, depositos, usuarios, vehiculos } from '../db/schema'
import type { Logger } from '../log'
import { sincronizarOdoo } from '../odoo/sincronizar'
import { cortarVivo } from '../rutas/vivo'
import { Trabajos } from '../trabajos'
import { fechaBA, instanteBA } from '../../shared/tiempo'
import { crearAzar } from './azar'
import { FLOTA } from './catalogo'
import { GeocodificadorDemo } from './geocodificador'
import { sembrarFlota } from './mundo'
import { OdooDemo } from './odooDemo'
import { asegurarRastreadoresDemo } from './rastreadores'
import { RelojDemo, type RelojGuardado } from './reloj'
import { Simulador } from './simulador'

export const CLAVE_RELOJ = 'demo.reloj'
/** A qué hora del día arranca una demo nueva (6:30, antes de la citación de los camiones). */
export const HORA_INICIO_DEMO_MIN = 6 * 60 + 30

/** Lo que se copia de la configuración real al crear la demo (así se ve como el TMS de todos los días). */
const CLAVES_COPIADAS = ['parametros', 'seguimiento', 'zona']

export type BaseDemo = {
  ctx: Contexto
  app: Hono<AppEnv>
  odoo: OdooDemo
  reloj: RelojDemo
  simulador: Simulador
  /** El reloj lo congeló la falta de actividad (lo reanuda la próxima). */
  pausadoPorInactividad: boolean
  /** Deja al usuario (el de la base real) en la base de la demo: los planes y la bitácora lo nombran. */
  espejar(u: UsuarioSesion): Promise<void>
  guardarReloj(): Promise<void>
  cerrar(): Promise<void>
}

export type OpcionesBase = {
  /** El contexto real (de ahí salen el depósito, los parámetros, la configuración y el motor de ruteo). */
  real: Contexto
  /** Carpeta de la demo (DATA_DIR/demo); null = en memoria (los tests). */
  dir: string | null
  log: Logger
  identidad: IdentidadExterna
  /** La hora de verdad (los tests la fijan). */
  ahoraReal?: () => number
  /** El simulador avanza solo (en los tests se lo mueve a mano). */
  simuladorSolo?: boolean
}

/** Un logger que avisa que es de la demo. */
export function logDemo(log: Logger): Logger {
  return {
    info: (msg, ...r) => log.info(`[demo] ${msg}`, ...r),
    warn: (msg, ...r) => log.warn(`[demo] ${msg}`, ...r),
    error: (msg, ...r) => log.error(`[demo] ${msg}`, ...r),
  }
}

export async function abrirBaseDemo(o: OpcionesBase): Promise<BaseDemo> {
  const t0 = Date.now()
  const log = logDemo(o.log)
  const database = await openDatabase({ pgliteDir: o.dir ? path.join(o.dir, 'pglite') : null, log })
  try {
    const db = database.db
    const odoo = new OdooDemo(db)
    await odoo.cargar()
    const [filaReloj] = await db.select().from(tablaConfig).where(eq(tablaConfig.clave, CLAVE_RELOJ))
    const real = o.ahoraReal ?? Date.now
    const reloj = filaReloj ? RelojDemo.desde(filaReloj.valor as RelojGuardado, real) : new RelojDemo(0, real)
    if (!filaReloj) {
      // Una demo nueva arranca hoy a las 6:30 (antes de la citación): Planificar abre hoy, el día de la demo, y los
      // pasos sueltos (pedidos, armar el día, camiones en viaje) van en orden. "Día completo" la lleva a media mañana.
      const hoy = fechaBA(new Date(real()))
      reloj.fijar(instanteBA(hoy, HORA_INICIO_DEMO_MIN).getTime())
      reloj.tope = instanteBA(hoy, 23 * 60 + 55).getTime()
    }

    const rc = o.real.config
    const ctx: Contexto = {
      database,
      // La configuración de lo real, salvo lo que no se comparte: las fotos van a la carpeta de la demo, la base es
      // siempre este PGlite y el Odoo es el de mentira (sin credenciales: no hay forma de que la demo hable con Odoo).
      config: {
        ...rc,
        databaseUrl: undefined,
        archivosDir: o.dir ? path.join(o.dir, 'archivos') : path.join(rc.archivosDir, 'demo'),
        odoo: { ...rc.odoo, modo: 'apagado', url: undefined, db: undefined, usuario: undefined, clave: undefined, escritura: true, cadaMin: 0 },
        apiKey: undefined,
        // Los rastreadores de la demo los manda el simulador por el mismo camino que Traccar y OsmAnd, con una clave al azar
        // de esta base (la de verdad no sirve acá; y a la demo no llega nadie de afuera sin una sesión que la tenga prendida).
        rastreo: { clave: randomBytes(24).toString('base64url'), claveOsmand: undefined },
      },
      log,
      bus: new Bus(),
      odoo,
      geocodificador: new GeocodificadorDemo(odoo),
      motor: o.real.motor,
      trabajos: new Trabajos(log),
      esDemo: true,
      identidad: o.identidad,
      reloj: () => reloj.ahora(),
      ahora: () => reloj.ahora(),
      relojDemo: () => {
        const e = reloj.estado()
        return { ahora: e.ahora, velocidad: e.velocidad, pausado: e.pausado }
      },
    }

    await sembrar(ctx, o.real, odoo)
    const app = crearApp(ctx)
    const simulador = new Simulador({ ctx, app, reloj })
    await simulador.cargar()
    if (o.simuladorSolo !== false) simulador.arrancar()

    const espejados = new Set<number>()
    let cerrada: Promise<void> | null = null
    const base: BaseDemo = {
      ctx,
      app,
      odoo,
      reloj,
      simulador,
      // Restaurado de la base, el reloj arranca congelado: lo destraba la primera actividad (salvo una pausa pedida).
      pausadoPorInactividad: !!filaReloj && !reloj.pausaManual,
      async espejar(u) {
        if (espejados.has(u.id)) return
        // Mismo id que en la base real (las filas que lo nombran). Sin contraseña que sirva: en la demo nadie ingresa.
        await db.delete(usuarios).where(eq(usuarios.usuario, u.usuario)).catch(() => {})
        await db
          .insert(usuarios)
          .values({ id: u.id, usuario: u.usuario, nombre: u.nombre, rol: u.rol, tema: u.tema, hash: '!demo' })
          .onConflictDoUpdate({ target: usuarios.id, set: { usuario: u.usuario, nombre: u.nombre, rol: u.rol, tema: u.tema } })
        espejados.add(u.id)
      },
      async guardarReloj() {
        const valor = reloj.guardado()
        await db
          .insert(tablaConfig)
          .values({ clave: CLAVE_RELOJ, valor })
          .onConflictDoUpdate({ target: tablaConfig.clave, set: { valor, actualizado: new Date() } })
      },
      cerrar() {
        cerrada ??= (async () => {
          const t = Date.now()
          simulador.parar()
          await simulador.esperar()
          await base.guardarReloj().catch((err) => log.warn('No pude guardar el reloj de la demo', err))
          await simulador.guardarAvance().catch(() => {})
          ctx.trabajos!.cerrar()
          cortarVivo(ctx)
          await ctx.trabajos!.esperarPedidos(t + 5_000)
          await ctx.trabajos!.esperarTrabajos(t + 8_000)
          // El seguimiento agrupa los análisis con un temporizador corto: que no corra contra la base cerrada.
          await new Promise((ok) => setTimeout(ok, 50))
          await database.close()
        })()
        return cerrada
      },
    }
    if (!filaReloj) await base.guardarReloj()
    log.info(`Base de la demo abierta en ${database.location} (${Date.now() - t0} ms).`)
    return base
  } catch (err) {
    await database.close().catch(() => {})
    throw err
  }
}

/** La primera vez: el depósito y los parámetros de lo real, y la flota de la demo. */
async function sembrar(ctx: Contexto, real: Contexto, odoo: OdooDemo): Promise<void> {
  const db = ctx.database.db
  const ya = await db.select({ id: depositos.id }).from(depositos).limit(1)
  if (ya.length) return
  const deps = await real.database.db.select().from(depositos)
  if (deps.length) for (const d of deps) await db.insert(depositos).values({ nombre: d.nombre, direccion: d.direccion, lat: d.lat, lng: d.lng, principal: d.principal })
  else await db.insert(depositos).values({ nombre: 'Parque Logístico Sur (PLS)', direccion: 'Carlos Pellegrini 1101, Dock Sud, Avellaneda', lat: -34.6383, lng: -58.3547, principal: true })
  const copiar = await real.database.db.select().from(tablaConfig).where(inArray(tablaConfig.clave, CLAVES_COPIADAS))
  for (const f of copiar) await db.insert(tablaConfig).values({ clave: f.clave, valor: f.valor }).onConflictDoNothing()

  await odoo.cambiar((m) => sembrarFlota(m, crearAzar(7)))
  await sincronizarOdoo(db, odoo, ctx.log, 'demo')
  // Lo que el Odoo no dice de los camiones (habilidades) va como lo cargaría alguien en Flota.
  for (const e of FLOTA) for (const v of e.vehiculos) if (v.habilidades.length) await db.update(vehiculos).set({ habilidades: v.habilidades }).where(eq(vehiculos.nombre, v.nombre))
  // Los rastreadores GPS de Sebigus (en el depósito, cargando): "Camiones en viaje" les da camión.
  await asegurarRastreadoresDemo(ctx)
  ctx.log.info('Demo nueva: depósito y parámetros copiados de lo real, flota y rastreadores de la demo cargados.')
}
