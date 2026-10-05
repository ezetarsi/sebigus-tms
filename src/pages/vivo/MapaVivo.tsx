/**
 * Capas del mapa En vivo: recorrido planificado (punteado) contra el real (lleno), paradas por
 * estado y los camiones moviéndose suave (se interpola entre posiciones con requestAnimationFrame,
 * sin pasar por React en cada cuadro).
 */
import type { FeatureCollection, LineString, Point } from 'geojson'
import type maplibregl from 'maplibre-gl'
import { useEffect, useMemo, useRef } from 'react'
import { useCapa, useFuente, useMapa } from '@/mapa/Mapa'
import type { DetalleJornada, JornadaVivo } from '@shared/chofer'

export type Objetivo = { lat: number; lng: number; rumbo: number | null }

type Movimiento = { desde: Objetivo; hasta: Objetivo; t0: number; dur: number }

const VACIO: FeatureCollection = { type: 'FeatureCollection', features: [] }

/** Flecha blanca para el rumbo del camión (se dibuja una vez por estilo). */
function imagenFlecha(): ImageData {
  const n = 48
  const c = document.createElement('canvas')
  c.width = n
  c.height = n
  const g = c.getContext('2d')!
  g.fillStyle = '#ffffff'
  g.beginPath()
  g.moveTo(n / 2, 9)
  g.lineTo(n - 13, n - 12)
  g.lineTo(n / 2, n - 19)
  g.lineTo(13, n - 12)
  g.closePath()
  g.fill()
  return g.getImageData(0, 0, n, n)
}

const COLOR_PARADA = ['match', ['get', 'estado'], 'entregada', '#41ab34', 'parcial', '#41ab34', 'no_entregada', '#ef4444', 'en_destino', '#f08a01', '#ffffff'] as unknown as string

