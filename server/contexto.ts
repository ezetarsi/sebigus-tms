/**
 * Lo que comparten todas las rutas de la API: la base, la configuración, el logger y los servicios
 * (Odoo, geocodificación, motor de ruteo y el bus de eventos en vivo).
 */
import type { Context } from 'hono'
import type { Database } from './db/client'
import type { Config } from './config'
import type { Logger } from './log'
import type { Bus } from './bus'
import type { OdooTms } from './odoo/tipos'
import type { Geocodificador, MotorRuteo } from './geo/tipos'
import type { Rol } from './db/schema'
import type { Trabajos } from './trabajos'
import type { ModoDemo } from './demo/modo'

export type UsuarioSesion = { id: number; usuario: string; nombre: string; rol: Rol; tema: string }

/**
 * Un chofer autenticado con el código de su jornada. `revocado`: la jornada terminó y el token quedó revocado
 * (sólo ve cómo quedó y manda lo que hizo antes de esa hora; ver auth.ts). `desfaseMs`: cuánto atrasa su reloj.
 */
export type ChoferSesion = { jornadaId: number; tokenHash: string; revocado?: Date | null; desfaseMs?: number | null }

export type AppEnv = {
  Variables: {
    usuario?: UsuarioSesion
    chofer?: ChoferSesion
  }
}

/**
 * Quién es el usuario cuando la sesión no vive en esta base (la del modo demo, server/demo): lo autenticó la app
 * real y el despachador lo pasa por un canal interno que el cliente no puede escribir.
 */
export type IdentidadExterna = {
  /** El usuario de esta petición (null = sin sesión, o una sesión que no está en el modo de esta base). */
  deLaPeticion(c: Context<AppEnv>): UsuarioSesion | null
  /** ¿Esa cookie sigue siendo una sesión vigente en el modo de esta base? (Los streams de /api/vivo la revisan.) */
  sigueVigente(token: string | undefined): Promise<boolean>
}

export type Contexto = {
  database: Database
  config: Config
  log: Logger
  bus: Bus
  odoo: OdooTms
  geocodificador: Geocodificador
  motor: MotorRuteo
  /** Reloj (los tests fijan el día del plan); si no está, la hora de verdad. */
  ahora?: () => Date
  /**
   * El reloj del modo demo (acelerable: x1, x5, x20). Si está, lo usa todo lo que depende de "ahora" en En vivo y en
   * la app del chofer (posiciones, latidos, marcas, el seguimiento y sus alertas); si no, la hora de verdad. Ver ahoraDe.
   */
  reloj?: () => Date
  /** En la base de la demo: su reloj con la velocidad y si está en pausa (la app del chofer de la demo lo sigue). */
  relojDemo?: () => { ahora: number; velocidad: number; pausado: boolean }
  /** Pedidos y trabajos en segundo plano en curso: el servidor los espera al apagarse (ver trabajos.ts). */
  trabajos?: Trabajos
  /**
   * Es la base del modo demo (server/demo): los códigos de jornada empiezan con 9 y los tokens de los teléfonos con
   * PREFIJO_TOKEN_DEMO, así el despachador manda a la demo la app del chofer sin sesión de usuario.
   */
  esDemo?: boolean
  /** La identidad viene de afuera (la base de la demo no tiene sesiones). */
  identidad?: IdentidadExterna
  /** El modo demo de este servidor (sólo en el contexto real: lo usan las rutas /api/demo/*). */
  demo?: ModoDemo
}

/** La hora de En vivo y de la app del chofer: la del reloj de la demo en su base, la de verdad en la real. */
export function ahoraDe(ctx: { reloj?: () => Date }): Date {
  return ctx.reloj?.() ?? new Date()
}
