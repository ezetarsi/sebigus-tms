/**
 * Mapa base (MapLibre GL + teselas vectoriales de OpenFreeMap, sin clave). Oscuro o claro según el
 * tema del mapa (lib/tema: el de la interfaz, salvo que se haya elegido otro para el mapa). Los hijos agregan fuentes y capas con useFuente / useCapa: se vuelven a poner solas cuando
 * cambia el estilo (cambio de tema).
 *
 *   <Mapa>
 *     <MisCapas />   // usa useMapa(), useFuente('paradas', geojson), useCapa({...})
 *   </Mapa>
 */
import type { Feature, FeatureCollection } from 'geojson'
import maplibregl, { type LayerSpecification, type Map as MapaML, type SourceSpecification } from 'maplibre-gl'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { suscribirTemaMapa, temaMapaActual } from '@/lib/tema'
import { creditosEnCastellano } from './creditos'

export const ESTILOS = {
  dark: 'https://tiles.openfreemap.org/styles/dark',
  light: 'https://tiles.openfreemap.org/styles/positron',
} as const

/** AMBA. */
export const CENTRO_INICIAL: [number, number] = [-58.45, -34.63]

/** Los textos de MapLibre (pistas de los botones, el nombre del mapa para los lectores de pantalla…) en castellano. */
export const TEXTOS_MAPA: Record<string, string> = {
  'AttributionControl.ToggleAttribution': 'Mostrar u ocultar los créditos del mapa',
  'AttributionControl.MapFeedback': 'Avisar un error en el mapa',
  'FullscreenControl.Enter': 'Pantalla completa',
  'FullscreenControl.Exit': 'Salir de pantalla completa',
  'GeolocateControl.FindMyLocation': 'Dónde estoy',
  'GeolocateControl.LocationNotAvailable': 'No se puede saber dónde estás',
  'LogoControl.Title': 'Logo de MapLibre',
  'Map.Title': 'Mapa',
  'Marker.Title': 'Marcador',
  'NavigationControl.ResetBearing': 'Arrastrá para girar el mapa; clic para volver al norte',
  'NavigationControl.ZoomIn': 'Acercar',
  'NavigationControl.ZoomOut': 'Alejar',
  'Popup.Close': 'Cerrar',
  'ScaleControl.Feet': 'pies',
  'ScaleControl.Meters': 'm',
  'ScaleControl.Kilometers': 'km',
  'ScaleControl.Miles': 'millas',
  'ScaleControl.NauticalMiles': 'mn',
  'GlobeControl.Enable': 'Ver como globo',
  'GlobeControl.Disable': 'Ver plano',
  'TerrainControl.Enable': 'Mostrar el relieve',
  'TerrainControl.Disable': 'Ocultar el relieve',
  'CooperativeGesturesHandler.WindowsHelpText': 'Usá Ctrl + la rueda del mouse para acercar o alejar',
  'CooperativeGesturesHandler.MacHelpText': 'Usá ⌘ + la rueda del mouse para acercar o alejar',
  'CooperativeGesturesHandler.MobileHelpText': 'Usá dos dedos para mover el mapa',
}

type EstadoMapa = { mapa: MapaML | null; version: number }
const Ctx = createContext<EstadoMapa>({ mapa: null, version: 0 })

/** El mapa y la versión del estilo (cambia cuando hay que volver a poner capas). */
export function useMapa(): EstadoMapa {
  return useContext(Ctx)
}

