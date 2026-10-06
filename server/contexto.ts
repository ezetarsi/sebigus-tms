/**
 * Lo que comparten todas las rutas de la API: la base, la configuración, el logger y los servicios
 * (Odoo, geocodificación, motor de ruteo y el bus de eventos en vivo).
 */
import type { Database } from './db/client'
import type { Config } from './config'
import type { Logger } from './log'
import type { Bus } from './bus'
import type { OdooTms } from './odoo/tipos'
import type { Geocodificador, MotorRuteo } from './geo/tipos'
import type { Rol } from './db/schema'
import type { Trabajos } from './trabajos'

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
  /** Pedidos y trabajos en segundo plano en curso: el servidor los espera al apagarse (ver trabajos.ts). */
  trabajos?: Trabajos
}
