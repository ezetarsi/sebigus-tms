/**
 * Registro de los módulos de la API. Cada módulo vive en su carpeta y exporta una función
 * `registrar…(app, ctx)`. Para sumar uno: importarlo y agregarlo a la lista (una línea).
 */
import type { Hono } from 'hono'
import type { AppEnv, Contexto } from './contexto'
import { registrarSistema } from './rutas/sistema'
import { registrarPedidos } from './rutas/pedidos'
import { registrarVivo } from './rutas/vivo'
import { registrarChofer } from './chofer'
import { registrarMonitor } from './vivo'

export type Modulo = (app: Hono<AppEnv>, ctx: Contexto) => void

export const MODULOS: Modulo[] = [
  registrarSistema,
  registrarPedidos,
  registrarVivo,
  registrarChofer,
  registrarMonitor,
  // planes (planificador), chofer, flota, costos, integraciones: se suman acá.
]
