/**
 * Destinos: la libreta de direcciones con su punto en el mapa. Se corrige arrastrando el pin o
 * eligiendo un candidato de una búsqueda; se cargan las ventanas de recepción, la atención y qué
 * vehículo puede ir. El link `/destinos?d=<id>` abre la ficha de uno.
 */
import type { Map as MapaML } from 'maplibre-gl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useLocation, useSearch } from 'wouter'
import { post } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { useDatos } from '@/lib/useDatos'
import { useVivo } from '@/lib/vivo'
import { CapaZona, useZona } from '@/mapa/CapaZona'
import { Mapa, useMapa } from '@/mapa/Mapa'
import { MensajeError } from '@/ui/Estados'
import { CapaCandidatos, CapasDestinos, PinArrastrable } from './CapasDestinos'
import { clicParaMarcar, consultable } from './clic'
import { Ficha } from './Ficha'
import { Lista } from './Lista'
import { ESTADOS_GEO, estadoGeo, pasaFiltro, plano, type Candidato, type Destino, type FilaDestino, type Filtro } from './tipos'

/** Lo que tapan los paneles (para centrar el mapa en lo que se ve). */
const MARGEN = { top: 60, bottom: 60, left: 410, right: 440 }

export function Destinos() {
  const { puedeEditar } = useSesion()
  const { datos, setDatos, error, recargar } = useDatos<FilaDestino[]>('/api/destinos')
  const busqueda = useSearch()
  const [, navegar] = useLocation()
  const [texto, setTexto] = useState('')
  const [filtro, setFiltro] = useState<Filtro>('todos')
  const [elegidoId, setElegidoId] = useState<number | null>(() => {
    const d = Number(new URLSearchParams(busqueda).get('d'))
    return Number.isInteger(d) && d > 0 ? d : null
  })
  const [pendiente, setPendiente] = useState<{ lat: number; lng: number; etiqueta?: string } | null>(null)
  const [candidatos, setCandidatos] = useState<Candidato[]>([])
  const [resaltado, setResaltado] = useState<number | null>(null)
  const [ubicando, setUbicando] = useState(false)
  const mapa = useRef<MapaML | null>(null)
  const zona = useZona()

  // En vivo: lo que geocodifica el servidor o editan otros analistas aparece solo.
  const recarga = useRef<ReturnType<typeof setTimeout> | null>(null)
  useVivo(['pedidos'], (e) => {
    if (e.tipo === 'destino-editado' && e.datos && typeof e.datos === 'object' && 'id' in e.datos) {
      const d = e.datos as Destino
      setDatos((filas) => filas?.map((f) => (f.destino.id === d.id ? { ...f, destino: d } : f)) ?? filas)
      return
    }
    if (e.tipo === 'destino-ubicado' || e.tipo === 'sincronizado' || e.tipo === 'zona-cambiada') {
      if (recarga.current) clearTimeout(recarga.current)
      recarga.current = setTimeout(() => void recargar(), 800)
    }
  })

  const todas = useMemo(() => datos ?? [], [datos])
  const filas = useMemo(() => {
    const t = plano(texto.trim())
    return todas
      .filter((f) => pasaFiltro(f, filtro))
      .filter((f) => !t || plano(`${f.destino.nombre} ${f.destino.direccion} ${f.destino.localidad ?? ''} ${f.destino.geoNormalizada ?? ''}`).includes(t))
      .sort((a, b) => a.destino.nombre.localeCompare(b.destino.nombre, 'es'))
  }, [todas, filtro, texto])
  const elegida = todas.find((f) => f.destino.id === elegidoId) ?? null

  const elegir = useCallback(
    (id: number | null) => {
      setElegidoId(id)
      setPendiente(null)
      setCandidatos([])
      navegar(id ? `/destinos?d=${id}` : '/destinos', { replace: true })
    },
    [navegar],
  )

  // Al elegir uno, el mapa va hacia él (respetando los paneles).
  useEffect(() => {
    const d = elegida?.destino
    if (!d || d.lat == null || d.lng == null || !mapa.current) return
    mapa.current.easeTo({ center: [d.lng, d.lat], zoom: Math.max(mapa.current.getZoom(), 15), padding: MARGEN, duration: 650 })
    // Sólo cuando cambia el elegido, no cuando se edita.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elegidoId, elegida?.destino.lat == null])

  // Teclado: Esc cierra la ficha; ↑/↓ recorren la lista.
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable]')) return
      if (e.key === 'Escape' && elegidoId != null) elegir(null)
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && filas.length) {
        e.preventDefault()
        const i = filas.findIndex((f) => f.destino.id === elegidoId)
        const j = e.key === 'ArrowDown' ? Math.min(filas.length - 1, i + 1) : Math.max(0, i - 1)
        elegir(filas[i < 0 ? 0 : j].destino.id)
      }
    }
    window.addEventListener('keydown', tecla)
    return () => window.removeEventListener('keydown', tecla)
  }, [elegidoId, filas, elegir])

  /** Pone el destino nuevo en la lista (sin tocar el punto sin guardar: lo usa también el Deshacer, que puede llegar con otro elegido). */
  const alGuardado = (d: Destino) => setDatos((filas) => filas?.map((f) => (f.destino.id === d.id ? { ...f, destino: d } : f)) ?? filas)

  const ubicarFaltantes = async () => {
    setUbicando(true)
    try {
      const r = await post<{ ubicados: number; intentados: number }>('/api/destinos/ubicar')
      if (!r.intentados) toast.info('Ya tienen punto todos')
      else if (r.ubicados === r.intentados) toast.success(r.ubicados === 1 ? 'Se ubicó el que faltaba' : `Se ubicaron los ${r.ubicados} que faltaban`)
      else if (r.ubicados) toast.success(`Se ubicaron ${r.ubicados} de ${r.intentados}`, { description: 'Los otros no aparecen en el mapa: buscá la dirección o marcalos a mano.' })
      else toast.warning(r.intentados === 1 ? 'Se buscó de nuevo y no se encontró' : `Se buscaron de nuevo los ${r.intentados} y no se encontró ninguno`, { description: 'Buscá la dirección escrita de otra forma o hacé clic en el mapa para marcar el punto.' })
      void recargar()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setUbicando(false)
    }
  }

  const punto = pendiente ?? (elegida?.destino.lat != null && elegida.destino.lng != null ? { lat: elegida.destino.lat, lng: elegida.destino.lng } : null)

  return (
    <div className="relative h-full w-full">
      <Mapa alCrear={(m) => (mapa.current = m)}>
        <CapaZona poligonos={zona.datos?.zona.poligonos} />
        <CapasDestinos filas={filas} elegidoId={elegidoId} alElegir={elegir} />
        {candidatos.length > 0 && <CapaCandidatos candidatos={candidatos} resaltado={resaltado} />}
        {elegida && punto && <PinArrastrable posicion={punto} color={pendiente ? '#df1484' : ESTADOS_GEO[estadoGeo(elegida.destino)].color} editable={puedeEditar} alSoltar={(p) => setPendiente(p)} />}
        {elegida && puedeEditar && <MarcarConClic activo={!punto} alMarcar={(p) => setPendiente(p)} />}
      </Mapa>

      <Lista
        filas={filas}
        todas={todas}
        listo={datos != null}
        error={datos == null ? error : null}
        alReintentar={() => void recargar()}
        texto={texto}
        setTexto={setTexto}
        filtro={filtro}
        setFiltro={setFiltro}
        elegidoId={elegidoId}
        alElegir={elegir}
        alUbicarFaltantes={() => void ubicarFaltantes()}
        ubicando={ubicando}
        puedeEditar={puedeEditar}
      />

      {/* Sin datos, el error va en la lista (con reintentar); con datos, avisa que pueden estar viejos. */}
      {error && datos != null && (
        <div className="absolute top-4 left-1/2 z-20 -translate-x-1/2">
          <MensajeError alReintentar={() => void recargar()}>No se pudo actualizar la lista: {error}</MensajeError>
        </div>
      )}

      {elegida && (
        <Ficha
          key={elegida.destino.id}
          fila={elegida}
          puedeEditar={puedeEditar}
          pendiente={pendiente}
          alCerrar={() => elegir(null)}
          alMoverPunto={setPendiente}
          alDescartarPunto={() => setPendiente(null)}
          alGuardado={(d) => {
            alGuardado(d)
            setPendiente(null)
          }}
          alCambiado={alGuardado}
          candidatos={candidatos}
          setCandidatos={setCandidatos}
          resaltado={resaltado}
          setResaltado={setResaltado}
          alVerCandidato={(c) => mapa.current?.easeTo({ center: [c.lng, c.lat], zoom: Math.max(mapa.current.getZoom(), 16), padding: MARGEN, duration: 500 })}
        />
      )}

      {elegida && !punto && puedeEditar && (
        <div className="vidrio pointer-events-none absolute bottom-6 left-1/2 z-10 -translate-x-1/2 rounded-full px-4 py-2 text-sm text-suave shadow-flota">
          Hacé clic en el mapa donde está <b className="text-texto">{elegida.destino.nombre}</b>
        </div>
      )}
    </div>
  )
}

/** Un destino sin punto: el clic en el mapa lo marca (salvo que caiga sobre otro destino: ése lo elige). */
function MarcarConClic({ activo, alMarcar }: { activo: boolean; alMarcar: (p: { lat: number; lng: number }) => void }) {
  const { mapa } = useMapa()
  const marcar = useRef(alMarcar)
  marcar.current = alMarcar
  useEffect(() => {
    if (!mapa || !activo) return
    mapa.getCanvas().style.cursor = 'crosshair'
    const clic = clicParaMarcar(consultable(mapa), (p) => marcar.current(p))
    mapa.on('click', clic)
    return () => {
      mapa.off('click', clic)
      mapa.getCanvas().style.cursor = ''
    }
  }, [mapa, activo])
  return null
}
