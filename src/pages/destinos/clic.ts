/**
 * El clic en el mapa de Destinos: sobre un punto elige ese destino (CapasDestinos); en otro lado, si
 * el elegido no tiene punto, lo marca ahí (MarcarConClic). MapLibre le pasa el mismo clic a los dos
 * oyentes: el de marcar tiene que dejar pasar los que caen sobre un punto, o el destino recién
 * elegido se queda con un "punto nuevo sin guardar" en el lugar del clic.
 */
import type { Map as MapaML } from 'maplibre-gl'

/** La capa de los puntos de la libreta (los que se eligen con un clic). */
export const CAPA_PUNTOS = 'libreta-punto'

type Punto = { x: number; y: number }
/** Lo que se usa del mapa (así se prueba sin MapLibre). */
export type MapaConsultable = {
  getLayer(id: string): unknown
  queryRenderedFeatures(punto: Punto, opciones: { layers: string[] }): unknown[]
}
export type ClicMapa = { point: Punto; lngLat: { lat: number; lng: number } }

/** El mapa de MapLibre visto como MapaConsultable. */
export function consultable(mapa: MapaML): MapaConsultable {
  return { getLayer: (id) => mapa.getLayer(id), queryRenderedFeatures: (p, opciones) => mapa.queryRenderedFeatures([p.x, p.y], opciones) }
}

/** ¿El clic cayó sobre el punto de un destino? */
export function clicSobreUnDestino(mapa: MapaConsultable, punto: Punto): boolean {
  return !!mapa.getLayer(CAPA_PUNTOS) && mapa.queryRenderedFeatures(punto, { layers: [CAPA_PUNTOS] }).length > 0
}

/** El oyente de "hacé clic donde está": marca el punto salvo que el clic sea para elegir otro destino. */
export function clicParaMarcar(mapa: MapaConsultable, alMarcar: (p: { lat: number; lng: number }) => void): (e: ClicMapa) => void {
  return (e) => {
    if (clicSobreUnDestino(mapa, e.point)) return
    alMarcar({ lat: e.lngLat.lat, lng: e.lngLat.lng })
  }
}
