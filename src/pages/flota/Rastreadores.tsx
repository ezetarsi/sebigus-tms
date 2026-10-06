/**
 * Flota › Rastreadores GPS: los equipos de Sebigus que se entregan en el depósito al cargar y vuelven al final del día.
 * Alta y edición, y el estado de cada uno: dónde está (en un mapa), su batería, hace cuánto mandó y qué camión lo lleva
 * hoy. Arriba avisa si llegan datos de un equipo que no está dado de alta (para darlo de alta con un clic) y si este
 * servidor todavía no recibe posiciones (falta la clave).
 */
import type { FeatureCollection, Point } from 'geojson'
import type { MapLayerMouseEvent } from 'maplibre-gl'
import { AlertTriangle, Building, CircleCheck, History, MapPin, Pencil, Plus, Radio, Satellite, SatelliteDish, Trash2 } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { del, patch, post } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { fechaCorta } from '@/lib/formato'
import { ahoraMs } from '@/lib/reloj'
import { useDatos } from '@/lib/useDatos'
import { encuadrar, Mapa, useCapa, useFuente, useMapa } from '@/mapa/Mapa'
import { useTemaMapa } from '@/lib/tema'
import { Boton } from '@/ui/Boton'
import { Campo, Etiqueta } from '@/ui/Campo'
import { confirmar, Dialogo } from '@/ui/Dialogo'
import { Cargando, MensajeError, Vacio } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { Pista } from '@/ui/Pista'
import { MODELOS_RASTREADOR, TEXTO_FIN_ASIGNACION, textoDistanciaDeposito, type AsignacionVista, type EquipoDesconocido, type RastreadorVista, type RespuestaRastreadores } from '@shared/rastreo'
import { Bateria, COLOR_TONO, hace, olvidarRastreadores, senalDe } from './rastreo'

const horaCorta = (iso: string) => new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))

/** "hoy" o "del 5/10", para la jornada que lo lleva. */
function deCuando(fecha: string, ahora: number) {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date(ahora))
  return fecha === hoy ? 'hoy' : `del ${fechaCorta(fecha)}`
}

/** El próximo nombre libre: "GPS 4". */
function nombreSugerido(rs: RastreadorVista[]): string {
  const usados = new Set(rs.map((r) => r.nombre.trim().toLowerCase()))
  for (let n = rs.length + 1; ; n++) if (!usados.has(`gps ${n}`)) return `GPS ${n}`
}

