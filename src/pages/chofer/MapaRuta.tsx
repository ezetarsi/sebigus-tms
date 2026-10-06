/**
 * El mapa del chofer: su ruta del día, las paradas numeradas (magenta la que toca, gris lo por hacer,
 * verde entregada, rojo no entregada: nunca el color de la jornada) y dónde está él. Sin señal el mapa
 * base no carga, pero la tarjeta y la lista siguen andando.
 *
 * Sin los botones +/− (en el celular se pellizca, y con el mapa chico tapaban "Dónde estoy"). Mientras el
 * chofer no lo mueva con el dedo, el mapa vuelve a mostrar toda la ruta cuando cambia de alto (al iniciar,
 * la tarjeta crece y el mapa se achica).
 */
import type { Feature, FeatureCollection, LineString, Point } from 'geojson'
import { Crosshair, Maximize2 } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import type { Map as MapaML } from 'maplibre-gl'
import { encuadrar, Mapa, useCapa, useFuente, useMapa } from '@/mapa/Mapa'
import type { MiJornada, PosicionChofer } from '@shared/chofer'
import { todasLasParadas } from './estado'
import { coloresEstado, puntosDelMapa } from './puntos'

/** Margen del encuadre: arriba a la derecha están los botones y abajo la tarjeta tapa un poco. */
const MARGEN = { top: 50, right: 76, bottom: 50, left: 40 }

function puntosDeLaRuta(j: MiJornada): [number, number][] {
  const ps = todasLasParadas(j).filter((p) => p.destino.lat != null && p.destino.lng != null)
  return [[j.deposito.lng, j.deposito.lat], ...ps.map((p) => [p.destino.lng!, p.destino.lat!] as [number, number])]
}

