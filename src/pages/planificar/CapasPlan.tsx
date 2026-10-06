/**
 * Lo que se dibuja en el mapa del planificador (todo con capas GeoJSON: son cientos de puntos) y lo
 * que se hace con el mouse:
 *  - pendientes: pines con ícono (magenta con caja el cliente, celeste con camión el expreso; insignia naranja si hay
 *    que revisar la ubicación y roja si no se entregó), tamaño y número por bultos y, de cerca, el nombre;
 *  - asignados: del color de su camión con el número de parada (doble anillo = fijado);
 *  - rutas por vuelta (por calle cuando está el dibujo; si no, rectas punteadas) y el regreso que
 *    ya no se paga del camión elegido;
 *  - el depósito con su ícono.
 * Clic: conectar / sacar; clic derecho: menú de la parada; shift + arrastrar: lazo.
 */
import type { Feature, FeatureCollection, LineString, Point } from 'geojson'
import type { MapGeoJSONFeature, MapMouseEvent } from 'maplibre-gl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { vuelveAlDeposito } from '@shared/planes/armar'
import type { DestinoPlan } from '@shared/planes/tipos'
import { useCapa, useFuente, useMapa } from '@/mapa/Mapa'
import { AL_LADO_PIN, BAJAR_PIN, IMAGEN_PIN, TAMANO_PIN, usePines } from '@/mapa/pines'
import { adentro, claveDibujo } from './modelo'
import type { Plan } from './usePlan'
import { useTemaMapa } from '@/lib/tema'

const VACIA: FeatureCollection = { type: 'FeatureCollection', features: [] }

/** Ícono del depósito (warehouse de lucide sobre un cuadrado magenta). */
const ICONO_DEPOSITO =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88" viewBox="0 0 44 44">` +
      `<rect x="3" y="3" width="38" height="38" rx="12" fill="#df1484" stroke="#ffffff" stroke-width="3"/>` +
      `<g transform="translate(10 10)" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
      `<path d="M18 21V10a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1v11"/>` +
      `<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 1.132-1.803l7.95-3.974a2 2 0 0 1 1.837 0l7.948 3.974A2 2 0 0 1 22 8z"/>` +
      `<path d="M6 13h12"/><path d="M6 17h12"/></g></svg>`,
  )

// El tema del mapa (el de la interfaz, salvo que se haya fijado otro para el mapa): lib/tema.
export { useTemaMapa }

export type AccionesMapa = {
  alClic: (destinoId: number, x: number, y: number) => void
  alMenu: (destinoId: number, x: number, y: number) => void
  alLazo: (destinoIds: number[]) => void
  alUbicar: (lng: number, lat: number) => void
  alHover: (destinoId: number | null) => void
  /** Arrastró un punto y lo soltó sobre una parada (toma su lugar) o sobre un camión (va al final). */
  alSoltar: (destinoId: number, sobre: { destinoId: number } | { jornadaId: number }) => void
  /** Qué pasaría si lo suelta ahí (para el cartel que acompaña al mouse). */
  textoSoltar: (destinoId: number, sobre: { destinoId: number } | { jornadaId: number } | null) => string
  /** Empezó o terminó un arrastre (para esconder lo que tape el mapa mientras tanto). */
  alArrastre: (activo: boolean) => void
}

type Arrastre = { id: number; desde: [number, number]; hasta: [number, number]; texto: string; color: string; ancho: number }

