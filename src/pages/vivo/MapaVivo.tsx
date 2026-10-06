/**
 * Capas del mapa En vivo:
 *  - a dónde va: la ruta por las calles desde donde está el camión AHORA hasta sus próximas paradas
 *    (la calcula el servidor con el motor de ruteo y se recorta acá a medida que avanza);
 *  - lo recorrido: el rastro real del GPS;
 *  - lo planificado: atenuado (se puede apagar);
 *  - paradas por estado, alertas del día en el lugar donde pasaron;
 *  - los camiones moviéndose suave (interpolado con requestAnimationFrame), agrupados con zoom lejano,
 *    cada uno con su temporizador flotante (cuenta regresiva a su próximo destino); los temporizadores
 *    no se pisan entre ellos ni quedan cortados debajo de los paneles (chips.ts).
 *  - Modo "seguir": la cámara acompaña al camión elegido. Modo "repetir el día": todo a la hora t.
 */
import type { FeatureCollection, LineString, Point } from 'geojson'
import maplibregl from 'maplibre-gl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCapa, useFuente, useMapa } from '@/mapa/Mapa'
import type { DetalleJornada, JornadaVivo } from '@shared/chofer'
import { metrosEntre } from '@shared/chofer'
import type { Objetivo } from './datos'
import type { Capas } from './filtros'
import { colorGrupo, grupoDe } from './filtros'
import { ChipCamion } from './ChipCamion'
import { ubicarChips, type Rect } from './chips'
import { estadoParadaEn, fotoEn } from './repetir'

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
const COLOR_HITO = ['match', ['get', 'tipo'], 'parada_no_planificada', '#eab308', 'desvio', '#f08a01', 'exceso_velocidad', '#ef4444', 'fuera_de_secuencia', '#00a8e2', '#ef4444'] as unknown as string
const LETRA_HITO: Record<string, string> = { parada_no_planificada: 'P', desvio: 'D', exceso_velocidad: 'V', fuera_de_secuencia: '#', gps_apagado: 'G', app_cerrada: 'A', sin_senal: 'S' }

/** Posición en un recorrido [lng, lat, ms] a la hora t (interpolada). */
export function posicionEn(rec: [number, number, number][], t: number): Objetivo | null {
  if (!rec.length || t < rec[0][2]) return null
  let lo = 0
  let hi = rec.length - 1
  if (t >= rec[hi][2]) return { lng: rec[hi][0], lat: rec[hi][1], rumbo: null, ts: rec[hi][2] }
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (rec[m][2] <= t) lo = m
    else hi = m
  }
  const a = rec[lo]
  const b = rec[hi]
  const f = (t - a[2]) / Math.max(1, b[2] - a[2])
  const rad = Math.PI / 180
  const rumbo = (Math.atan2(Math.sin((b[0] - a[0]) * rad) * Math.cos(b[1] * rad), Math.cos(a[1] * rad) * Math.sin(b[1] * rad) - Math.sin(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos((b[0] - a[0]) * rad)) / rad + 360) % 360
  return { lng: a[0] + (b[0] - a[0]) * f, lat: a[1] + (b[1] - a[1]) * f, rumbo, ts: t }
}

/** La ruta viva desde el vértice más cercano al camión (lo ya hecho se saca). */
function recortarRuta(geo: [number, number][], desde: Objetivo | undefined): [number, number][] {
  if (!desde || geo.length < 2) return geo
  let mejor = 0
  let d = Infinity
  // Sólo mira el principio (la ruta puede volver a pasar cerca más adelante).
  for (let i = 0; i < Math.min(geo.length, 400); i++) {
    const x = metrosEntre({ lng: geo[i][0], lat: geo[i][1] }, desde)
    if (x < d) {
      d = x
      mejor = i
    }
  }
  return [[desde.lng, desde.lat], ...geo.slice(mejor + 1)]
}