export function CapasVivo({
  jornadas,
  detalles,
  objetivos,
  seleccion,
  alElegir,
}: {
  jornadas: JornadaVivo[]
  detalles: Map<number, DetalleJornada>
  /** Última posición conocida de cada camión (se anima hacia ella). */
  objetivos: Map<number, Objetivo>
  seleccion: number | null
  alElegir: (id: number | null) => void
}) {
  const { mapa, version } = useMapa()
  const colores = useMemo(() => new Map(jornadas.map((j) => [j.id, j.color])), [jornadas])
  const nombres = useMemo(() => new Map(jornadas.map((j) => [j.id, j.vehiculo])), [jornadas])

  const plan = useMemo<FeatureCollection<LineString>>(
    () => ({
      type: 'FeatureCollection',
      features: [...detalles.values()].flatMap((d) =>
        (d.geometria ?? []).filter((l) => l.length > 1).map((coordinates) => ({ type: 'Feature' as const, properties: { j: d.id, color: colores.get(d.id) ?? d.color }, geometry: { type: 'LineString' as const, coordinates } })),
      ),
    }),
    [detalles, colores],
  )
  const real = useMemo<FeatureCollection<LineString>>(
    () => ({
      type: 'FeatureCollection',
      features: [...detalles.values()]
        .filter((d) => d.recorrido.length > 1)
        .map((d) => ({ type: 'Feature' as const, properties: { j: d.id, color: colores.get(d.id) ?? d.color }, geometry: { type: 'LineString' as const, coordinates: d.recorrido.map(([lng, lat]) => [lng, lat]) } })),
    }),
    [detalles, colores],
  )
  const paradas = useMemo<FeatureCollection<Point>>(
    () => ({
      type: 'FeatureCollection',
      features: [...detalles.values()].flatMap((d) =>
        d.paradas
          .filter((p) => p.lat != null && p.lng != null)
          .map((p, i) => ({ type: 'Feature' as const, properties: { j: d.id, estado: p.estado, color: colores.get(d.id) ?? d.color, n: String(i + 1), nombre: p.nombre }, geometry: { type: 'Point' as const, coordinates: [p.lng!, p.lat!] } })),
      ),
    }),
    [detalles, colores],
  )

  useFuente('vv-plan', plan)
  useFuente('vv-real', real)
  useFuente('vv-paradas', paradas)
  useFuente('vv-camiones', VACIO)

  const atenuar = (normal: number, tenue: number) => (seleccion == null ? normal : (['case', ['==', ['get', 'j'], seleccion], normal, tenue] as unknown as number))

  useCapa({ id: 'vv-plan', type: 'line', source: 'vv-plan', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'] as unknown as string, 'line-width': 3, 'line-opacity': atenuar(0.55, 0.12), 'line-dasharray': [1.5, 1.8] } })
  useCapa({ id: 'vv-real-borde', type: 'line', source: 'vv-real', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#000000', 'line-width': 7, 'line-opacity': atenuar(0.25, 0.04) } })
  useCapa({ id: 'vv-real', type: 'line', source: 'vv-real', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'] as unknown as string, 'line-width': 4.5, 'line-opacity': atenuar(0.95, 0.2) } })
  useCapa({
    id: 'vv-paradas',
    type: 'circle',
    source: 'vv-paradas',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4, 13, 8, 16, 11] as unknown as number,
      'circle-color': COLOR_PARADA,
      'circle-stroke-color': ['get', 'color'] as unknown as string,
      'circle-stroke-width': 2.5,
      'circle-opacity': atenuar(1, 0.25),
      'circle-stroke-opacity': atenuar(1, 0.25),
    },
  })
  useCapa({
    id: 'vv-paradas-n',
    type: 'symbol',
    source: 'vv-paradas',
    minzoom: 13,
    layout: { 'text-field': ['get', 'n'] as unknown as string, 'text-font': ['Noto Sans Bold'], 'text-size': 10, 'text-allow-overlap': true },
    paint: { 'text-color': ['match', ['get', 'estado'], 'pendiente', '#2a2230', 'en_camino', '#2a2230', '#ffffff'] as unknown as string, 'text-opacity': atenuar(1, 0.25) },
  })
  useCapa({ id: 'vv-camion-halo', type: 'circle', source: 'vv-camiones', paint: { 'circle-radius': 22, 'circle-color': ['get', 'color'] as unknown as string, 'circle-opacity': atenuar(0.22, 0.06), 'circle-blur': 0.4 } })
  useCapa({ id: 'vv-camion', type: 'circle', source: 'vv-camiones', paint: { 'circle-radius': 12, 'circle-color': ['get', 'color'] as unknown as string, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3, 'circle-opacity': atenuar(1, 0.35), 'circle-stroke-opacity': atenuar(1, 0.35) } })
  useCapa({
    id: 'vv-camion-flecha',
    type: 'symbol',
    source: 'vv-camiones',
    layout: { 'icon-image': 'vv-flecha', 'icon-size': 0.5, 'icon-rotate': ['get', 'rumbo'] as unknown as number, 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
    paint: { 'icon-opacity': ['case', ['get', 'conRumbo'], 1, 0] as unknown as number },
  })
  useCapa({
    id: 'vv-camion-nombre',
    type: 'symbol',
    source: 'vv-camiones',
    layout: { 'text-field': ['get', 'nombre'] as unknown as string, 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-offset': [0, 1.8], 'text-anchor': 'top', 'text-allow-overlap': true },
    paint: { 'text-color': '#ffffff', 'text-halo-color': ['get', 'color'] as unknown as string, 'text-halo-width': 2.2, 'text-opacity': atenuar(1, 0.3) },
  })

  // La flecha (una vez por estilo).
  useEffect(() => {
    if (!mapa || !version) return
    if (!mapa.hasImage('vv-flecha')) mapa.addImage('vv-flecha', imagenFlecha(), { pixelRatio: 2 })
  }, [mapa, version])

  // Tocar un camión o una parada elige la jornada; tocar el mapa vacío, ninguna.
  const elegir = useRef(alElegir)
  elegir.current = alElegir
  useEffect(() => {
    if (!mapa) return
    const capas = ['vv-camion', 'vv-paradas', 'vv-real']
    const click = (e: maplibregl.MapMouseEvent) => {
      const f = mapa.queryRenderedFeatures(e.point, { layers: capas.filter((c) => mapa.getLayer(c)) })[0]
      elegir.current(f ? Number(f.properties?.j) : null)
    }
    const sobre = () => (mapa.getCanvas().style.cursor = 'pointer')
    const fuera = () => (mapa.getCanvas().style.cursor = '')
    mapa.on('click', click)
    for (const c of capas) {
      mapa.on('mouseenter', c, sobre)
      mapa.on('mouseleave', c, fuera)
    }
    return () => {
      mapa.off('click', click)
      for (const c of capas) {
        mapa.off('mouseenter', c, sobre)
        mapa.off('mouseleave', c, fuera)
      }
    }
  }, [mapa])

  // ── Animación de los camiones
  const movs = useRef(new Map<number, Movimiento>())
  const meta = useRef({ colores, nombres })
  meta.current = { colores, nombres }

  useEffect(() => {
    const ahora = performance.now()
    for (const [id, obj] of objetivos) {
      const m = movs.current.get(id)
      if (!m) {
        movs.current.set(id, { desde: obj, hasta: obj, t0: ahora, dur: 1 })
        continue
      }
      if (m.hasta.lat === obj.lat && m.hasta.lng === obj.lng && m.hasta.rumbo === obj.rumbo) continue
      const actual = interpolar(m, ahora)
      movs.current.set(id, { desde: actual, hasta: obj, t0: ahora, dur: Math.min(6000, Math.max(1200, ahora - m.t0)) })
    }
    for (const id of [...movs.current.keys()]) if (!objetivos.has(id)) movs.current.delete(id)
  }, [objetivos])

  useEffect(() => {
    if (!mapa) return
    let raf = 0
    const cuadro = () => {
      const fuente = mapa.getSource('vv-camiones') as maplibregl.GeoJSONSource | undefined
      if (fuente) {
        const t = performance.now()
        const features = [...movs.current.entries()].map(([id, m]) => {
          const p = interpolar(m, t)
          return {
            type: 'Feature' as const,
            properties: { j: id, color: meta.current.colores.get(id) ?? '#df1484', nombre: meta.current.nombres.get(id) ?? '', rumbo: p.rumbo ?? 0, conRumbo: p.rumbo != null },
            geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] },
          }
        })
        fuente.setData({ type: 'FeatureCollection', features })
      }
      raf = requestAnimationFrame(cuadro)
    }
    raf = requestAnimationFrame(cuadro)
    return () => cancelAnimationFrame(raf)
  }, [mapa, version])

  return null
}

function interpolar(m: Movimiento, t: number): Objetivo {
  const f = Math.min(1, Math.max(0, (t - m.t0) / m.dur))
  const e = f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2
  let rumbo = m.hasta.rumbo
  if (m.desde.rumbo != null && m.hasta.rumbo != null) {
    const d = ((m.hasta.rumbo - m.desde.rumbo + 540) % 360) - 180
    rumbo = (m.desde.rumbo + d * Math.min(1, f * 2) + 360) % 360
  }
  return { lat: m.desde.lat + (m.hasta.lat - m.desde.lat) * e, lng: m.desde.lng + (m.hasta.lng - m.desde.lng) * e, rumbo }
}
