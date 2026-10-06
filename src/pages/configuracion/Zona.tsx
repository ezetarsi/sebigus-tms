/**
 * Zona de reparto: hasta dónde llegan nuestros camiones. Lo que cae afuera no se rutea y aparece en Planificar como
 * "fuera de zona" para revisarlo (suele ser un punto mal ubicado o un remito que tendría que ir por expreso).
 *
 * Por defecto es el AMBA (CABA y los 40 partidos, límites del IGN). Se edita en el mapa: arrastrar un vértice lo
 * mueve, tocar un punto chico del medio de un lado agrega uno, doble clic en un vértice lo borra. También se puede
 * importar un GeoJSON (un Polygon o MultiPolygon de geojson.io, QGIS…) o volver al AMBA.
 */
import type { Feature, FeatureCollection } from 'geojson'
import type { MapLayerMouseEvent, MapMouseEvent } from 'maplibre-gl'
import { AlertTriangle, Download, ExternalLink, Pencil, RotateCcw, Save, Upload, Undo2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useLocation } from 'wouter'
import { dentroDeZona, poligonosDeGeojson, validarPoligonos, type Poligonos } from '@shared/alcance'
import { del, put } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { entero, numero } from '@/lib/formato'
import { useDatos } from '@/lib/useDatos'
import { CapaZona, useZona } from '@/mapa/CapaZona'
import { encuadrar, Mapa, useCapa, useFuente, useMapa } from '@/mapa/Mapa'
import { Boton } from '@/ui/Boton'
import { Campo, Etiqueta } from '@/ui/Campo'
import { Cargando, MensajeError } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { Kpi } from '@/ui/Kpi'
import type { FilaDestino } from '../destinos/tipos'
import { Bloque } from './Configuracion'

type Ref = { p: number; a: number; i: number }

/** Anillos sin el último punto repetido (para editar) y de vuelta cerrados. */
const abrir = (pol: Poligonos): Poligonos => pol.map((p) => p.map((a) => a.slice(0, -1)))
const cerrar = (pol: Poligonos): Poligonos => pol.map((p) => p.map((a) => [...a, a[0]]))

function mover(pol: Poligonos, r: Ref, punto: [number, number]): Poligonos {
  return pol.map((p, pi) => (pi !== r.p ? p : p.map((a, ai) => (ai !== r.a ? a : a.map((v, vi) => (vi === r.i ? punto : v))))))
}
function insertar(pol: Poligonos, r: Ref, punto: [number, number]): Poligonos {
  return pol.map((p, pi) => (pi !== r.p ? p : p.map((a, ai) => (ai !== r.a ? a : [...a.slice(0, r.i + 1), punto, ...a.slice(r.i + 1)]))))
}
function borrar(pol: Poligonos, r: Ref): Poligonos {
  return pol.map((p, pi) => (pi !== r.p ? p : p.map((a, ai) => (ai !== r.a || a.length <= 3 ? a : a.filter((_, vi) => vi !== r.i)))))
}