export function Rastreadores() {
  const { puedeEditar } = useSesion()
  const { datos, error, recargar } = useDatos<RespuestaRastreadores>('/api/rastreo/rastreadores')
  const [ahora, setAhora] = useState(ahoraMs)
  const [editando, setEditando] = useState<RastreadorVista | 'nuevo' | { desconocido: EquipoDesconocido } | null>(null)
  const [elegido, setElegido] = useState<number | null>(null)

  // Al día solo: cada 15 s la lista (dónde está, batería) y cada segundo el "hace cuánto".
  useEffect(() => {
    const t = setInterval(() => void recargar(), 15_000)
    const s = setInterval(() => setAhora(ahoraMs()), 1000)
    return () => {
      clearInterval(t)
      clearInterval(s)
    }
  }, [recargar])

  const lista = useMemo(() => [...(datos?.rastreadores ?? [])].sort((a, b) => Number(!a.activo) - Number(!b.activo) || a.nombre.localeCompare(b.nombre, 'es', { numeric: true })), [datos])
  const alGuardar = () => {
    setEditando(null)
    olvidarRastreadores()
    void recargar()
  }

  if (!datos) return error ? <MensajeError alReintentar={() => void recargar()}>{error}</MensajeError> : <Cargando className="h-64" />
  const enUso = lista.filter((r) => r.jornada).length
  const mandando = lista.filter((r) => senalDe(r, ahora).tono === 'verde').length

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-sm text-suave">
          Los rastreadores 4G de Sebigus: se entregan en el depósito al cargar (se eligen en Planificar, en el camión o en la pantalla de los códigos) y vuelven al final del día. Su posición manda en
          En vivo; la app del chofer cubre lo que el rastreador no ve y sigue marcando las entregas.
        </p>
        {puedeEditar && (
          <Boton variante="primario" icono={<Plus className="size-4" />} onClick={() => setEditando('nuevo')}>
            Dar de alta
          </Boton>
        )}
      </div>

      <Ingreso datos={datos} />
      {datos.desconocidos.length > 0 && <Desconocidos lista={datos.desconocidos} ahora={ahora} alDarDeAlta={puedeEditar ? (d) => setEditando({ desconocido: d }) : undefined} />}

      {!lista.length ? (
        <div className="vidrio rounded-xl2">
          <Vacio icono={<SatelliteDish className="size-8" />} titulo="Todavía no hay rastreadores">
            Cuando lleguen los equipos (Teltonika TMT250 o Queclink GL320MG), dalos de alta con su IMEI y un nombre corto: "GPS 1", "GPS 2"… El nombre va en la hoja de ruta y en En vivo.
            {puedeEditar && (
              <Boton className="mx-auto mt-3" variante="primario" tamano="sm" icono={<Plus className="size-3.5" />} onClick={() => setEditando('nuevo')}>
                Dar de alta el primero
              </Boton>
            )}
          </Vacio>
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(380px,0.85fr)]">
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2 text-xs text-suave">
              <Insignia tono="verde">
                <span className="size-1.5 rounded-full bg-verde latido" /> {mandando} mandando
              </Insignia>
              <Insignia tono="celeste">
                <Satellite className="size-3" /> {enUso} en un camión
              </Insignia>
              <Insignia>{lista.length - enUso} sin camión</Insignia>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {lista.map((r, i) => (
                <motion.div key={r.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 10) * 0.03 }}>
                  <Tarjeta r={r} ahora={ahora} radioM={datos.radioDepositoM} elegido={elegido === r.id} alAbrir={() => setEditando(r)} alVer={() => setElegido(elegido === r.id ? null : r.id)} />
                </motion.div>
              ))}
            </div>
          </div>
          <div className="vidrio overflow-hidden rounded-xl2 xl:sticky xl:top-5 xl:self-start">
            <div className="flex items-center justify-between gap-2 border-b border-borde px-4 py-2.5">
              <span className="flex items-center gap-2 text-sm font-semibold">
                <MapPin className="size-4 text-magenta" /> Dónde están
              </span>
              <span className="text-[11px] text-tenue">la última posición de cada uno</span>
            </div>
            <div className="h-[460px]">
              <Mapa zoom={11}>
                <CapaRastreadores lista={lista} deposito={datos.deposito} ahora={ahora} elegido={elegido} alElegir={setElegido} />
              </Mapa>
            </div>
          </div>
        </div>
      )}

      {editando && (
        <EditarRastreador
          r={typeof editando === 'object' && 'id' in editando ? editando : null}
          inicial={typeof editando === 'object' && 'desconocido' in editando ? { identificador: editando.desconocido.identificador } : undefined}
          sugerido={nombreSugerido(lista)}
          puedeEditar={puedeEditar}
          alCerrar={() => setEditando(null)}
          alGuardar={alGuardar}
        />
      )}
    </div>
  )
}

/** Si este servidor recibe posiciones (tiene la clave) y por dónde. */
function Ingreso({ datos }: { datos: RespuestaRastreadores }) {
  const { traccar, osmand } = datos.ingreso
  if (!traccar && !osmand)
    return (
      <div className="vidrio flex items-start gap-3 rounded-xl2 border border-naranja/30 p-3.5">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-naranja/15 text-naranja">
          <AlertTriangle className="size-4" />
        </div>
        <div className="text-sm">
          <p className="font-medium">Este servidor todavía no recibe posiciones de los rastreadores</p>
          <p className="mt-0.5 text-xs text-suave">
            Falta la clave del ingreso (RASTREO_CLAVE) y Traccar, que recibe los equipos y le pasa cada posición al TMS: ver docs/rastreadores.md. Igual podés darlos de alta y asignarlos.
          </p>
        </div>
      </div>
    )
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-suave">
      <Radio className="size-3.5 text-verde" />
      Recibiendo posiciones:
      <Insignia tono={traccar ? 'verde' : 'neutro'}>{traccar ? <CircleCheck className="size-3" /> : null} Traccar (Teltonika, Queclink)</Insignia>
      <Insignia tono={osmand ? 'verde' : 'neutro'}>{osmand ? <CircleCheck className="size-3" /> : null} OsmAnd (Traccar Client en un celular)</Insignia>
    </div>
  )
}

