/**
 * El depósito: de dónde salen los camiones y adónde vuelven. La dirección se busca y el pin se
 * arrastra en el mapa para dejarlo justo en el portón. Al moverlo se recalculan los regresos.
 */
import maplibregl from 'maplibre-gl'
import { AlertTriangle, Crosshair, MapPin, RotateCcw, Save, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { get, patch } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { useDatos } from '@/lib/useDatos'
import { Mapa, useMapa } from '@/mapa/Mapa'
import { Boton } from '@/ui/Boton'
import { Campo, Etiqueta } from '@/ui/Campo'
import { Cargando, MensajeError } from '@/ui/Estados'
import { Bloque } from './Configuracion'

type DepositoT = { id: number; nombre: string; direccion: string; lat: number; lng: number; principal: boolean }
type Punto = { lat: number; lng: number }

/** El pin del depósito: un marcador arrastrable (es uno solo, va como marcador y no como capa). */
function Pin({ punto, alMover, editable, volar }: { punto: Punto; alMover: (p: Punto) => void; editable: boolean; volar: number }) {
  const { mapa } = useMapa()
  const marcador = useRef<maplibregl.Marker | null>(null)
  const alMoverRef = useRef(alMover)
  alMoverRef.current = alMover
  useEffect(() => {
    if (!mapa) return
    const el = document.createElement('div')
    el.className = 'flex size-10 items-center justify-center rounded-full bg-magenta text-white shadow-[0_8px_24px_-6px_rgb(223_20_132/0.9)] ring-4 ring-white/80'
    el.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 8.35V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.35A2 2 0 0 1 3.26 6.5l8-3.2a2 2 0 0 1 1.48 0l8 3.2A2 2 0 0 1 22 8.35Z"/><path d="M6 18h12"/><path d="M6 14h12"/><rect width="12" height="12" x="6" y="10"/></svg>'
    const m = new maplibregl.Marker({ element: el, draggable: editable }).setLngLat([punto.lng, punto.lat]).addTo(mapa)
    m.on('dragend', () => {
      const p = m.getLngLat()
      alMoverRef.current({ lat: p.lat, lng: p.lng })
    })
    marcador.current = m
    return () => {
      m.remove()
      marcador.current = null
    }
    // El marcador se crea una vez por mapa; la posición se actualiza abajo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapa, editable])
  useEffect(() => {
    marcador.current?.setLngLat([punto.lng, punto.lat])
  }, [punto.lat, punto.lng])
  useEffect(() => {
    if (mapa && volar) mapa.flyTo({ center: [punto.lng, punto.lat], zoom: 16, duration: 900 })
    // Sólo cuando se pide volar (buscar una dirección o "centrar").
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [volar])
  return null
}

export function Deposito() {
  const { puedeEditar } = useSesion()
  const { datos, error, recargar } = useDatos<DepositoT[]>('/api/depositos')
  const d = datos?.find((x) => x.principal) ?? datos?.[0]
  const [nombre, setNombre] = useState('')
  const [direccion, setDireccion] = useState('')
  const [punto, setPunto] = useState<Punto | null>(null)
  const [volar, setVolar] = useState(0)
  const [buscando, setBuscando] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [aviso, setAviso] = useState<string | null>(null)

  useEffect(() => {
    if (!d) return
    setNombre(d.nombre)
    // La del depósito provisorio no es una dirección: el campo arranca vacío para escribir la real.
    setDireccion(/a confirmar/i.test(d.direccion) ? '' : d.direccion)
    setPunto({ lat: d.lat, lng: d.lng })
  }, [d])

  if (error) return <MensajeError>{error}</MensajeError>
  if (!datos) return <Cargando />
  if (!d || !punto) return <MensajeError>No hay ningún depósito cargado.</MensajeError>

  const provisorio = /a confirmar/i.test(d.direccion) || !d.direccion.trim()
  const direccionOriginal = /a confirmar/i.test(d.direccion) ? '' : d.direccion
  const cambio = nombre !== d.nombre || direccion !== direccionOriginal || Math.abs(punto.lat - d.lat) > 1e-7 || Math.abs(punto.lng - d.lng) > 1e-7

  const buscar = async () => {
    if (direccion.trim().length < 4) return toast.error('Escribí la dirección del depósito.')
    setBuscando(true)
    setAviso(null)
    try {
      const r = await get<{ lat: number; lng: number; normalizada: string | null; dudosa: boolean }>(`/api/configuracion/geocodificar?q=${encodeURIComponent(direccion)}`)
      setPunto({ lat: r.lat, lng: r.lng })
      setVolar((v) => v + 1)
      setAviso(r.dudosa ? `La encontré${r.normalizada ? ` como "${r.normalizada}"` : ''}, pero no es exacta: arrastrá el pin hasta el portón.` : `Encontrada${r.normalizada ? `: ${r.normalizada}` : ''}. Ajustá el pin si hace falta.`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBuscando(false)
    }
  }

  const guardar = async () => {
    setGuardando(true)
    try {
      await patch(`/api/depositos/${d.id}`, { nombre: nombre.trim(), direccion: direccion.trim(), lat: punto.lat, lng: punto.lng })
      toast.success('Depósito guardado. Se recalculan los regresos al depósito.')
      void recargar()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  return (
    <div className="space-y-5">
      {provisorio && (
        <div className="flex items-start gap-3 rounded-xl2 border border-naranja/40 bg-naranja/12 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-naranja" />
          <div>
            <b>La ubicación del depósito es provisoria.</b> Con ella se calculan todas las rutas, las cargas y el regreso al depósito de los costos: buscá la dirección y dejá el pin
            en el portón por donde salen los camiones.
          </div>
        </div>
      )}
      <Bloque titulo="Depósito" bajada="De dónde salen los camiones a la mañana y adónde vuelven a cargar.">
        <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
          <fieldset disabled={!puedeEditar} className="space-y-4">
            <label className="block">
              <Etiqueta>Nombre</Etiqueta>
              <Campo value={nombre} onChange={(e) => setNombre(e.target.value)} />
            </label>
            <label className="block">
              <Etiqueta>Dirección</Etiqueta>
              <div className="flex gap-2">
                <Campo
                  icono={<MapPin className="size-4" />}
                  value={direccion}
                  placeholder="Calle 123, Localidad"
                  onChange={(e) => setDireccion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void buscar()
                    }
                  }}
                />
                <Boton icono={<Search className="size-4" />} cargando={buscando} onClick={() => void buscar()}>
                  Buscar
                </Boton>
              </div>
            </label>
            {aviso && <p className="rounded-xl bg-superficie-2/70 px-3 py-2 text-xs text-suave">{aviso}</p>}
            <div className="rounded-xl bg-superficie-2/60 px-3 py-2 text-xs text-suave">
              <div className="mb-1 font-medium text-texto">Punto en el mapa</div>
              <span className="numeros">
                {punto.lat.toFixed(6)}, {punto.lng.toFixed(6)}
              </span>
              {puedeEditar && <span className="block text-tenue">Arrastrá el pin para corregirlo.</span>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Boton variante="fantasma" icono={<Crosshair className="size-4" />} onClick={() => setVolar((v) => v + 1)}>
                Centrar
              </Boton>
              {cambio && puedeEditar && (
                <>
                  <Boton
                    variante="fantasma"
                    icono={<RotateCcw className="size-4" />}
                    onClick={() => {
                      setNombre(d.nombre)
                      setDireccion(direccionOriginal)
                      setPunto({ lat: d.lat, lng: d.lng })
                      setVolar((v) => v + 1)
                    }}
                  >
                    Descartar
                  </Boton>
                  <Boton variante="primario" icono={<Save className="size-4" />} cargando={guardando} onClick={() => void guardar()}>
                    Guardar
                  </Boton>
                </>
              )}
            </div>
          </fieldset>
          <div className="h-[420px] overflow-hidden rounded-xl border border-borde">
            <Mapa centro={[punto.lng, punto.lat]} zoom={14}>
              <Pin punto={punto} alMover={setPunto} editable={puedeEditar} volar={volar} />
            </Mapa>
          </div>
        </div>
      </Bloque>
    </div>
  )
}