/** Vértices y puntos medios (para agregar) de la zona abierta, como capas del mapa. */
function Editor({ abierta, setAbierta }: { abierta: Poligonos; setAbierta: (f: (p: Poligonos) => Poligonos) => void }) {
  const { mapa } = useMapa()
  const vertices = useMemo<FeatureCollection>(() => {
    const features: Feature[] = []
    abierta.forEach((p, pi) =>
      p.forEach((a, ai) =>
        a.forEach((v, i) => {
          features.push({ type: 'Feature', properties: { p: pi, a: ai, i, tipo: 'v' }, geometry: { type: 'Point', coordinates: v } })
          const w = a[(i + 1) % a.length]
          features.push({ type: 'Feature', properties: { p: pi, a: ai, i, tipo: 'm' }, geometry: { type: 'Point', coordinates: [(v[0] + w[0]) / 2, (v[1] + w[1]) / 2] } })
        }),
      ),
    )
    return { type: 'FeatureCollection', features }
  }, [abierta])
  useFuente('zona-edicion', vertices)
  useCapa({
    id: 'zona-medios',
    type: 'circle',
    source: 'zona-edicion',
    filter: ['==', ['get', 'tipo'], 'm'],
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 2, 13, 4], 'circle-color': '#00a8e2', 'circle-opacity': 0.55 },
  })
  useCapa({
    id: 'zona-vertices',
    type: 'circle',
    source: 'zona-edicion',
    filter: ['==', ['get', 'tipo'], 'v'],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 3.5, 13, 6],
      'circle-color': '#ffffff',
      'circle-stroke-color': '#df1484',
      'circle-stroke-width': 2,
    },
  })

  const set = useRef(setAbierta)
  set.current = setAbierta
  useEffect(() => {
    if (!mapa) return
    let arrastre: Ref | null = null
    const ref = (e: MapLayerMouseEvent): Ref | null => {
      const f = e.features?.[0]
      if (!f?.properties) return null
      return { p: Number(f.properties.p), a: Number(f.properties.a), i: Number(f.properties.i) }
    }
    const abajo = (e: MapLayerMouseEvent) => {
      const r = ref(e)
      if (!r) return
      e.preventDefault()
      arrastre = r
      mapa.getCanvas().style.cursor = 'grabbing'
    }
    const moverse = (e: MapMouseEvent) => {
      if (!arrastre) return
      const r = arrastre
      set.current((pol) => mover(pol, r, [Math.round(e.lngLat.lng * 1e6) / 1e6, Math.round(e.lngLat.lat * 1e6) / 1e6]))
    }
    const arriba = () => {
      if (!arrastre) return
      arrastre = null
      mapa.getCanvas().style.cursor = ''
    }
    const agregar = (e: MapLayerMouseEvent) => {
      const r = ref(e)
      if (!r) return
      set.current((pol) => insertar(pol, r, [Math.round(e.lngLat.lng * 1e6) / 1e6, Math.round(e.lngLat.lat * 1e6) / 1e6]))
    }
    const quitar = (e: MapLayerMouseEvent) => {
      const r = ref(e)
      if (!r) return
      e.preventDefault()
      set.current((pol) => borrar(pol, r))
    }
    const mano = () => (mapa.getCanvas().style.cursor = 'pointer')
    const sinMano = () => {
      if (!arrastre) mapa.getCanvas().style.cursor = ''
    }
    mapa.on('mousedown', 'zona-vertices', abajo)
    mapa.on('mousemove', moverse)
    mapa.on('mouseup', arriba)
    mapa.on('click', 'zona-medios', agregar)
    mapa.on('dblclick', 'zona-vertices', quitar)
    mapa.on('mouseenter', 'zona-vertices', mano)
    mapa.on('mouseleave', 'zona-vertices', sinMano)
    mapa.on('mouseenter', 'zona-medios', mano)
    mapa.on('mouseleave', 'zona-medios', sinMano)
    return () => {
      mapa.off('mousedown', 'zona-vertices', abajo)
      mapa.off('mousemove', moverse)
      mapa.off('mouseup', arriba)
      mapa.off('click', 'zona-medios', agregar)
      mapa.off('dblclick', 'zona-vertices', quitar)
      mapa.off('mouseenter', 'zona-vertices', mano)
      mapa.off('mouseleave', 'zona-vertices', sinMano)
      mapa.off('mouseenter', 'zona-medios', mano)
      mapa.off('mouseleave', 'zona-medios', sinMano)
      mapa.getCanvas().style.cursor = ''
    }
  }, [mapa])
  return null
}

/** Los destinos con su color: verde adentro, naranja afuera (con lo que se está editando). */
function Puntos({ filas, poligonos }: { filas: FilaDestino[]; poligonos: Poligonos }) {
  const fc = useMemo<FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: filas
        .filter((f) => f.destino.lat != null && f.destino.lng != null)
        .map((f) => ({
          type: 'Feature',
          properties: { fuera: !dentroDeZona({ poligonos }, f.destino.lat!, f.destino.lng!), pendientes: f.pendientes > 0 },
          geometry: { type: 'Point', coordinates: [f.destino.lng!, f.destino.lat!] },
        })),
    }),
    [filas, poligonos],
  )
  useFuente('zona-destinos', fc)
  useCapa({
    id: 'zona-destinos',
    type: 'circle',
    source: 'zona-destinos',
    paint: {
      'circle-radius': ['case', ['get', 'fuera'], 5.5, 3.5],
      'circle-color': ['case', ['get', 'fuera'], '#f08a01', '#41ab34'],
      'circle-opacity': ['case', ['get', 'pendientes'], 0.95, 0.45],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': ['case', ['get', 'fuera'], 1.5, 0],
    },
  })
  return null
}