export function CapasPlan({
  plan,
  pendientesVisibles,
  sel,
  hover,
  ubicando,
  acciones,
  arrastrable,
}: {
  plan: Plan
  pendientesVisibles: DestinoPlan[]
  sel: number | null
  hover: number | null
  ubicando: number | null
  acciones: AccionesMapa
  /** Se pueden arrastrar paradas (analista con el plan en borrador). */
  arrastrable: boolean
}) {
  const { mapa, version } = useMapa()
  const tema = useTemaMapa()
  const { dia, vista, ubic, geoms, destinosPorId } = plan
  const oscuro = tema === 'dark'

  // ── Fuentes
  const pendientes = useMemo<FeatureCollection<Point>>(
    () => ({
      type: 'FeatureCollection',
      features: pendientesVisibles
        .filter((d) => d.lat != null && d.lng != null)
        .map((d) => ({
          type: 'Feature',
          id: d.id,
          geometry: { type: 'Point', coordinates: [d.lng!, d.lat!] },
          properties: { id: d.id, bultos: d.bultos, nombre: d.nombre, expreso: d.esExpreso, revisar: d.geoRevisar, reintento: d.noEntregados > 0 },
        })),
    }),
    [pendientesVisibles],
  )

  const colores = useMemo(() => new Map((dia?.jornadas ?? []).map((j) => [j.id, j.color])), [dia?.jornadas])

  const asignados = useMemo<FeatureCollection<Point>>(() => {
    const features: Feature<Point>[] = []
    for (const [destinoId, u] of ubic) {
      const d = destinosPorId.get(destinoId)
      if (!d || d.lat == null || d.lng == null) continue
      features.push({
        type: 'Feature',
        id: destinoId,
        geometry: { type: 'Point', coordinates: [d.lng, d.lat] },
        properties: {
          id: destinoId,
          color: colores.get(u.jornadaId) ?? '#df1484',
          n: u.numero,
          fija: !!u.item.fija,
          activa: sel == null || sel === u.jornadaId,
          jornadaId: u.jornadaId,
        },
      })
    }
    return { type: 'FeatureCollection', features }
  }, [ubic, destinosPorId, colores, sel])

  const rutas = useMemo<FeatureCollection<LineString>>(() => {
    if (!dia) return VACIA as FeatureCollection<LineString>
    const dep: [number, number] = [dia.deposito.lng, dia.deposito.lat]
    const features: Feature<LineString>[] = []
    for (const a of vista) {
      const j = dia.jornadas.find((x) => x.id === a.jornadaId)
      if (!j) continue
      const vs = a.vueltas.filter((v) => v.length)
      vs.forEach((v, i) => {
        const ids = v.map((it) => it.destinoId)
        const vuelve = vuelveAlDeposito(j, i, vs.length)
        const real = geoms.get(claveDibujo(dia, destinosPorId, ids, vuelve))
        const puntos = ids.map((id) => destinosPorId.get(id)).filter((d): d is DestinoPlan => !!d && d.lat != null)
        const recta: [number, number][] = [dep, ...puntos.map((d) => [d.lng!, d.lat!] as [number, number])]
        if (vuelve) recta.push(dep)
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: real ?? recta },
          properties: { color: j.color, aproximada: !real, activa: sel == null || sel === j.id, jornadaId: j.id, vuelta: i + 1 },
        })
      })
    }
    return { type: 'FeatureCollection', features }
  }, [dia, vista, geoms, destinosPorId, sel])

  /** El regreso al depósito que ya no se paga (sólo del camión elegido). */
  const regreso = useMemo<FeatureCollection<LineString>>(() => {
    if (!dia || sel == null) return VACIA as FeatureCollection<LineString>
    const j = dia.jornadas.find((x) => x.id === sel)
    const a = vista.find((x) => x.jornadaId === sel)
    if (!j || !a || j.finModo !== 'ultima_entrega') return VACIA as FeatureCollection<LineString>
    const ultima = a.vueltas.filter((v) => v.length).pop()
    const d = ultima && destinosPorId.get(ultima[ultima.length - 1].destinoId)
    if (!d || d.lat == null) return VACIA as FeatureCollection<LineString>
    return {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[d.lng!, d.lat], [dia.deposito.lng, dia.deposito.lat]] }, properties: { color: j.color } }],
    }
  }, [dia, sel, vista, destinosPorId])

  const deposito = useMemo<FeatureCollection<Point>>(
    () =>
      dia
        ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [dia.deposito.lng, dia.deposito.lat] }, properties: { nombre: dia.deposito.nombre } }] }
        : (VACIA as FeatureCollection<Point>),
    [dia],
  )

  useFuente('p-rutas', rutas)
  useFuente('p-regreso', regreso)
  useFuente('p-pend', pendientes, { promoteId: 'id' })
  useFuente('p-asig', asignados, { promoteId: 'id' })
  useFuente('p-deposito', deposito)

  // ── Imágenes de los pines y ícono del depósito (se vuelven a poner con cada estilo)
  const pinesListos = usePines()
  const [iconoListo, setIconoListo] = useState(0)
  useEffect(() => {
    if (!mapa || !version) return
    if (mapa.hasImage('tms-deposito')) {
      setIconoListo(version)
      return
    }
    const img = new Image(88, 88)
    img.onload = () => {
      if (!mapa.hasImage('tms-deposito')) mapa.addImage('tms-deposito', img, { pixelRatio: 2 })
      setIconoListo(version)
    }
    img.src = ICONO_DEPOSITO
  }, [mapa, version])

  // ── Capas (en orden: de abajo hacia arriba)
  const opacidadActiva = (si: number, no: number) => ['case', ['get', 'activa'], si, no] as unknown as number
  useCapa({
    id: 'p-rutas-borde',
    type: 'line',
    source: 'p-rutas',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': oscuro ? '#0b0c10' : '#ffffff', 'line-width': 7.5, 'line-opacity': opacidadActiva(0.75, 0.25) },
  })
  useCapa({
    id: 'p-rutas',
    type: 'line',
    source: 'p-rutas',
    filter: ['!', ['get', 'aproximada']],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-opacity': opacidadActiva(0.95, 0.3) },
  })
  useCapa({
    id: 'p-rutas-aprox',
    type: 'line',
    source: 'p-rutas',
    filter: ['get', 'aproximada'],
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 3.5, 'line-dasharray': [1.6, 1.4], 'line-opacity': opacidadActiva(0.95, 0.3) },
  })
  useCapa({
    id: 'p-regreso',
    type: 'line',
    source: 'p-regreso',
    paint: { 'line-color': ['get', 'color'], 'line-width': 2, 'line-dasharray': [0.6, 2.2], 'line-opacity': 0.55 },
  })
  // El brillo en el piso, debajo de la punta del pin (más fuerte con el mouse encima).
  useCapa({
    id: 'p-pend-halo',
    type: 'circle',
    source: 'p-pend',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['get', 'bultos'], 1, 7, 80, 10, 400, 15],
      'circle-color': ['case', ['get', 'reintento'], '#ef4444', ['get', 'revisar'], '#f08a01', ['get', 'expreso'], '#00a8e2', '#df1484'],
      'circle-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 0.55, 0.16],
      'circle-blur': 0.6,
    },
  })
  useCapa({
    id: 'p-asig-fija',
    type: 'circle',
    source: 'p-asig',
    filter: ['get', 'fija'],
    paint: {
      'circle-radius': 15,
      'circle-color': 'rgba(0,0,0,0)',
      'circle-stroke-color': ['get', 'color'],
      'circle-stroke-width': 2,
      'circle-stroke-opacity': opacidadActiva(1, 0.35),
    },
  })
  useCapa({
    id: 'p-asig',
    type: 'circle',
    source: 'p-asig',
    paint: {
      'circle-radius': ['case', ['boolean', ['feature-state', 'hover'], false], 13, 10.5],
      'circle-color': ['get', 'color'],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 2,
      'circle-opacity': opacidadActiva(1, 0.4),
      'circle-stroke-opacity': opacidadActiva(1, 0.4),
    },
  })
  useCapa({
    id: 'p-asig-num',
    type: 'symbol',
    source: 'p-asig',
    layout: {
      'text-field': ['to-string', ['get', 'n']],
      'text-font': ['Noto Sans Bold'],
      'text-size': 11,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': '#ffffff', 'text-opacity': opacidadActiva(1, 0.5) },
  })
  // ── Hover con feature-state (sin rehacer las fuentes)
  const hoverAnterior = useRef<number | null>(null)
  useEffect(() => {
    if (!mapa || !version) return
    const poner = (id: number | null, valor: boolean) => {
      if (id == null) return
      for (const fuente of ['p-pend', 'p-asig']) if (mapa.getSource(fuente)) mapa.setFeatureState({ source: fuente, id }, { hover: valor })
    }
    poner(hoverAnterior.current, false)
    poner(hover, true)
    hoverAnterior.current = hover
  }, [mapa, version, hover, pendientes, asignados])

  // ── Mouse
  const ultimo = useRef({ acciones, ubicando, hover, arrastrable, colores, ubic })
  ultimo.current = { acciones, ubicando, hover, arrastrable, colores, ubic }
  const [lazo, setLazo] = useState<[number, number][] | null>(null)
  const [arrastre, setArrastre] = useState<Arrastre | null>(null)

  useEffect(() => {
    if (!mapa) return
    mapa.boxZoom.disable()
    const capas = () => ['p-asig', 'p-pend'].filter((l) => mapa.getLayer(l))
    const tocadoEn = (x: number, y: number, excluir?: number, soloParadas = false): number | null => {
      const fs: MapGeoJSONFeature[] = mapa.queryRenderedFeatures(
        [
          [x - 7, y - 7],
          [x + 7, y + 7],
        ],
        { layers: soloParadas ? capas().filter((l) => l === 'p-asig') : capas() },
      )
      const f = fs.find((g) => Number(g.properties?.id) !== excluir)
      return f ? Number(f.properties?.id) : null
    }
    const tocado = (e: MapMouseEvent): number | null => tocadoEn(e.point.x, e.point.y)
    const alClic = (e: MapMouseEvent) => {
      const u = ultimo.current
      if (u.ubicando != null) {
        u.acciones.alUbicar(e.lngLat.lng, e.lngLat.lat)
        return
      }
      const id = tocado(e)
      if (id == null) return
      const r = mapa.getContainer().getBoundingClientRect()
      u.acciones.alClic(id, r.left + e.point.x, r.top + e.point.y)
    }
    const alMenu = (e: MapMouseEvent) => {
      const id = tocado(e)
      if (id == null) return
      e.preventDefault()
      const r = mapa.getContainer().getBoundingClientRect()
      ultimo.current.acciones.alMenu(id, r.left + e.point.x, r.top + e.point.y)
    }
    let pendiente = 0
    let actual: number | null = null
    const alMover = (e: MapMouseEvent) => {
      if (pendiente) return
      pendiente = requestAnimationFrame(() => {
        pendiente = 0
        const id = ultimo.current.ubicando != null ? null : tocado(e)
        mapa.getCanvas().style.cursor = ultimo.current.ubicando != null ? 'crosshair' : id != null ? 'pointer' : ''
        // Con el mouse en el mapa manda el mapa: se borra lo que haya quedado resaltado desde una lista.
        if (id !== actual || (id == null && ultimo.current.hover != null)) {
          actual = id
          ultimo.current.acciones.alHover(id)
        }
      })
    }
    const alSalir = () => {
      if (actual != null) {
        actual = null
        ultimo.current.acciones.alHover(null)
      }
    }
    mapa.on('click', alClic)
    mapa.on('contextmenu', alMenu)
    mapa.on('mousemove', alMover)
    mapa.on('mouseout', alSalir)

    // Lazo: shift + arrastrar.
    const contenedor = mapa.getCanvasContainer()
    let puntos: [number, number][] = []
    const relativo = (ev: MouseEvent): [number, number] => {
      const r = contenedor.getBoundingClientRect()
      return [ev.clientX - r.left, ev.clientY - r.top]
    }
    const mover = (ev: MouseEvent) => {
      puntos.push(relativo(ev))
      setLazo([...puntos])
    }
    const soltar = () => {
      window.removeEventListener('mousemove', mover)
      window.removeEventListener('mouseup', soltar)
      mapa.dragPan.enable()
      const poligono = puntos
      puntos = []
      setLazo(null)
      if (poligono.length < 3) return
      const dentro = mapa
        .queryRenderedFeatures({ layers: capas() })
        .filter((f) => {
          const [lng, lat] = (f.geometry as Point).coordinates
          const p = mapa.project([lng, lat])
          return adentro(p.x, p.y, poligono)
        })
        .map((f) => Number(f.properties?.id))
      ultimo.current.acciones.alLazo([...new Set(dentro)])
    }
    // Arrastrar un punto: soltarlo sobre una parada (toma su lugar) o sobre un camión de la barra.
    let quitarArrastre: (() => void) | null = null
    const empezarArrastre = (ev: MouseEvent, id: number) => {
      const [x0, y0] = relativo(ev)
      const f = mapa.queryRenderedFeatures({ layers: capas() }).find((g) => Number(g.properties?.id) === id)
      const origen = f ? mapa.project((f.geometry as Point).coordinates as [number, number]) : { x: x0, y: y0 }
      let arrastrando = false
      const sobre = (e: MouseEvent, x: number, y: number) => {
        const destinoId = tocadoEn(x, y, id, true)
        if (destinoId != null) return { destinoId }
        const el = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-soltar-jornada]')
        return el ? { jornadaId: Number(el.dataset.soltarJornada) } : null
      }
      const moverPunto = (e: MouseEvent) => {
        const [x, y] = relativo(e)
        if (!arrastrando && Math.hypot(x - x0, y - y0) < 5) return
        if (!arrastrando) ultimo.current.acciones.alArrastre(true)
        arrastrando = true
        const s = sobre(e, x, y)
        const u = ultimo.current
        const jornada = u.ubic.get(id)?.jornadaId
        setArrastre({
          id,
          desde: [origen.x, origen.y],
          hasta: [x, y],
          texto: u.acciones.textoSoltar(id, s),
          color: (jornada != null ? u.colores.get(jornada) : undefined) ?? '#ffffff',
          ancho: contenedor.clientWidth,
        })
        u.acciones.alHover(s?.destinoId ?? null)
      }
      const soltarPunto = (e: MouseEvent) => {
        quitarArrastre?.()
        // El clic que sigue a este mouseup ya lo manejamos acá: que MapLibre no lo vea (si no, una parada
        // se sumaría y se sacaría en el mismo clic).
        const tragar = (c: MouseEvent) => c.stopPropagation()
        contenedor.addEventListener('click', tragar, { capture: true, once: true })
        setTimeout(() => contenedor.removeEventListener('click', tragar, { capture: true }), 0)
        const [x, y] = relativo(e)
        const u = ultimo.current
        if (!arrastrando) {
          const r = contenedor.getBoundingClientRect()
          u.acciones.alClic(id, r.left + x, r.top + y)
          return
        }
        const s = sobre(e, x, y)
        if (s) u.acciones.alSoltar(id, s)
      }
      quitarArrastre = () => {
        window.removeEventListener('mousemove', moverPunto)
        window.removeEventListener('mouseup', soltarPunto)
        mapa.dragPan.enable()
        setArrastre(null)
        if (arrastrando) ultimo.current.acciones.alArrastre(false)
        quitarArrastre = null
      }
      mapa.dragPan.disable()
      window.addEventListener('mousemove', moverPunto)
      window.addEventListener('mouseup', soltarPunto)
    }

    const apretar = (ev: MouseEvent) => {
      if (ev.button !== 0 || ultimo.current.ubicando != null) return
      if (!ev.shiftKey) {
        if (!ultimo.current.arrastrable) return
        const [x, y] = relativo(ev)
        const id = tocadoEn(x, y)
        if (id == null) return
        ev.preventDefault()
        ev.stopPropagation()
        empezarArrastre(ev, id)
        return
      }
      ev.preventDefault()
      ev.stopPropagation()
      mapa.dragPan.disable()
      puntos = [relativo(ev)]
      setLazo([...puntos])
      window.addEventListener('mousemove', mover)
      window.addEventListener('mouseup', soltar)
    }
    contenedor.addEventListener('mousedown', apretar, true)
    return () => {
      mapa.off('click', alClic)
      mapa.off('contextmenu', alMenu)
      mapa.off('mousemove', alMover)
      mapa.off('mouseout', alSalir)
      contenedor.removeEventListener('mousedown', apretar, true)
      window.removeEventListener('mousemove', mover)
      window.removeEventListener('mouseup', soltar)
      quitarArrastre?.()
      if (pendiente) cancelAnimationFrame(pendiente)
    }
  }, [mapa])

  useEffect(() => {
    if (!mapa) return
    mapa.getCanvas().style.cursor = ubicando != null ? 'crosshair' : ''
  }, [mapa, ubicando])

  return (
    <>
      {pinesListos && <CapaPines oscuro={oscuro} hover={hover} />}
      {iconoListo === version && <CapaDeposito />}
      {lazo && lazo.length > 1 && <Lazo puntos={lazo} />}
      {arrastre && <LineaArrastre a={arrastre} />}
    </>
  )
}

