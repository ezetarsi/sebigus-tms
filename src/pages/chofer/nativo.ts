/**
 * Lo nativo de la app Android "Rutas Sebigus" (Capacitor). En el navegador nada de esto existe y la
 * app usa lo de la web (watchPosition, input de foto).
 *
 * Rastreo: plugin propio (android/app/src/main/java/ar/com/sebigus/tms/RastreoPlugin.kt). Un
 * servicio en primer plano con el GPS del sistema (FusedLocationProvider) que guarda las posiciones
 * en el teléfono y las manda en lotes a /api/chofer/posiciones con el token del dispositivo, aunque
 * la pantalla esté apagada o la app en segundo plano. Arranca con "Iniciar" y deja de medir con
 * "Terminé", al salir de la jornada, cuando vence el código o cuando pasó el día del plan.
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { PosicionChofer } from '@shared/chofer'

export function esNativo(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

export type EstadoRastreo = {
  activo: boolean
  /** Posiciones guardadas en el teléfono que todavía no se mandaron. */
  pendientes: number
  ultimoEnvio: number | null
  ultimaPosicion: PosicionChofer | null
  permiso: 'concedido' | 'denegado' | 'preguntar'
}

export interface RastreoPlugin {
  /** Pide permiso de ubicación (y de notificaciones, para el aviso fijo del servicio). */
  pedirPermisos(): Promise<{ ubicacion: 'concedido' | 'denegado' | 'preguntar' }>
  iniciar(opciones: { api: string; token: string; jornadaId: number; intervaloSeg?: number }): Promise<EstadoRastreo>
  /**
   * Deja de medir. Lo que quedó guardado en el teléfono (sin señal) lo tiene que terminar de mandar el
   * servicio por su cuenta: la web lo llama apenas el chofer toca Terminé o sale, sin esperar señal.
   */
  detener(): Promise<EstadoRastreo>
  estado(): Promise<EstadoRastreo>
  /** Manda ya lo pendiente (al recuperar señal). */
  enviarAhora(): Promise<EstadoRastreo>
  addListener(evento: 'posicion', fn: (p: PosicionChofer) => void): Promise<PluginListenerHandle>
}

export const Rastreo = registerPlugin<RastreoPlugin>('Rastreo')