function Encuadre({ poligonos, version }: { poligonos: Poligonos; version: number }) {
  const { mapa } = useMapa()
  useEffect(() => {
    if (mapa) encuadrar(mapa, poligonos.flatMap((p) => p[0]), 30)
    // Sólo al cargar o al importar/restablecer (no mientras se arrastra).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapa, version])
  return null
}

export function Zona() {
  const { puedeEditar } = useSesion()
  const [, navegar] = useLocation()
  const { datos, error, recargar } = useZona()
  const destinos = useDatos<FilaDestino[]>('/api/destinos')
  const [abierta, setAbierta] = useState<Poligonos | null>(null)
  const [nombre, setNombre] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [encuadre, setEncuadre] = useState(0)
  const archivo = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (datos) setNombre(datos.zona.nombre)
  }, [datos])

  const editando = abierta != null
  const poligonos = useMemo(() => (abierta ? cerrar(abierta) : (datos?.zona.poligonos ?? [])), [abierta, datos])
  const filas = useMemo(() => destinos.datos ?? [], [destinos.datos])
  const vista = useMemo(() => {
    let fuera = 0
    let fueraPendientes = 0
    let conPunto = 0
    for (const f of filas) {
      if (f.destino.lat == null || f.destino.lng == null) continue
      conPunto++
      if (!dentroDeZona({ poligonos }, f.destino.lat, f.destino.lng)) {
        fuera++
        if (f.pendientes > 0) fueraPendientes++
      }
    }
    return { fuera, fueraPendientes, conPunto }
  }, [filas, poligonos])
  const vertices = poligonos.reduce((s, p) => s + p.reduce((t, a) => t + a.length - 1, 0), 0)

  if (error) return <MensajeError alReintentar={() => void recargar()}>{error}</MensajeError>
  if (!datos) return <Cargando />
  const sinDestinos = destinos.error ? (
    <button type="button" className="text-sm font-medium text-rojo hover:underline" onClick={() => void destinos.recargar()}>
      Reintentar
    </button>
  ) : (
    <span className="text-tenue">…</span>
  )

  const guardar = async () => {
    const v = validarPoligonos(poligonos)
    if (!v.ok) return toast.error(v.motivo)
    setGuardando(true)
    try {
      const r = await put<{ fuera: number; cambiados: number }>('/api/zona', { nombre: nombre.trim() || 'Zona de reparto', poligonos: v.poligonos })
      toast.success(`Zona guardada: ${r.fuera} destinos quedan fuera${r.cambiados ? ` (${r.cambiados} cambiaron)` : ''}.`)
      setAbierta(null)
      void recargar()
      void destinos.recargar()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  const restablecer = async () => {
    if (!window.confirm('¿Volver a la zona de fábrica (el AMBA: CABA y los 40 partidos)?')) return
    setGuardando(true)
    try {
      const r = await del<{ fuera: number }>('/api/zona')
      toast.success(`Zona de vuelta al AMBA: ${r.fuera} destinos fuera.`)
      setAbierta(null)
      await recargar()
      void destinos.recargar()
      setEncuadre((x) => x + 1)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  const importar = async (f: File) => {
    try {
      const pol = poligonosDeGeojson(JSON.parse(await f.text()))
      if (!pol) return toast.error('El archivo no tiene ningún polígono (Polygon o MultiPolygon).')
      const v = validarPoligonos(pol)
      if (!v.ok) return toast.error(v.motivo)
      setAbierta(abrir(v.poligonos))
      setEncuadre((x) => x + 1)
      toast.info('Zona importada: revisala en el mapa y guardala.')
    } catch {
      toast.error('No pude leer el archivo: tiene que ser un GeoJSON.')
    }
  }

  const exportar = () => {
    const geo = { type: 'Feature', properties: { nombre: datos.zona.nombre }, geometry: { type: 'MultiPolygon', coordinates: poligonos } }
    const url = URL.createObjectURL(new Blob([JSON.stringify(geo)], { type: 'application/geo+json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'zona-de-reparto.geojson'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-5">
      <Bloque
        titulo="Zona de reparto"
        bajada={
          <>
            Hasta dónde llevan nuestros camiones: se rutean el <b>reparto propio</b>, los <b>expresos</b> (los llevamos a su depósito) y lo que no tiene
            transportista, si el destino cae adentro. Los <b>retiros</b> nunca. Lo que queda afuera aparece en Planificar como <b>fuera de zona</b> para revisarlo.
          </>
        }
        derecha={
          <div className="flex flex-wrap items-center gap-2">
            {datos.zona.porDefecto ? <Insignia tono="celeste">De fábrica</Insignia> : <Insignia tono="magenta">Personalizada</Insignia>}
          </div>
        }
      >
        <div className="grid gap-5 lg:grid-cols-[1fr_2fr]">
          <div className="space-y-4">
            <label className="block">
              <Etiqueta>Nombre</Etiqueta>
              <Campo value={nombre} disabled={!puedeEditar} onChange={(e) => setNombre(e.target.value)} maxLength={80} />
            </label>
            <div className="grid grid-cols-2 gap-3 rounded-xl bg-superficie-2/60 p-3">
              {/* Mientras se leen los destinos (o si fallaron) no se dice "0": no se sabe todavía. */}
              <Kpi etiqueta="Destinos con punto" valor={destinos.datos ? entero(vista.conPunto) : sinDestinos} />
              <Kpi
                etiqueta={editando ? 'Quedarían afuera' : 'Fuera de zona'}
                valor={destinos.datos ? entero(vista.fuera) : sinDestinos}
                tono={destinos.datos ? (vista.fuera ? 'alerta' : 'bueno') : undefined}
                detalle={destinos.datos ? `${entero(vista.fueraPendientes)} con pendientes` : destinos.error ? 'no se pudieron leer' : 'leyendo los destinos…'}
              />
              <Kpi etiqueta="Vértices" valor={entero(vertices)} />
              <Kpi etiqueta="Cambiada" valor={datos.zona.actualizado ? new Date(datos.zona.actualizado).toLocaleDateString('es-AR') : '—'} />
            </div>
            {puedeEditar && (
              <div className="flex flex-wrap gap-2">
                {!editando ? (
                  <Boton variante="primario" icono={<Pencil className="size-4" />} onClick={() => setAbierta(abrir(datos.zona.poligonos))}>
                    Editar el borde
                  </Boton>
                ) : (
                  <>
                    <Boton variante="primario" icono={<Save className="size-4" />} cargando={guardando} onClick={() => void guardar()}>
                      Guardar
                    </Boton>
                    <Boton variante="fantasma" icono={<Undo2 className="size-4" />} onClick={() => setAbierta(null)}>
                      Descartar
                    </Boton>
                  </>
                )}
                <Boton variante="secundario" icono={<Upload className="size-4" />} onClick={() => archivo.current?.click()}>
                  Importar GeoJSON
                </Boton>
                <input
                  ref={archivo}
                  type="file"
                  accept=".geojson,.json,application/geo+json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void importar(f)
                  }}
                />
                <Boton variante="fantasma" icono={<Download className="size-4" />} onClick={exportar}>
                  Exportar
                </Boton>
                {!datos.zona.porDefecto && (
                  <Boton variante="fantasma" icono={<RotateCcw className="size-4" />} cargando={guardando && !editando} onClick={() => void restablecer()}>
                    Volver al AMBA
                  </Boton>
                )}
              </div>
            )}
            {editando && (
              <p className="rounded-xl bg-superficie-2/70 px-3 py-2 text-xs leading-relaxed text-suave">
                <b className="text-texto">Arrastrá</b> un vértice para moverlo, <b className="text-texto">tocá</b> un punto celeste del medio de un lado para agregar uno
                y hacé <b className="text-texto">doble clic</b> en un vértice para borrarlo. Los puntos naranjas son destinos que quedarían afuera.
              </p>
            )}
          </div>
          <div className="h-[520px] overflow-hidden rounded-xl border border-borde">
            <Mapa zoom={8.6}>
              <CapaZona id="zona-config" poligonos={poligonos} />
              <Puntos filas={filas} poligonos={poligonos} />
              {editando && abierta && <Editor abierta={abierta} setAbierta={(f) => setAbierta((p) => (p ? f(p) : p))} />}
              <Encuadre poligonos={poligonos} version={encuadre} />
            </Mapa>
          </div>
        </div>
      </Bloque>

      <Bloque
        titulo="Para revisar"
        bajada="Destinos fuera de la zona con remitos pendientes: no entran al mapa de Planificar. Suele ser un punto mal ubicado (corregilo en Destinos) o algo que tendría que ir por expreso."
      >
        {!datos.fueraConPendientes.length ? (
          <p className="text-sm text-suave">Nada fuera de zona con remitos pendientes.</p>
        ) : (
          <ul className="divide-y divide-borde/60">
            {datos.fueraConPendientes.map((d) => (
              <li key={d.id} className="flex items-center gap-3 py-2">
                <AlertTriangle className="size-4 shrink-0 text-naranja" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{d.nombre}</div>
                  <div className="truncate text-xs text-tenue">
                    {d.direccion}
                    {d.localidad ? ` · ${d.localidad}` : ''}
                  </div>
                </div>
                {d.geoFuente === 'manual' && <Insignia tono="magenta">marcado a mano</Insignia>}
                <span className="numeros shrink-0 text-xs text-suave">
                  {d.remitos} rem. · {numero(d.bultos)} b.
                </span>
                <Boton tamano="sm" variante="fantasma" icono={<ExternalLink className="size-3.5" />} onClick={() => navegar(`/destinos?d=${d.id}`)}>
                  Ver
                </Boton>
              </li>
            ))}
          </ul>
        )}
      </Bloque>
    </div>
  )
}