function Desconocidos({ lista, ahora, alDarDeAlta }: { lista: EquipoDesconocido[]; ahora: number; alDarDeAlta?: (d: EquipoDesconocido) => void }) {
  return (
    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="vidrio flex items-start gap-3 rounded-xl2 border border-celeste/30 p-3.5">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-celeste/15 text-celeste">
        <SatelliteDish className="size-4" />
      </div>
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium">{lista.length === 1 ? 'Llegan datos de un equipo que no está dado de alta' : `Llegan datos de ${lista.length} equipos que no están dados de alta`}</p>
        <ul className="mt-1.5 space-y-1">
          {lista.map((d) => (
            <li key={d.identificador} className="flex flex-wrap items-center gap-2 text-xs text-suave">
              <code className="rounded bg-superficie-2 px-1.5 py-0.5 font-mono text-texto">{d.identificador}</code>
              <span>
                por {d.via === 'traccar' ? `Traccar${d.protocolo ? ` (${d.protocolo})` : ''}` : 'OsmAnd'} · {d.mensajes} {d.mensajes === 1 ? 'mensaje' : 'mensajes'} · el último {hace(Date.parse(d.ultimo), ahora)}
              </span>
              {alDarDeAlta && (
                <button type="button" onClick={() => alDarDeAlta(d)} className="font-medium text-celeste hover:underline">
                  Darlo de alta →
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </motion.div>
  )
}

function Tarjeta({ r, ahora, radioM, elegido, alAbrir, alVer }: { r: RastreadorVista; ahora: number; radioM: number; elegido: boolean; alAbrir: () => void; alVer: () => void }) {
  const s = senalDe(r, ahora)
  const donde = textoDistanciaDeposito(r.metrosDeposito, radioM)
  return (
    <div
      className={cn(
        'group relative flex h-full flex-col gap-3 overflow-hidden rounded-xl border bg-superficie/80 p-3.5 transition hover:-translate-y-0.5 hover:shadow-flota',
        elegido ? 'border-magenta/60 shadow-flota' : 'border-borde hover:border-magenta/40',
        !r.activo && 'opacity-60',
      )}
    >
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: r.jornada?.color ?? COLOR_TONO[s.tono] }} />
      <div className="flex items-start gap-3 pl-1">
        <button type="button" onClick={alVer} className="relative flex size-10 shrink-0 items-center justify-center rounded-2xl bg-superficie-2 text-texto" aria-label={`Ver ${r.nombre} en el mapa`} title="Ver en el mapa">
          <Satellite className="size-5" />
          <span className={cn('absolute -top-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-superficie', s.tono === 'verde' && 'latido')} style={{ background: COLOR_TONO[s.tono] }} />
        </button>
        <button type="button" onClick={alAbrir} className="min-w-0 flex-1 text-left" aria-label={`Abrir ${r.nombre}`}>
          <div className="flex items-center gap-2">
            <span className="truncate font-display text-base font-semibold">{r.nombre}</span>
            <Pencil className="size-3.5 shrink-0 text-tenue opacity-0 transition group-hover:opacity-100" />
          </div>
          <div className="truncate text-[11px] text-tenue">{r.modelo ?? 'Modelo sin cargar'}</div>
          <div className="truncate font-mono text-[10.5px] text-tenue" title="IMEI">{r.identificador}</div>
        </button>
        <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: `${COLOR_TONO[s.tono]}26`, color: COLOR_TONO[s.tono] }}>
          {s.texto}
        </span>
      </div>
      <div className="pl-1 text-xs">
        {r.jornada ? (
          <span className="flex items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full" style={{ background: r.jornada.color }} />
            <span className="truncate">
              En el <b className="font-semibold">{r.jornada.vehiculo}</b>
              <span className="text-suave">
                {' '}
                · {deCuando(r.jornada.fecha, ahora)} desde las {horaCorta(r.jornada.desde)}
              </span>
            </span>
          </span>
        ) : (
          <span className="flex items-center gap-1.5 text-suave">
            <Building className="size-3.5" /> {r.activo ? 'Sin camión' : 'Dado de baja'}
          </span>
        )}
      </div>
      <div className="mt-auto grid grid-cols-3 gap-2 border-t border-borde/70 pt-2.5 pl-1 text-xs">
        <Mini etiqueta="Dónde">{donde ? <span title={donde}>{donde}</span> : <span className="text-tenue">no se sabe</span>}</Mini>
        <Mini etiqueta="Batería">
          <Bateria pct={r.bateria} cargando={r.cargando} />
        </Mini>
        <Mini etiqueta="Mandó">
          <Pista texto={r.protocolo ? `Por ${r.protocolo}` : 'Todavía no mandó nada'}>
            <span className="numeros">{r.ultimaSenal ? hace(Date.parse(r.ultimaSenal), ahora) : 'nunca'}</span>
          </Pista>
        </Mini>
      </div>
    </div>
  )
}

function Mini({ etiqueta, children }: { etiqueta: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] tracking-wide text-tenue uppercase">{etiqueta}</div>
      <div className="truncate font-medium">{children}</div>
    </div>
  )
}

