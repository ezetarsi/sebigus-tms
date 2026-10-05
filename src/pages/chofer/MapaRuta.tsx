/**
 * El mapa del chofer: su ruta del día, las paradas numeradas (verde entregada, rojo no entregada) y
 * dónde está él. Sin señal el mapa base no carga, pero la tarjeta y la lista siguen andando.
 */
import type { Feature, FeatureCollection, LineString, Point } from 'geojson'
import { Crosshair, Maximize2 } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { encuadrar, Mapa, useCapa, useFuente, useMapa } from '@/mapa/Mapa'
import type { MiJornada, PosicionChofer } from '@shared/chofer'
import { todasLasParadas } from './estado'

/** Margen del encuadre: arriba a la derecha están los botones y abajo la tarjeta tapa un poco. */
const MARGEN = { top: 50, right: 76, bottom: 50, left: 40 }

const COLOR_ESTADO = (color: string) =>
  ['match', ['get', 'estado'], 'entregada', '#41ab34', 'parcial', '#41ab34', 'no_entregada', '#ef4444', 'en_destino', '#f08a01', color] as unknown as string

function Capas({ j, actualId, yo }: { j: MiJornada; actualId: number | null; yo: PosicionChofer | null }) {
  const { mapa } = useMapa()
  const ps = useMemo(() => todasLasParadas(j), [j])

  const ruta = useMemo<FeatureCollection<LineString>>(() => {
    const lineas: [number, number][][] = j.geometria?.length
      ? j.geometria
      : j.vueltas.map((v) => [[j.deposito.lng, j.deposito.lat] as [number, number], ...v.paradas.filter((p) => p.destino.lat != null).map((p) => [p.destino.lng!, p.destino.lat!] as [number, number])])
    return { type: 'FeatureCollection', features: lineas.filter((l) => l.length > 1).map((coordinates, i) => ({ type: 'Feature', properties: { vuelta: i + 1 }, geometry: { type: 'LineString', coordinates } })) }
  }, [j.geometria, j.vueltas, j.deposito])

  const puntos = useMemo<FeatureCollection<Point>>(
    () => ({
      type: 'FeatureCollection',
      features: ps
        .filter((p) => p.destino.lat != null && p.destino.lng != null)
        .map((p, i) => ({ type: 'Feature', properties: { n: String(i + 1), estado: p.estado, actual: p.id === actualId ? 1 : 0 }, geometry: { type: 'Point', coordinates: [p.destino.lng!, p.destino.lat!] } })),
    }),
    [ps, actualId],
  )
  const deposito = useMemo<Feature<Point>>(() => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [j.deposito.lng, j.deposito.lat] } }), [j.deposito])
  const miPunto = useMemo<FeatureCollection<Point>>(
    () => ({ type: 'FeatureCollection', features: yo ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [yo.lng, yo.lat] } }] : [] }),
    [yo],
  )

  useFuente('ch-ruta', ruta)
  useFuente('ch-paradas', puntos)
  useFuente('ch-deposito', deposito)
  useFuente('ch-yo', miPunto)

  useCapa({ id: 'ch-ruta-borde', type: 'line', source: 'ch-ruta', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 9, 'line-opacity': 0.55 } })
  useCapa({ id: 'ch-ruta', type: 'line', source: 'ch-ruta', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': j.color, 'line-width': 5, 'line-opacity': 0.9 } })
  useCapa({ id: 'ch-deposito', type: 'circle', source: 'ch-deposito', paint: { 'circle-radius': 11, 'circle-color': '#2a2230', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 } })
  useCapa({
    id: 'ch-paradas',
    type: 'circle',
    source: 'ch-paradas',
    paint: {
      'circle-radius': ['case', ['==', ['get', 'actual'], 1], 19, 14],
      'circle-color': COLOR_ESTADO(j.color),
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': ['case', ['==', ['get', 'actual'], 1], 4, 2.5],
    },
  })
  useCapa({
    id: 'ch-paradas-n',
    type: 'symbol',
    source: 'ch-paradas',
    layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': ['case', ['==', ['get', 'actual'], 1], 16, 13], 'text-allow-overlap': true, 'text-ignore-placement': true },
    paint: { 'text-color': '#ffffff' },
  })
  useCapa({ id: 'ch-yo-halo', type: 'circle', source: 'ch-yo', paint: { 'circle-radius': 24, 'circle-color': '#00a8e2', 'circle-opacity': 0.18 } })
  useCapa({ id: 'ch-yo', type: 'circle', source: 'ch-yo', paint: { 'circle-radius': 9, 'circle-color': '#00a8e2', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 } })

  // Encuadre inicial: toda la ruta.
  const encuadrado = useRef(false)
  useEffect(() => {
    if (!mapa || encuadrado.current) return
    const coords = [[j.deposito.lng, j.deposito.lat] as [number, number], ...puntos.features.map((f) => f.geometry.coordinates as [number, number])]
    encuadrar(mapa, coords, MARGEN)
    encuadrado.current = true
  }, [mapa, puntos, j.deposito])

  return null
}

export function MapaRuta({ j, actualId, yo }: { j: MiJornada; actualId: number | null; yo: PosicionChofer | null }) {
  const mapaRef = useRef<import('maplibre-gl').Map | null>(null)
  const verTodo = () => {
    const m = mapaRef.current
    if (!m) return
    const ps = todasLasParadas(j).filter((p) => p.destino.lat != null)
    encuadrar(m, [[j.deposito.lng, j.deposito.lat], ...ps.map((p) => [p.destino.lng!, p.destino.lat!] as [number, number])], MARGEN)
  }
  const irAMi = () => {
    if (yo && mapaRef.current) mapaRef.current.easeTo({ center: [yo.lng, yo.lat], zoom: Math.max(mapaRef.current.getZoom(), 14), duration: 500 })
  }
  return (
    <div className="relative h-full w-full">
      <Mapa alCrear={(m) => (mapaRef.current = m)} zoom={11}>
        <Capas j={j} actualId={actualId} yo={yo} />
      </Mapa>
      <div className="absolute top-3 right-3 flex flex-col gap-2">
        <button onClick={verTodo} className="vidrio flex size-12 items-center justify-center rounded-2xl text-texto shadow-flota active:scale-95" aria-label="Ver toda la ruta">
          <Maximize2 className="size-5" />
        </button>
        {yo && (
          <button onClick={irAMi} className="vidrio flex size-12 items-center justify-center rounded-2xl text-celeste shadow-flota active:scale-95" aria-label="Dónde estoy">
            <Crosshair className="size-5" />
          </button>
        )}
      </div>
    </div>
  )
}