function Capas({ j, actualId, yo, oscuro, manual }: { j: MiJornada; actualId: number | null; yo: PosicionChofer | null; oscuro: boolean; manual: React.RefObject<boolean> }) {
  const { mapa } = useMapa()
  const ps = useMemo(() => todasLasParadas(j), [j])
  const colores = coloresEstado(oscuro)

  const ruta = useMemo<FeatureCollection<LineString>>(() => {
    const lineas: [number, number][][] = j.geometria?.length
      ? j.geometria
      : j.vueltas.map((v) => [[j.deposito.lng, j.deposito.lat] as [number, number], ...v.paradas.filter((p) => p.destino.lat != null).map((p) => [p.destino.lng!, p.destino.lat!] as [number, number])])
    return { type: 'FeatureCollection', features: lineas.filter((l) => l.length > 1).map((coordinates, i) => ({ type: 'Feature', properties: { vuelta: i + 1 }, geometry: { type: 'LineString', coordinates } })) }
  }, [j.geometria, j.vueltas, j.deposito])

  const puntos = useMemo<FeatureCollection<Point>>(
    () => ({
      type: 'FeatureCollection',
      features: puntosDelMapa(ps, actualId).map((g) => ({
        type: 'Feature',
        properties: { n: g.etiqueta, estado: g.estado, actual: g.actual ? 1 : 0, relevancia: g.relevancia, largo: g.etiqueta.length },
        geometry: { type: 'Point', coordinates: [g.lng, g.lat] },
      })),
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
    // Lo más importante arriba: la que toca tapa a las cerradas de al lado.
    layout: { 'circle-sort-key': ['get', 'relevancia'] },
    paint: {
      // Un grupo ("1-3·5") necesita un círculo más grande para que entren sus números.
      'circle-radius': ['+', ['case', ['==', ['get', 'actual'], 1], 19, 14], ['*', 3.2, ['max', 0, ['-', ['get', 'largo'], 2]]]],
      'circle-color': ['match', ['get', 'estado'], 'actual', colores.actual, 'en_destino', colores.en_destino, 'entregada', colores.entregada, 'no_entregada', colores.no_entregada, colores.pendiente],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': ['case', ['==', ['get', 'actual'], 1], 4, 2.5],
    },
  })
  useCapa({
    id: 'ch-paradas-n',
    type: 'symbol',
    source: 'ch-paradas',
    layout: {
      'text-field': ['get', 'n'],
      'text-font': ['Noto Sans Bold'],
      'text-size': ['case', ['==', ['get', 'actual'], 1], 16, 13],
      // Si dos círculos se pisan (mapa muy alejado), se lee el número del más importante y no un "1/2/3" encimado.
      'symbol-sort-key': ['-', 0, ['get', 'relevancia']],
      'text-allow-overlap': false,
      'text-ignore-placement': false,
      // Choca con el número de un círculo que se le encima, no sólo si las letras se tocan.
      'text-padding': 7,
    },
    paint: { 'text-color': '#ffffff' },
  })
  useCapa({ id: 'ch-yo-halo', type: 'circle', source: 'ch-yo', paint: { 'circle-radius': 24, 'circle-color': '#00a8e2', 'circle-opacity': 0.18 } })
  useCapa({ id: 'ch-yo', type: 'circle', source: 'ch-yo', paint: { 'circle-radius': 9, 'circle-color': '#00a8e2', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 } })

  // Encuadre: toda la ruta al abrir, y de nuevo cada vez que el mapa cambia de alto mientras el chofer no lo
  // haya movido con el dedo (al iniciar, la tarjeta crece y el mapa se achica a la mitad).
  const coords = useMemo(() => puntosDeLaRuta(j), [j])
  const ultimas = useRef(coords)
  ultimas.current = coords
  const encuadrado = useRef(false)
  useEffect(() => {
    if (!mapa || encuadrado.current) return
    encuadrar(mapa, coords, MARGEN)
    encuadrado.current = true
  }, [mapa, coords])
  useEffect(() => {
    if (!mapa) return
    let espera: ReturnType<typeof setTimeout> | undefined
    let alto = mapa.getContainer().clientHeight
    const tocado = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) manual.current = true
    }
    const alCambiarTamano = () => {
      const nuevo = mapa.getContainer().clientHeight
      if (Math.abs(nuevo - alto) < 8) return
      alto = nuevo
      clearTimeout(espera)
      espera = setTimeout(() => !manual.current && encuadrar(mapa, ultimas.current, MARGEN), 120)
    }
    mapa.on('dragstart', tocado)
    mapa.on('zoomstart', tocado)
    mapa.on('resize', alCambiarTamano)
    return () => {
      clearTimeout(espera)
      mapa.off('dragstart', tocado)
      mapa.off('zoomstart', tocado)
      mapa.off('resize', alCambiarTamano)
    }
  }, [mapa, manual])

  return null
}

export function MapaRuta({ j, actualId, yo, oscuro = false }: { j: MiJornada; actualId: number | null; yo: PosicionChofer | null; oscuro?: boolean }) {
  const mapaRef = useRef<MapaML | null>(null)
  /** El chofer movió o acercó el mapa con el dedo: no se lo reencuadra solo. */
  const manual = useRef(false)
  const verTodo = () => {
    const m = mapaRef.current
    if (!m) return
    manual.current = false
    encuadrar(m, puntosDeLaRuta(j), MARGEN)
  }
  const irAMi = () => {
    if (!yo || !mapaRef.current) return
    manual.current = true
    mapaRef.current.easeTo({ center: [yo.lng, yo.lat], zoom: Math.max(mapaRef.current.getZoom(), 14), duration: 500 })
  }
  return (
    // Sin los +/− del mapa (se pellizca): con el mapa chico se encimaban con "Dónde estoy".
    <div className="relative h-full w-full [&_.maplibregl-ctrl-group]:hidden">
      <Mapa alCrear={(m) => (mapaRef.current = m)} zoom={11}>
        <Capas j={j} actualId={actualId} yo={yo} oscuro={oscuro} manual={manual} />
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