/** Los rastreadores en el mapa: un punto por equipo (del color de su estado) con su nombre, y el depósito. */
function CapaRastreadores({ lista, deposito, ahora, elegido, alElegir }: { lista: RastreadorVista[]; deposito: RespuestaRastreadores['deposito']; ahora: number; elegido: number | null; alElegir: (id: number | null) => void }) {
  const { mapa } = useMapa()
  const oscuro = useTemaMapa() === 'dark'
  // El color cambia con el tiempo (mandando → callado): se recalcula cada 15 s, no cada segundo.
  const minuto = Math.floor(ahora / 15_000)
  const puntos = useMemo<FeatureCollection<Point>>(
    () => ({
      type: 'FeatureCollection',
      features: lista
        .filter((r) => r.ultima)
        .map((r) => ({
          type: 'Feature' as const,
          properties: { id: r.id, nombre: r.nombre, color: r.jornada?.color ?? COLOR_TONO[senalDe(r, minuto * 15_000).tono], elegido: r.id === elegido },
          geometry: { type: 'Point' as const, coordinates: [r.ultima!.lng, r.ultima!.lat] },
        })),
    }),
    [lista, minuto, elegido],
  )
  const dep = useMemo<FeatureCollection<Point>>(
    () => ({ type: 'FeatureCollection', features: deposito ? [{ type: 'Feature', properties: { nombre: deposito.nombre }, geometry: { type: 'Point', coordinates: [deposito.lng, deposito.lat] } }] : [] }),
    [deposito],
  )
  useFuente('rastreo-deposito', dep)
  useFuente('rastreo-equipos', puntos)
  useCapa({ id: 'rastreo-deposito', type: 'circle', source: 'rastreo-deposito', paint: { 'circle-radius': 9, 'circle-color': '#df1484', 'circle-opacity': 0.2, 'circle-stroke-color': '#df1484', 'circle-stroke-width': 2 } })
  useCapa({
    id: 'rastreo-equipos-halo',
    type: 'circle',
    source: 'rastreo-equipos',
    paint: { 'circle-radius': ['case', ['get', 'elegido'], 20, 13], 'circle-color': ['get', 'color'], 'circle-opacity': 0.22 },
  })
  useCapa({
    id: 'rastreo-equipos',
    type: 'circle',
    source: 'rastreo-equipos',
    paint: { 'circle-radius': ['case', ['get', 'elegido'], 9, 7], 'circle-color': ['get', 'color'], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 },
  })
  useCapa({
    id: 'rastreo-nombres',
    type: 'symbol',
    source: 'rastreo-equipos',
    layout: { 'text-field': ['get', 'nombre'], 'text-size': 12, 'text-offset': [0, 1.35], 'text-anchor': 'top', 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true },
    paint: { 'text-color': oscuro ? '#e8e8ef' : '#2a2230', 'text-halo-color': oscuro ? '#14161d' : '#ffffff', 'text-halo-width': 1.6 },
  })
  // Encuadre: al abrir, los que tienen posición y el depósito; al elegir uno, ése.
  const [encuadrado, setEncuadrado] = useState(false)
  useEffect(() => {
    if (!mapa) return
    if (elegido != null) {
      const r = lista.find((x) => x.id === elegido)
      if (r?.ultima) mapa.flyTo({ center: [r.ultima.lng, r.ultima.lat], zoom: Math.max(mapa.getZoom(), 14), duration: 700 })
      else toast.message('Ese rastreador todavía no mandó su posición.')
      return
    }
    if (encuadrado) return
    const pts: [number, number][] = [...lista.filter((r) => r.ultima).map((r) => [r.ultima!.lng, r.ultima!.lat] as [number, number]), ...(deposito ? [[deposito.lng, deposito.lat] as [number, number]] : [])]
    if (pts.length > 1) encuadrar(mapa, pts, 60)
    else if (pts.length) mapa.jumpTo({ center: pts[0], zoom: 12.5 })
    if (pts.length) setEncuadrado(true)
  }, [mapa, elegido, lista, deposito, encuadrado])
  useEffect(() => {
    if (!mapa) return
    const alClic = (e: MapLayerMouseEvent) => {
      const id = Number(e.features?.[0]?.properties?.id)
      if (Number.isFinite(id)) alElegir(id)
    }
    const entrar = () => (mapa.getCanvas().style.cursor = 'pointer')
    const salir = () => (mapa.getCanvas().style.cursor = '')
    mapa.on('click', 'rastreo-equipos', alClic)
    mapa.on('mouseenter', 'rastreo-equipos', entrar)
    mapa.on('mouseleave', 'rastreo-equipos', salir)
    return () => {
      mapa.off('click', 'rastreo-equipos', alClic)
      mapa.off('mouseenter', 'rastreo-equipos', entrar)
      mapa.off('mouseleave', 'rastreo-equipos', salir)
    }
  }, [mapa, alElegir])
  return null
}

