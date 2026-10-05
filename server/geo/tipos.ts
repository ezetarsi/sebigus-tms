/**
 * Geocodificación (dirección → punto) y motor de ruteo (matriz de tiempos y dibujo de rutas).
 */
import type { Matriz } from '../../shared/optimizador/tipos'

export type LatLng = { lat: number; lng: number }

export type DireccionGeo = {
  /** La dirección como viene de Odoo ("Av. Crovara 101, 1766, La Tablada"). */
  texto: string
  calle?: string | null
  localidad?: string | null
  cp?: string | null
  provincia?: string | null
}

export type PrecisionGeo = 'exacta' | 'calle' | 'localidad'

export type ResultadoGeo = LatLng & {
  fuente: 'georef' | 'nominatim' | 'cache'
  precision: PrecisionGeo
  /** Cómo la entendió el proveedor ("AV CROVARA 101, La Matanza, Buenos Aires"). */
  normalizada?: string
  /** Hubo que adivinar algo: que la mire una persona. */
  dudosa: boolean
}

export interface Geocodificador {
  geocodificar(d: DireccionGeo): Promise<ResultadoGeo | null>
}

export interface MotorRuteo {
  /** 'osrm', 'osrm-demo' o 'distancia'. */
  readonly nombre: string
  /** Matriz completa entre los puntos (en el orden dado). Segundos y metros en calle libre. */
  matriz(puntos: LatLng[]): Promise<Matriz>
  /**
   * Tabla rectangular origenes × destinos (duracion[i][j] de origenes[i] a destinos[j]). Opcional:
   * permite agrandar una matriz ya calculada pidiendo sólo las filas y columnas nuevas.
   */
  tabla?(origenes: LatLng[], destinos: LatLng[]): Promise<Matriz>
  /** Recorrido por calle que pasa por los puntos en orden: [[lng, lat], …]. */
  geometria(puntos: LatLng[]): Promise<[number, number][]>
}