/** Tamaño del pin con el mouse encima (un tercio más grande que el de TAMANO_PIN). */
const TAMANO_PIN_HOVER = ['interpolate', ['linear'], ['get', 'bultos'], 1, 0.84, 40, 0.97, 150, 1.11, 400, 1.28] as unknown as number

/**
 * Los pendientes como pines, debajo de las paradas asignadas (se monta cuando las imágenes ya están en el estilo).
 * Los bultos van a la derecha de la cabeza del pin; de cerca, el nombre abajo. Si no entran, se esconden los
 * textos y quedan los pines.
 */
function CapaPines({ oscuro, hover }: { oscuro: boolean; hover: number | null }) {
  const texto = oscuro ? '#e8e8ef' : '#2a2230'
  const halo = oscuro ? '#14161d' : '#ffffff'
  const pin = {
    'icon-image': IMAGEN_PIN,
    'icon-anchor': 'bottom' as const,
    'icon-offset': [0, BAJAR_PIN] as [number, number],
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
  }
  useCapa(
    {
      id: 'p-pend',
      type: 'symbol',
      source: 'p-pend',
      layout: {
        ...pin,
        'icon-size': TAMANO_PIN,
        // Los de más abajo en la pantalla, adelante (como pines clavados en un plano).
        'symbol-z-order': 'viewport-y',
        'text-field': ['to-string', ['get', 'bultos']],
        'text-font': ['Noto Sans Bold'],
        'text-size': 11,
        'text-anchor': 'left',
        'text-offset': AL_LADO_PIN,
        'text-optional': true,
      },
      paint: { 'text-color': texto, 'text-halo-color': halo, 'text-halo-width': 1.6 },
    },
    'p-asig-fija',
  )
  useCapa(
    {
      id: 'p-pend-nombre',
      type: 'symbol',
      source: 'p-pend',
      minzoom: 13,
      layout: {
        'text-field': ['get', 'nombre'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 10.5,
        'text-anchor': 'top',
        'text-offset': [0, 0.5],
        'text-max-width': 11,
        'text-optional': true,
      },
      paint: { 'text-color': texto, 'text-halo-color': halo, 'text-halo-width': 1.6, 'text-opacity': 0.85 },
    },
    'p-asig-fija',
  )
  // El que tiene el mouse encima (en el mapa o en la lista): el mismo pin, más grande y adelante de todos.
  useCapa(
    {
      id: 'p-pend-hover',
      type: 'symbol',
      source: 'p-pend',
      filter: ['==', ['get', 'id'], hover ?? -1],
      layout: { ...pin, 'icon-size': TAMANO_PIN_HOVER },
    },
    'p-asig-fija',
  )
  return null
}

/** El depósito, arriba de todo (se monta cuando el ícono ya está en el estilo). */
function CapaDeposito() {
  useCapa({
    id: 'p-deposito',
    type: 'symbol',
    source: 'p-deposito',
    layout: { 'icon-image': 'tms-deposito', 'icon-size': 1, 'icon-allow-overlap': true, 'icon-ignore-placement': true },
  })
  return null
}

function Lazo({ puntos }: { puntos: [number, number][] }) {
  const lazo = puntos
  return (
    <svg className="pointer-events-none absolute inset-0 z-[5] h-full w-full">
      <polygon
        points={lazo.map((p) => p.join(',')).join(' ')}
        className="fill-celeste/15 stroke-celeste"
        strokeWidth={2}
        strokeDasharray="6 4"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * Mientras se arrastra un punto: la línea desde donde estaba y qué pasa si se suelta. Va por encima de
 * los paneles (z-20 contra su z-10): al soltar sobre la pastilla de un camión se tiene que ver adónde va.
 */
function LineaArrastre({ a }: { a: Arrastre }) {
  const [x, y] = a.hasta
  return (
    <>
      <svg className="pointer-events-none absolute inset-0 z-20 h-full w-full">
        <line x1={a.desde[0]} y1={a.desde[1]} x2={x} y2={y} stroke={a.color} strokeWidth={2.5} strokeDasharray="5 4" strokeLinecap="round" />
        <circle cx={x} cy={y} r={7} fill={a.color} stroke="#ffffff" strokeWidth={2} />
      </svg>
      {/* Cerca del borde derecho (donde está el panel de la ruta) el cartel va a la izquierda del mouse. */}
      <div
        className="pointer-events-none absolute z-20 rounded-lg border border-borde bg-superficie/95 px-2 py-1 text-[11px] font-medium whitespace-nowrap shadow-flota"
        style={x > a.ancho - 700 ? { left: x - 14, top: y + 12, transform: 'translateX(-100%)' } : { left: x + 14, top: y + 12 }}
      >
        {a.texto}
      </div>
    </>
  )
}
