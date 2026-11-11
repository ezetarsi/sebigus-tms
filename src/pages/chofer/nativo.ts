/**
 * Lo nativo de la app Android "Rutas Sebigus" (Capacitor). En el navegador nada de esto existe y la
 * app usa lo de la web (watchPosition, input de foto).
 *
 * Rastreo: plugin propio (android/app/src/main/java/ar/com/sebigus/tms/RastreoPlugin.kt). Un
 * servicio en primer plano con el GPS del sistema (FusedLocationProvider) que guarda las posiciones
 * en el teléfono y las manda en lotes a /api/chofer/posiciones con el token del dispositivo, aunque
 * la pantalla esté apagada o la app en segundo plano. Arranca con "Iniciar" y deja de medir con
 * "Terminé", al salir de la jornada, cuando vence el código o cuando pasó el día del plan.
 *
 * Escaner: plugin propio (EscanerPlugin.kt) para leer el QR de la hoja de ruta al entrar.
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

/**
 * Por qué el GPS nativo dejó de registrar: Terminé, el token del dispositivo venció (401), cerró el día
 * de la jornada sin que nadie tocara Terminé, o el servidor dice que la jornada ya terminó.
 */
export type FinRastreo = 'terminada' | 'codigo_vencido' | 'fin_del_dia' | 'cerrada'

export type EstadoRastreo = {
  activo: boolean
  /** Posiciones guardadas en el teléfono que todavía no se mandaron (de esta jornada o de una anterior). */
  pendientes: number
  ultimoEnvio: number | null
  ultimaPosicion: PosicionChofer | null
  permiso: PermisoUbicacion
  fin: FinRastreo | null
}

/**
 * concedido: ubicación precisa. aproximada: el chofer eligió "aproximada" (Android 12+) y los puntos no
 * sirven. denegado: Android ya no muestra el diálogo (hay que ir a Ajustes). preguntar: todavía no.
 */
export type PermisoUbicacion = 'concedido' | 'aproximada' | 'denegado' | 'preguntar'

export interface RastreoPlugin {
  /** Pide permiso de ubicación (y de notificaciones, para el aviso fijo del servicio). */
  pedirPermisos(): Promise<{ ubicacion: PermisoUbicacion }>
  /** `hasta`: ms en que deja de registrar solo (el cierre del día de la jornada). */
  iniciar(opciones: { api: string; token: string; jornadaId: number; intervaloSeg?: number; hasta?: number }): Promise<EstadoRastreo>
  /**
   * Deja de medir. Lo que quedó en el teléfono se manda igual (ya, o cuando vuelva la señal, aunque la
   * app esté cerrada): la web lo llama apenas el chofer toca Terminé o sale, sin esperar señal.
   */
  detener(): Promise<EstadoRastreo>
  estado(): Promise<EstadoRastreo>
  /** Manda ya lo pendiente (al recuperar señal). */
  enviarAhora(): Promise<EstadoRastreo>
  /** Los ajustes de la app, para dar el permiso que Android ya no pregunta (o la ubicación precisa). */
  abrirAjustes(): Promise<void>
  addListener(evento: 'posicion', fn: (p: PosicionChofer) => void): Promise<PluginListenerHandle>
  /** Al volver a la app (p. ej. de Ajustes): si dio el permiso, el GPS ya arrancó. */
  addListener(evento: 'estado', fn: (e: EstadoRastreo) => void): Promise<PluginListenerHandle>
}

export const Rastreo = registerPlugin<RastreoPlugin>('Rastreo')

/**
 * Escáner del QR de la hoja de ruta (EscanerPlugin.kt): el de Google (ML Kit), que abre su propia cámara.
 * Rechaza si el teléfono no tiene Google Play Services o el módulo todavía se está bajando.
 */
export interface EscanerPlugin {
  escanear(): Promise<{ texto?: string; cancelado?: boolean }>
}

export const Escaner = registerPlugin<EscanerPlugin>('Escaner')