function EditarRastreador({
  r,
  inicial,
  sugerido,
  puedeEditar,
  alCerrar,
  alGuardar,
}: {
  r: RastreadorVista | null
  inicial?: { identificador: string }
  sugerido: string
  puedeEditar: boolean
  alCerrar: () => void
  alGuardar: () => void
}) {
  const [f, setF] = useState({
    nombre: r?.nombre ?? sugerido,
    identificador: r?.identificador ?? inicial?.identificador ?? '',
    modelo: r?.modelo ?? '',
    nota: r?.nota ?? '',
    activo: r?.activo ?? true,
  })
  const [guardando, setGuardando] = useState(false)
  const historia = useDatos<{ asignaciones: AsignacionVista[] }>(r ? `/api/rastreo/rastreadores/${r.id}/asignaciones` : null)

  const guardar = async () => {
    const identificador = f.identificador.replace(/\s+/g, '')
    if (!f.nombre.trim()) return toast.error('Ponele un nombre corto ("GPS 1").')
    if (identificador.length < 3) return toast.error('Falta el identificador: el IMEI que está en la etiqueta del equipo.')
    setGuardando(true)
    try {
      const cuerpo = { nombre: f.nombre.trim(), identificador, modelo: f.modelo.trim() || null, nota: f.nota.trim() || null }
      if (r) await patch(`/api/rastreo/rastreadores/${r.id}`, { ...cuerpo, activo: f.activo })
      else await post('/api/rastreo/rastreadores', cuerpo)
      toast.success(r ? `${cuerpo.nombre} guardado` : `${cuerpo.nombre} dado de alta`)
      alGuardar()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  const borrar = async () => {
    if (!r) return
    if (!(await confirmar({ titulo: `¿Borrar ${r.nombre}?`, descripcion: 'Nunca se usó, así que no queda nada de él. Si se usó, hay que darlo de baja.', aceptar: 'Borrar', peligro: true }))) return
    try {
      await del(`/api/rastreo/rastreadores/${r.id}`)
      toast.success(`${r.nombre} borrado`)
      alGuardar()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const sugerencias = MODELOS_RASTREADOR.filter((m) => m !== f.modelo)
  return (
    <Dialogo
      abierto
      alCambiar={(a) => !a && alCerrar()}
      ancho={r ? 'max-w-3xl' : 'max-w-lg'}
      titulo={
        <span className="flex items-center gap-2">
          <Satellite className="size-5 text-magenta" />
          {r ? r.nombre : 'Dar de alta un rastreador'}
        </span>
      }
      descripcion={r ? `${r.modelo ?? 'Rastreador'} · IMEI ${r.identificador}` : 'Con el IMEI (está en la etiqueta del equipo y en la caja) el TMS reconoce lo que manda.'}
      pie={
        puedeEditar ? (
          <>
            {r && r.usos === 0 && (
              <Boton variante="fantasma" className="mr-auto text-rojo hover:text-rojo" icono={<Trash2 className="size-4" />} onClick={() => void borrar()}>
                Borrar
              </Boton>
            )}
            <Boton variante="fantasma" onClick={alCerrar}>
              Cancelar
            </Boton>
            <Boton variante="primario" cargando={guardando} onClick={() => void guardar()}>
              {r ? 'Guardar' : 'Dar de alta'}
            </Boton>
          </>
        ) : undefined
      }
    >
      <div className={cn('grid gap-6', r && 'lg:grid-cols-2')}>
        <fieldset disabled={!puedeEditar} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <Etiqueta ayuda="en la hoja y En vivo">Nombre</Etiqueta>
              <Campo value={f.nombre} maxLength={40} onChange={(e) => setF({ ...f, nombre: e.target.value })} placeholder="GPS 1" />
            </label>
            <label className="block">
              <Etiqueta ayuda="(IMEI)">Identificador</Etiqueta>
              <Campo value={f.identificador} inputMode="numeric" className="font-mono" onChange={(e) => setF({ ...f, identificador: e.target.value })} placeholder="352093081234561" />
            </label>
          </div>
          <label className="block">
            <Etiqueta>Modelo</Etiqueta>
            <Campo value={f.modelo} maxLength={60} onChange={(e) => setF({ ...f, modelo: e.target.value })} placeholder="Teltonika TMT250" />
          </label>
          {puedeEditar && sugerencias.length > 0 && (
            <div className="-mt-1 flex flex-wrap gap-1.5">
              {sugerencias.map((m) => (
                <button key={m} type="button" onClick={() => setF({ ...f, modelo: m })} className="inline-flex items-center gap-1 rounded-full border border-dashed border-borde px-2.5 py-0.5 text-xs text-suave hover:border-celeste/50 hover:text-texto">
                  <Plus className="size-3" /> {m}
                </button>
              ))}
            </div>
          )}
          <label className="block">
            <Etiqueta>Nota</Etiqueta>
            <textarea
              className="min-h-16 w-full rounded-xl border border-borde bg-superficie-2/70 px-3 py-2 text-sm outline-none focus:border-celeste/60"
              value={f.nota}
              maxLength={500}
              placeholder="Chip Personal M2M, línea 11 5555-1234; estuche negro…"
              onChange={(e) => setF({ ...f, nota: e.target.value })}
            />
          </label>
          {r && (
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-[#df1484]" checked={f.activo} onChange={(e) => setF({ ...f, activo: e.target.checked })} />
              Activo <span className="text-xs text-tenue">(dado de baja no se ofrece para los camiones, y si lleva uno, se lo saca)</span>
            </label>
          )}
          <div className="rounded-xl bg-superficie-2/60 p-3 text-xs text-suave">
            <p className="mb-1 font-medium text-texto">Para que mande</p>
            El equipo manda a Traccar (en el servidor de Sebigus) y Traccar le pasa cada posición al TMS: en el equipo va el APN del chip, la IP o el dominio del servidor y el puerto de su
            protocolo (Teltonika 5027, Queclink 5004). Intervalo: cada 30 s andando y cada 2 a 5 min quieto. Ver docs/rastreadores.md.
          </div>
        </fieldset>
        {r && (
          <div className="min-w-0">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <History className="size-4 text-celeste" /> Qué camiones lo llevaron
            </div>
            {!historia.datos ? (
              <Cargando />
            ) : !historia.datos.asignaciones.length ? (
              <div className="rounded-xl border border-dashed border-borde p-5 text-center text-xs text-suave">Todavía no lo llevó ningún camión: se elige en Planificar, al cargar.</div>
            ) : (
              <div className="max-h-80 overflow-auto rounded-xl border border-borde">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-superficie text-left text-tenue">
                    <tr>
                      <th className="px-2.5 py-2 font-medium">Día</th>
                      <th className="px-2.5 py-2 font-medium">Camión</th>
                      <th className="px-2.5 py-2 font-medium">Horario</th>
                      <th className="px-2.5 py-2 font-medium">Terminó</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historia.datos.asignaciones.map((a) => (
                      <tr key={a.id} className="border-t border-borde/60">
                        <td className="px-2.5 py-1.5 whitespace-nowrap">{fechaCorta(a.fecha)}</td>
                        <td className="px-2.5 py-1.5">
                          <span className="flex items-center gap-1.5">
                            <span className="size-2 shrink-0 rounded-full" style={{ background: a.color }} />
                            <span className="truncate">{a.vehiculo}</span>
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap numeros">
                          {horaCorta(a.desde)}–{a.hasta ? horaCorta(a.hasta) : <Insignia tono="verde">lo lleva</Insignia>}
                        </td>
                        <td className="px-2.5 py-1.5 text-suave">
                          {a.motivoFin ? TEXTO_FIN_ASIGNACION[a.motivoFin] : '—'}
                          {a.por ? <span className="block text-[10px] text-tenue">asignó {a.por}</span> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialogo>
  )
}
