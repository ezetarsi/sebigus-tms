/**
 * El borde de la zona de reparto (Configuración → Zona de reparto) sobre el mapa: una línea punteada celeste y un
 * velo muy suave afuera, para que se vea de un vistazo qué queda fuera del ruteo. Ponerla antes que las demás capas
 * (queda abajo de los puntos).
 */
import type { Feature, FeatureCollection } from 'geojson'
import { useMemo } from 'react'
import type { Poligonos, RespuestaZona } from '@shared/alcance'
import { useDatos } from '@/lib/useDatos'
import { useVivo } from '@/lib/vivo'
import { useCapa, useFuente } from './Mapa'

/** La zona en uso; se actualiza sola si alguien la cambia en Configuración. */
export function useZona() {
  const r = useDatos<RespuestaZona>('/api/zona')
  useVivo(['pedidos'], (e) => {
    if (e.tipo === 'zona-cambiada') void r.recargar()
  })
  return r
}

/** Un rectángulo enorme con la zona como hueco: el velo de "afuera". */
function velo(poligonos: Poligonos): Feature {
  const mundo: [number, number][] = [
    [-80, -60],
    [-40, -60],
    [-40, -15],
    [-80, -15],
    [-80, -60],
  ]
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [mundo, ...poligonos.map((p) => p[0])] } }
}

export function CapaZona({ poligonos, id = 'zona', velado = true }: { poligonos: Poligonos | null | undefined; id?: string; velado?: boolean }) {
  const borde = useMemo<FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: (poligonos ?? []).flatMap((p) => p.map((anillo) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: anillo } }))),
    }),
    [poligonos],
  )
  const fuera = useMemo<FeatureCollection>(() => ({ type: 'FeatureCollection', features: poligonos?.length && velado ? [velo(poligonos)] : [] }), [poligonos, velado])
  useFuente(`${id}-fuera`, fuera)
  useFuente(`${id}-borde`, borde)
  useCapa({ id: `${id}-velo`, type: 'fill', source: `${id}-fuera`, paint: { 'fill-color': '#1b1d26', 'fill-opacity': 0.22 } })
  useCapa({
    id: `${id}-linea`,
    type: 'line',
    source: `${id}-borde`,
    layout: { 'line-join': 'round' },
    paint: { 'line-color': '#00a8e2', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.2, 13, 2.2], 'line-opacity': 0.75, 'line-dasharray': [3, 2] },
  })
  return null
}