export function CapasVivo({
  jornadas,
  detalles,
  objetivos,
  rutas,
  capas,
  seleccion,
  seguir,
  repetir,
  alElegir,
}: {
  jornadas: JornadaVivo[]
  detalles: Map<number, DetalleJornada>
  objetivos: Map<number, Objetivo>
  rutas: Map<number, [number, number][]>
  capas: Capas
  seleccion: number | null
  seguir: boolean
  /** Hora que se está repitiendo (null = en vivo). */
  repetir: number | null
  alElegir: (id: number | null) => void
}) {
  const { mapa, version } = useMapa()
  const visibles = useMemo(() => new Set(jornadas.map((j) => j.id)), [jornadas])
  const porId = useMemo(() => new Map(jornadas.map((j) => [j.id, j])), [jornadas])
  const det = useMemo(() => [...detalles.values()].filter((d) => visibles.has(d.id)), [detalles, visibles])
  const colorDe = (id: number, d?: DetalleJornada) => porId.get(id)?.color ?? d?.color ?? '#df1484'

  const plan = useMemo<FeatureCollection<LineString>>(
    () => ({
      type: 'FeatureCollection',
      features: capas.plan
        ? det.flatMap((d) =>
            (d.geometria ?? []).filter((l) => l.length > 1).map((coordinates) => ({ type: 'Feature' as const, properties: { j: d.id, color: colorDe(d.id, d) }, geometry: { type: 'LineString' as const, coordinates } })),
          )
        : [],
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [det, capas.plan, porId],
  )
  // El rastro real cambia con cada punto; en "repetir" se corta a la hora t (redondeada a 5 s).
  const tCorte = repetir != null ? Math.floor(repetir / 5000) * 5000 : null
  const rastro = useMemo<FeatureCollection<LineString>>(
    () => ({
      type: 'FeatureCollection',
      features: capas.rastro
        ? det
            .map((d) => {
              const pts = tCorte != null ? d.recorrido.filter((p) => p[2] <= tCorte) : d.recorrido
              if (tCorte != null) {
                const ahora = posicionEn(d.recorrido, tCorte)
                if (ahora) pts.push([ahora.lng, ahora.lat, tCorte])
              }
              return { d, pts }
            })
            .filter((x) => x.pts.length > 1)
            .map(({ d, pts }) => ({ type: 'Feature' as const, properties: { j: d.id, color: colorDe(d.id, d) }, geometry: { type: 'LineString' as const, coordinates: pts.map(([lng, lat]) => [lng, lat]) } }))
        : [],
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [det, capas.rastro, tCorte, porId],
  )
  const viva = useMemo<FeatureCollection<LineString>>(
    () => ({
      type: 'FeatureCollection',
      features:
        capas.rutaViva && repetir == null
          ? [...rutas.entries()]
              .filter(([id]) => visibles.has(id) && porId.get(id)?.estado !== 'terminada')
              .map(([id, geo]) => ({ id, geo: recortarRuta(geo, objetivos.get(id)) }))
              .filter((x) => x.geo.length > 1)
              .map(({ id, geo }) => ({ type: 'Feature' as const, properties: { j: id, color: colorDe(id) }, geometry: { type: 'LineString' as const, coordinates: geo } }))
          : [],
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rutas, objetivos, capas.rutaViva, repetir, visibles, porId],
  )
  const paradas = useMemo<FeatureCollection<Point>>(
    () => ({
      type: 'FeatureCollection',
      features: capas.paradas
        ? det.flatMap((d) =>
            d.paradas
              .filter((p) => p.lat != null && p.lng != null)
              .map((p, i) => {
                // En "repetir", el estado de la parada a esa hora.
                const estado = tCorte == null ? p.estado : estadoParadaEn(p, tCorte, d.finReal ? Date.parse(d.finReal) : null)
                return { type: 'Feature' as const, properties: { j: d.id, estado, color: colorDe(d.id, d), n: String(i + 1), nombre: p.nombre }, geometry: { type: 'Point' as const, coordinates: [p.lng!, p.lat!] } }
              }),
          )
        : [],
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [det, capas.paradas, tCorte, porId],
  )
  const alertas = useMemo<FeatureCollection<Point>>(
    () => ({
      type: 'FeatureCollection',
      features: capas.alertas
        ? det.flatMap((d) =>
            d.hitos
              .filter((h) => LETRA_HITO[h.tipo] && h.lat != null && h.lng != null && (tCorte == null || Date.parse(h.ts) <= tCorte))
              .map((h) => ({ type: 'Feature' as const, properties: { j: d.id, tipo: h.tipo, letra: LETRA_HITO[h.tipo] }, geometry: { type: 'Point' as const, coordinates: [h.lng!, h.lat!] } })),
          )
        : [],
    }),
    [det, capas.alertas, tCorte],
  )

  useFuente('vv-plan', plan)
  useFuente('vv-real', rastro)
  useFuente('vv-viva', viva)
  useFuente('vv-paradas', paradas)
  useFuente('vv-alertas', alertas)
  useFuente('vv-camiones', VACIO, { cluster: true, clusterMaxZoom: 10, clusterRadius: 42 })

  const atenuar = (normal: number, tenue: number) => (seleccion == null ? normal : (['case', ['==', ['get', 'j'], seleccion], normal, tenue] as unknown as number))
  const color = ['get', 'color'] as unknown as string
  const SIN_CLUSTER = ['!', ['has', 'point_count']] as unknown as maplibregl.FilterSpecification

  useCapa({ id: 'vv-plan', type: 'line', source: 'vv-plan', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': color, 'line-width': 2.5, 'line-opacity': atenuar(0.32, 0.08), 'line-dasharray': [1, 2] } })
  useCapa({ id: 'vv-real-borde', type: 'line', source: 'vv-real', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#000000', 'line-width': 6.5, 'line-opacity': atenuar(0.3, 0.05) } })
  useCapa({ id: 'vv-real', type: 'line', source: 'vv-real', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': color, 'line-width': 3.5, 'line-opacity': atenuar(0.75, 0.15) } })
  useCapa({ id: 'vv-viva-borde', type: 'line', source: 'vv-viva', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 7, 'line-opacity': atenuar(0.85, 0.1) } })
  useCapa({ id: 'vv-viva', type: 'line', source: 'vv-viva', layout: { 'line-join': 'round', 'line-cap': 'butt' }, paint: { 'line-color': color, 'line-width': 4.5, 'line-opacity': atenuar(1, 0.15), 'line-dasharray': [2, 1.2] } })
  useCapa({
    id: 'vv-paradas',
    type: 'circle',
    source: 'vv-paradas',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4, 13, 8, 16, 11] as unknown as number,
      'circle-color': COLOR_PARADA,
      'circle-stroke-color': color,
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
  useCapa({ id: 'vv-alertas', type: 'circle', source: 'vv-alertas', paint: { 'circle-radius': 9, 'circle-color': COLOR_HITO, 'circle-stroke-color': '#14161d', 'circle-stroke-width': 2, 'circle-opacity': atenuar(0.95, 0.2) } })
  useCapa({
    id: 'vv-alertas-l',
    type: 'symbol',
    source: 'vv-alertas',
    layout: { 'text-field': ['get', 'letra'] as unknown as string, 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-allow-overlap': true },
    paint: { 'text-color': '#14161d', 'text-opacity': atenuar(1, 0.2) },
  })
  useCapa({ id: 'vv-cluster', type: 'circle', source: 'vv-camiones', filter: ['has', 'point_count'], paint: { 'circle-radius': 20, 'circle-color': '#df1484', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3, 'circle-opacity': 0.92 } })
  useCapa({
    id: 'vv-cluster-n',
    type: 'symbol',
    source: 'vv-camiones',
    filter: ['has', 'point_count'],
    layout: { 'text-field': ['concat', ['get', 'point_count_abbreviated'], ''] as unknown as string, 'text-font': ['Noto Sans Bold'], 'text-size': 14, 'text-allow-overlap': true },
    paint: { 'text-color': '#ffffff' },
  })
  useCapa({ id: 'vv-camion-halo', type: 'circle', source: 'vv-camiones', filter: SIN_CLUSTER, paint: { 'circle-radius': 21, 'circle-color': ['get', 'halo'] as unknown as string, 'circle-opacity': atenuar(0.28, 0.06), 'circle-blur': 0.35 } })
  useCapa({
    id: 'vv-camion',
    type: 'circle',
    source: 'vv-camiones',
    filter: SIN_CLUSTER,
    paint: { 'circle-radius': 12, 'circle-color': color, 'circle-stroke-color': ['get', 'halo'] as unknown as string, 'circle-stroke-width': 3.5, 'circle-opacity': atenuar(1, 0.35), 'circle-stroke-opacity': atenuar(1, 0.35) },
  })
  useCapa({
    id: 'vv-camion-flecha',
    type: 'symbol',
    source: 'vv-camiones',
    filter: SIN_CLUSTER,
    layout: { 'icon-image': 'vv-flecha', 'icon-size': 0.5, 'icon-rotate': ['get', 'rumbo'] as unknown as number, 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
    paint: { 'icon-opacity': ['case', ['get', 'conRumbo'], 1, 0] as unknown as number },
  })

  // La flecha (una vez por estilo).
  useEffect(() => {
    if (!mapa || !version) return
    if (!mapa.hasImage('vv-flecha')) mapa.addImage('vv-flecha', imagenFlecha(), { pixelRatio: 2 })
  }, [mapa, version])

  // Tocar un camión, una parada o un rastro elige la jornada; un grupo, acerca; el mapa vacío, ninguna.
  const elegir = useRef(alElegir)
  elegir.current = alElegir
  useEffect(() => {
    if (!mapa) return
    const capasClick = ['vv-camion', 'vv-paradas', 'vv-real', 'vv-viva', 'vv-alertas', 'vv-cluster']
    const click = (e: maplibregl.MapMouseEvent) => {
      const f = mapa.queryRenderedFeatures(e.point, { layers: capasClick.filter((c) => mapa.getLayer(c)) })[0]
      if (f?.layer.id === 'vv-cluster') {
        const fuente = mapa.getSource('vv-camiones') as maplibregl.GeoJSONSource
        void fuente.getClusterExpansionZoom(Number(f.properties?.cluster_id)).then((z) => mapa.easeTo({ center: (f.geometry as Point).coordinates as [number, number], zoom: z + 0.5 }))
        return
      }
      elegir.current(f ? Number(f.properties?.j) : null)
    }
    const sobre = () => (mapa.getCanvas().style.cursor = 'pointer')
    const fuera = () => (mapa.getCanvas().style.cursor = '')
    mapa.on('click', click)
    for (const c of capasClick) {
      mapa.on('mouseenter', c, sobre)
      mapa.on('mouseleave', c, fuera)
    }
    return () => {
      mapa.off('click', click)
      for (const c of capasClick) {
        mapa.off('mouseenter', c, sobre)
        mapa.off('mouseleave', c, fuera)
      }
    }
  }, [mapa])

  // ── Animación de los camiones y de sus temporizadores
  const movs = useRef(new Map<number, Movimiento>())
  const actual = useRef(new Map<number, Objetivo>())
  const meta = useRef({ porId, seleccion, seguir, repetir, detalles, visibles })
  meta.current = { porId, seleccion, seguir, repetir, detalles, visibles }

  useEffect(() => {
    const t = performance.now()
    for (const [id, obj] of objetivos) {
      const m = movs.current.get(id)
      if (!m) {
        movs.current.set(id, { desde: obj, hasta: obj, t0: t, dur: 1 })
        continue
      }
      if (m.hasta.lat === obj.lat && m.hasta.lng === obj.lng && m.hasta.rumbo === obj.rumbo) continue
      const ahora = interpolar(m, t)
      // Se mueve hasta el punto nuevo en lo que tarda en llegar el próximo (~4 s): sin saltos.
      movs.current.set(id, { desde: ahora, hasta: obj, t0: t, dur: Math.min(6000, Math.max(1500, obj.ts - m.hasta.ts)) })
    }
    for (const id of [...movs.current.keys()]) if (!objetivos.has(id)) movs.current.delete(id)
  }, [objetivos])

  // Marcadores DOM de los temporizadores (son pocos camiones: uno por jornada).
  const [contenedores, setContenedores] = useState<Map<number, HTMLDivElement>>(new Map())
  const marcadores = useRef(new Map<number, maplibregl.Marker>())
  const idsChips = capas.chips ? jornadas.filter((j) => j.estado !== 'confirmada' || j.ultimaPosicion).map((j) => j.id) : []
  const claveChips = idsChips.join(',')
  useEffect(() => {
    if (!mapa) return
    const quiero = new Set(claveChips ? claveChips.split(',').map(Number) : [])
    let cambio = false
    for (const [id, m] of marcadores.current)
      if (!quiero.has(id)) {
        m.remove()
        marcadores.current.delete(id)
        cambio = true
      }
    for (const id of quiero)
      if (!marcadores.current.has(id)) {
        const el = document.createElement('div')
        el.className = 'vv-chip'
        const m = new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -20] }).setLngLat([0, 0]).addTo(mapa)
        el.style.display = 'none'
        marcadores.current.set(id, m)
        cambio = true
      }
    if (cambio) setContenedores(new Map([...marcadores.current.entries()].map(([id, m]) => [id, m.getElement() as HTMLDivElement])))
  }, [mapa, claveChips])
  useEffect(
    () => () => {
      for (const m of marcadores.current.values()) m.remove()
      marcadores.current.clear()
    },
    [],
  )

  useEffect(() => {
    if (!mapa) return
    let raf = 0
    let ultimoSeguir = 0
    let ultimoAcomodo = 0
    // Lo que tapa el mapa (paneles, botones) y lo que mide cada chip: se mide cada medio segundo.
    let medido = -Infinity
    let tapas: Rect[] = []
    const tamanos = new Map<number, { w: number; h: number }>()
    const previas = new Map<number, number>()
    const acomodar = (ids: number[], sel: number | null, t: number) => {
      const caja = mapa.getContainer().getBoundingClientRect()
      if (t - medido > 500) {
        medido = t
        tapas = [...document.querySelectorAll('[data-tapa-mapa], .maplibregl-ctrl-group')]
          .map((e) => e.getBoundingClientRect())
          .filter((r) => r.width && r.height)
          .map((r) => ({ left: r.left - caja.left, top: r.top - caja.top, right: r.right - caja.left, bottom: r.bottom - caja.top }))
        for (const id of ids) {
          const b = marcadores.current.get(id)?.getElement().firstElementChild as HTMLElement | null
          if (b?.offsetWidth) tamanos.set(id, { w: b.offsetWidth, h: b.offsetHeight })
        }
      }
      const orden = [...ids].sort((a, b) => (a === sel ? -1 : b === sel ? 1 : a - b))
      const chips = orden.flatMap((id) => {
        const p = actual.current.get(id)
        const tam = tamanos.get(id)
        if (!p || !tam) return []
        const pt = mapa.project([p.lng, p.lat])
        return [{ id, x: pt.x, y: pt.y, ...tam }]
      })
      const ubicados = ubicarChips(chips, { left: 0, top: 0, right: caja.width, bottom: caja.height }, tapas, previas)
      for (const [id, u] of ubicados) {
        const m = marcadores.current.get(id)
        if (!m) continue
        previas.set(id, u.opcion)
        const el = m.getElement()
        const o = m.getOffset()
        if (o.x !== u.dx || o.y !== u.dy) m.setOffset([u.dx, u.dy])
        if (el.dataset.lado !== u.lado) el.dataset.lado = u.lado
        el.style.setProperty('--tallo', `${u.tallo}px`)
        el.style.setProperty('--flecha-x', `${-u.dx}px`)
        el.style.visibility = u.oculto ? 'hidden' : ''
      }
    }
    const cuadro = () => {
      const fuente = mapa.getSource('vv-camiones') as maplibregl.GeoJSONSource | undefined
      const { porId: js, seleccion: sel, seguir: seg, repetir: rep, detalles: ds, visibles: vis } = meta.current
      const t = performance.now()
      const features = []
      for (const [id, j] of js) {
        if (!vis.has(id)) continue
        let p: Objetivo | null = null
        if (rep != null) {
          const d = ds.get(id)
          p = d ? posicionEn(d.recorrido, rep) : null
        } else {
          const m = movs.current.get(id)
          p = m ? interpolar(m, t) : null
        }
        if (!p) {
          actual.current.delete(id)
          continue
        }
        actual.current.set(id, p)
        // Repitiendo, el color del estado de esa hora.
        const grupo = rep != null ? fotoEn(j, ds.get(id), rep).grupo : grupoDe(j)
        features.push({
          type: 'Feature' as const,
          properties: { j: id, color: j.color, halo: colorGrupo(grupo), rumbo: p.rumbo ?? 0, conRumbo: p.rumbo != null },
          geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] },
        })
      }
      fuente?.setData({ type: 'FeatureCollection', features })
      // Temporizadores: pegados al camión; con zoom lejano (camiones agrupados) se esconden.
      const lejos = mapa.getZoom() < 10.6
      const visiblesAhora: number[] = []
      for (const [id, m] of marcadores.current) {
        const p = actual.current.get(id)
        const el = m.getElement()
        if (!p || lejos) {
          if (el.style.display !== 'none') el.style.display = 'none'
          continue
        }
        if (el.style.display === 'none') el.style.display = ''
        m.setLngLat([p.lng, p.lat])
        el.style.zIndex = id === sel ? '5' : '1'
        visiblesAhora.push(id)
      }
      // Que no se pisen entre ellos ni queden debajo de un panel (unas 8 veces por segundo alcanza).
      if (t - ultimoAcomodo > 120) {
        ultimoAcomodo = t
        acomodar(visiblesAhora, sel, t)
      }
      // Seguir al elegido con la cámara.
      if (seg && sel != null && t - ultimoSeguir > 900) {
        const p = actual.current.get(sel)
        if (p) {
          ultimoSeguir = t
          mapa.easeTo({ center: [p.lng, p.lat], duration: 850, easing: (x) => x })
        }
      }
      raf = requestAnimationFrame(cuadro)
    }
    raf = requestAnimationFrame(cuadro)
    return () => cancelAnimationFrame(raf)
  }, [mapa, version])

  return (
    <>
      {[...contenedores.entries()].map(([id, el]) => {
        const j = porId.get(id)
        return j ? createPortal(<ChipCamion j={j} elegido={seleccion === id} atenuado={seleccion != null && seleccion !== id} repetir={repetir} detalle={detalles.get(id)} alTocar={() => alElegir(id)} />, el, String(id)) : null
      })}
    </>
  )
}

function interpolar(m: Movimiento, t: number): Objetivo {
  const f = Math.min(1, Math.max(0, (t - m.t0) / m.dur))
  let rumbo = m.hasta.rumbo
  if (m.desde.rumbo != null && m.hasta.rumbo != null) {
    const d = ((m.hasta.rumbo - m.desde.rumbo + 540) % 360) - 180
    rumbo = (m.desde.rumbo + d * Math.min(1, f * 2) + 360) % 360
  }
  return { lat: m.desde.lat + (m.hasta.lat - m.desde.lat) * f, lng: m.desde.lng + (m.hasta.lng - m.desde.lng) * f, rumbo, ts: m.hasta.ts }
}
