/**
 * Lo que se dibuja en el mapa de Destinos: todos los puntos (capa GeoJSON, son cientos), el elegido
 * como un pin que se arrastra para corregirlo, y los candidatos de una búsqueda.
 */
import type { FeatureCollection } from 'geojson'
import maplibregl from 'maplibre-gl'
import { useEffect, useMemo, useRef } from 'react'
import { useTema } from '@/lib/tema'
import { useCapa, useFuente, useMapa } from '@/mapa/Mapa'
import { CAPA_PUNTOS } from './clic'
import { ESTADOS_GEO, estadoGeo, type Candidato, type FilaDestino } from './tipos'

/** Los nombres de los destinos sobre el mapa, legibles en los dos temas. */
const ETIQUETAS = {
  dark: { 'text-color': '#a9abb9', 'text-halo-color': 'rgba(20,22,29,0.85)', 'text-halo-width': 1.2 },
  light: { 'text-color': '#4a4152', 'text-halo-color': 'rgba(255,255,255,0.92)', 'text-halo-width': 1.4 },
} as const

export function CapasDestinos({
  filas,
  elegidoId,
  alElegir,
}: {
  filas: FilaDestino[]
  elegidoId: number | null
  alElegir: (id: number) => void
}) {
  const { mapa } = useMapa()
  const tema = useTema()
  const fc = useMemo<FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: filas
        .filter((f) => f.destino.lat != null && f.destino.lng != null)
        .map((f) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [f.destino.lng!, f.destino.lat!] },
          properties: {
            id: f.destino.id,
            color: ESTADOS_GEO[estadoGeo(f.destino)].color,
            expreso: f.destino.esExpreso,
            elegido: f.destino.id === elegidoId,
            peso: Math.min(1, f.bultosPendientes / 300),
            nombre: f.destino.nombre,
          },
        })),
    }),
    [filas, elegidoId],
  )
  useFuente('libreta', fc)
  useCapa({
    id: 'libreta-halo',
    type: 'circle',
    source: 'libreta',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['get', 'peso'], 0, 9, 1, 22],
      'circle-color': ['get', 'color'],
      'circle-opacity': 0.16,
      'circle-blur': 0.5,
    },
  })
  useCapa({
    id: CAPA_PUNTOS,
    type: 'circle',
    source: 'libreta',
    filter: ['!', ['get', 'elegido']],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 3.5, 14, 7],
      'circle-color': ['get', 'color'],
      'circle-stroke-color': ['case', ['get', 'expreso'], '#00a8e2', '#ffffff'],
      'circle-stroke-width': ['case', ['get', 'expreso'], 2.5, 1.2],
    },
  })
  useCapa({
    id: 'libreta-nombre',
    type: 'symbol',
    source: 'libreta',
    minzoom: 13.5,
    filter: ['!', ['get', 'elegido']],
    layout: { 'text-field': ['get', 'nombre'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-max-width': 12, 'text-optional': true },
    // Siguen el tema (los tonos de --t-suave y --t-fondo de styles.css): en el claro, texto oscuro con halo blanco.
    paint: ETIQUETAS[tema],
  })

  // Clic en un punto: elegirlo. Cursor de mano encima.
  const elegir = useRef(alElegir)
  elegir.current = alElegir
  useEffect(() => {
    if (!mapa) return
    const clic = (e: maplibregl.MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id
      if (typeof id === 'number') elegir.current(id)
    }
    const entrar = () => (mapa.getCanvas().style.cursor = 'pointer')
    const salir = () => (mapa.getCanvas().style.cursor = '')
    mapa.on('click', CAPA_PUNTOS, clic)
    mapa.on('mouseenter', CAPA_PUNTOS, entrar)
    mapa.on('mouseleave', CAPA_PUNTOS, salir)
    return () => {
      mapa.off('click', CAPA_PUNTOS, clic)
      mapa.off('mouseenter', CAPA_PUNTOS, entrar)
      mapa.off('mouseleave', CAPA_PUNTOS, salir)
    }
  }, [mapa])
  return null
}

/** El pin del destino elegido: se arrastra para corregir el punto. */
export function PinArrastrable({
  posicion,
  color,
  editable,
  alSoltar,
}: {
  posicion: { lat: number; lng: number }
  color: string
  editable: boolean
  alSoltar: (p: { lat: number; lng: number }) => void
}) {
  const { mapa } = useMapa()
  const marcador = useRef<maplibregl.Marker | null>(null)
  const soltar = useRef(alSoltar)
  soltar.current = alSoltar

  useEffect(() => {
    if (!mapa) return
    const el = document.createElement('div')
    el.className = 'pin-destino'
    el.innerHTML = `<svg width="34" height="44" viewBox="0 0 34 44" aria-hidden="true"><path d="M17 43s14-14.6 14-26A14 14 0 0 0 3 17c0 11.4 14 26 14 26Z" fill="currentColor" stroke="white" stroke-width="2.2"/><circle cx="17" cy="17" r="5.2" fill="white"/></svg>`
    const m = new maplibregl.Marker({ element: el, anchor: 'bottom', draggable: true }).setLngLat([posicion.lng, posicion.lat]).addTo(mapa)
    m.on('dragend', () => {
      const p = m.getLngLat()
      soltar.current({ lat: p.lat, lng: p.lng })
    })
    marcador.current = m
    return () => {
      m.remove()
      marcador.current = null
    }
    // El marcador se crea una vez por mapa; posición, color y si se arrastra se actualizan abajo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapa])

  useEffect(() => {
    marcador.current?.setLngLat([posicion.lng, posicion.lat])
  }, [posicion.lat, posicion.lng])
  useEffect(() => {
    const m = marcador.current
    if (!m) return
    m.setDraggable(editable)
    m.getElement().style.color = color
    m.getElement().style.cursor = editable ? 'grab' : 'default'
  }, [color, editable])
  return null
}

/** Los candidatos de una búsqueda: numerados, el que se señala en la lista se agranda. */
export function CapaCandidatos({ candidatos, resaltado }: { candidatos: Candidato[]; resaltado: number | null }) {
  const fc = useMemo<FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: candidatos.map((c, i) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [c.lng, c.lat] },
        properties: { n: String(i + 1), activo: i === resaltado },
      })),
    }),
    [candidatos, resaltado],
  )
  useFuente('candidatos', fc)
  useCapa({
    id: 'candidatos-punto',
    type: 'circle',
    source: 'candidatos',
    paint: {
      'circle-radius': ['case', ['get', 'activo'], 13, 10],
      'circle-color': '#00a8e2',
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 2,
      'circle-opacity': ['case', ['get', 'activo'], 1, 0.85],
    },
  })
  useCapa({
    id: 'candidatos-numero',
    type: 'symbol',
    source: 'candidatos',
    layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-allow-overlap': true },
    paint: { 'text-color': '#ffffff' },
  })
  return null
}
