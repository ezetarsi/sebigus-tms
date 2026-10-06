/**
 * Registro de los módulos de la API. Cada módulo vive en su carpeta y exporta una función
 * `registrar…(app, ctx)`. Para sumar uno: importarlo y agregarlo a la lista (una línea).
 */
import type { Hono } from 'hono'
import type { AppEnv, Contexto } from './contexto'
import { registrarSistema } from './rutas/sistema'
import { registrarPedidos } from './rutas/pedidos'
import { registrarVivo } from './rutas/vivo'
import { registrarCostos } from './costos'
import { registrarFlota } from './flota'
import { registrarConfiguracion } from './configuracion'
import { registrarDestinos } from './destinos'
import { registrarIntegraciones } from './integraciones'
import { registrarPlanes } from './planes'
import { registrarChofer } from './chofer'
import { registrarMonitor } from './vivo'
import { registrarZona } from './zona'
import { registrarDemo } from './demo/rutas'
import { registrarRastreo } from './rastreo'

export type Modulo = (app: Hono<AppEnv>, ctx: Contexto) => void

export const MODULOS: Modulo[] = [
  registrarSistema,
  registrarPedidos,
  registrarVivo,
  registrarCostos,
  registrarFlota,
  registrarConfiguracion,
  registrarDestinos,
  registrarIntegraciones,
  registrarPlanes,
  registrarChofer,
  registrarMonitor,
  registrarZona,
  registrarDemo,
  registrarRastreo,
]
