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
  /** Por qué hay que mirarla ("la dirección no dice la localidad", "queda fuera del AMBA"…). */
  motivo?: string
  /** Partido o comuna donde cayó. */
  departamento?: string
}

/** Un resultado posible para que el analista elija (búsqueda de Destinos). */
export type CandidatoGeo = LatLng & {
  etiqueta: string
  precision: PrecisionGeo
  fuente: 'georef' | 'nominatim'
  departamento?: string
  provincia?: string
}

export interface Geocodificador {
  /**
   * sinCache: vuelve a preguntar aunque esté en el caché ("volver a geocodificar").
   * estricto: si algún proveedor no respondió, lanza en vez de devolver lo que haya (para no
   * corregir un punto guardado con un resultado a medias).
   */
  geocodificar(d: DireccionGeo, opciones?: { sinCache?: boolean; estricto?: boolean }): Promise<ResultadoGeo | null>
  /** Varios candidatos para un texto libre (opcional: los dobles de prueba no lo necesitan). */
  buscar?(q: string, max?: number): Promise<CandidatoGeo[]>
}

/**
 * Lo que devuelve un motor. `estimada`: no es la respuesta de OSRM (no respondió o rechazó el pedido)
 * sino la estimación por distancia (o la línea recta): sirve para seguir trabajando, pero nadie la
 * guarda como si fuera de OSRM (ver esEstimada en motores.ts).
 */
export type MatrizMotor = Matriz & { estimada?: boolean }
export type GeometriaMotor = [number, number][] & { estimada?: boolean }

export interface MotorRuteo {
  /** 'osrm', 'osrm-demo' o 'distancia'. */
  readonly nombre: string
  /** Matriz completa entre los puntos (en el orden dado). Segundos y metros en calle libre. */
  matriz(puntos: LatLng[]): Promise<MatrizMotor>
  /**
   * Tabla rectangular origenes × destinos (duracion[i][j] de origenes[i] a destinos[j]). Opcional:
   * permite agrandar una matriz ya calculada pidiendo sólo las filas y columnas nuevas.
   */
  tabla?(origenes: LatLng[], destinos: LatLng[]): Promise<MatrizMotor>
  /** Recorrido por calle que pasa por los puntos en orden: [[lng, lat], …]. */
  geometria(puntos: LatLng[]): Promise<GeometriaMotor>
}