export function Mapa({
  className,
  children,
  centro = CENTRO_INICIAL,
  zoom = 10.6,
  alCrear,
}: {
  className?: string
  children?: ReactNode
  centro?: [number, number]
  zoom?: number
  alCrear?: (m: MapaML) => void
}) {
  const div = useRef<HTMLDivElement>(null)
  const [estado, setEstado] = useState<EstadoMapa>({ mapa: null, version: 0 })

  useEffect(() => {
    if (!div.current) return
    // El estilo va con setStyle y no en el constructor, que no acepta transformStyle: así los créditos del mapa
    // salen en castellano (ver creditos.ts).
    const m = new maplibregl.Map({
      container: div.current,
      center: centro,
      zoom,
      attributionControl: { compact: true },
      locale: TEXTOS_MAPA,
      dragRotate: false,
      pitchWithRotate: false,
      fadeDuration: 150,
    })
    m.setStyle(ESTILOS[temaMapaActual()], { transformStyle: creditosEnCastellano })
    m.touchZoomRotate.disableRotation()
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right')
    m.on('style.load', () => setEstado((e) => ({ mapa: m, version: e.version + 1 })))
    alCrear?.(m)
    // Cambia el estilo sólo si cambió el tema del mapa (un cambio de la interfaz con el mapa fijo no lo toca).
    let estilo = temaMapaActual()
    const dejarDeEscuchar = suscribirTemaMapa(() => {
      const t = temaMapaActual()
      if (t === estilo) return
      estilo = t
      m.setStyle(ESTILOS[t], { transformStyle: creditosEnCastellano })
    })
    const ro = new ResizeObserver(() => m.resize())
    ro.observe(div.current)
    return () => {
      dejarDeEscuchar()
      ro.disconnect()
      m.remove()
      setEstado({ mapa: null, version: 0 })
    }
    // El mapa se crea una sola vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <Ctx.Provider value={estado}>
      <div className={cn('relative h-full w-full', className)}>
        {/* MapLibre le pone position: relative al contenedor: el tamaño va explícito, no con inset. */}
        <div ref={div} className="h-full w-full" />
        {estado.mapa && children}
      </div>
    </Ctx.Provider>
  )
}

/** Una fuente GeoJSON que se mantiene al día con `datos`. */
export function useFuente(id: string, datos: FeatureCollection | Feature, opciones: Partial<Extract<SourceSpecification, { type: 'geojson' }>> = {}) {
  const { mapa, version } = useMapa()
  useEffect(() => {
    if (!mapa || !version) return
    const f = mapa.getSource(id) as maplibregl.GeoJSONSource | undefined
    if (f) f.setData(datos)
    else mapa.addSource(id, { type: 'geojson', data: datos, ...opciones })
    // opciones se toman sólo al crear la fuente.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapa, version, id, datos])
}

/** Una capa (se agrega una vez por estilo; si cambian paint/layout se actualizan). */
export function useCapa(capa: LayerSpecification, antesDe?: string) {
  const { mapa, version } = useMapa()
  const clave = JSON.stringify(capa)
  useEffect(() => {
    if (!mapa || !version) return
    if (!mapa.getLayer(capa.id)) {
      mapa.addLayer(capa, antesDe && mapa.getLayer(antesDe) ? antesDe : undefined)
      return
    }
    const c = capa as LayerSpecification & { paint?: Record<string, unknown>; layout?: Record<string, unknown>; filter?: unknown }
    for (const [k, v] of Object.entries(c.paint ?? {})) mapa.setPaintProperty(capa.id, k, v)
    for (const [k, v] of Object.entries(c.layout ?? {})) mapa.setLayoutProperty(capa.id, k, v)
    if ('filter' in c) mapa.setFilter(capa.id, c.filter as maplibregl.FilterSpecification)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapa, version, clave])
  useEffect(
    () => () => {
      // Si el mapa ya se desarmó (se fue de la pantalla), no hay capa que sacar: getLayer tiraría.
      try {
        if (mapa?.getLayer(capa.id)) mapa.removeLayer(capa.id)
      } catch {
        /* mapa ya removido */
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mapa, capa.id],
  )
}

/** Encuadra los puntos (con margen para los paneles). */
export function encuadrar(m: MapaML, puntos: [number, number][], margen: maplibregl.PaddingOptions | number = 80) {
  if (!puntos.length) return
  const b = new maplibregl.LngLatBounds(puntos[0], puntos[0])
  for (const p of puntos) b.extend(p)
  m.fitBounds(b, { padding: margen, maxZoom: 15, duration: 600 })
}
