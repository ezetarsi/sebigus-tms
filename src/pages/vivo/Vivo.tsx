/**
 * En vivo: los camiones moviéndose en el mapa, el recorrido planificado contra el real, cómo va cada
 * jornada (avance, atraso, fin proyectado, horas pagas que lleva, extra que se viene) y el feed de
 * alertas. Al tocar una jornada, su línea de tiempo plan contra real. Se actualiza solo por SSE.
 */
import { AlertTriangle, BellRing, CalendarDays, CircleCheck, Clock, Info, Radio, Signal, SignalZero, Siren, Timer, Truck } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { get } from '@/lib/api'
import { cn } from '@/lib/cn'
import { duracion, fechaCorta, hhmm, pct, pesosCorto } from '@/lib/formato'
import { useDatos } from '@/lib/useDatos'
import { useVivo } from '@/lib/vivo'
import { encuadrar, Mapa, useMapa } from '@/mapa/Mapa'
import { Insignia } from '@/ui/Insignia'
import { Panel } from '@/ui/Panel'
import { Cargando, Vacio } from '@/ui/Estados'
import { fechaBA } from '@shared/tiempo'
import type { AlertaVivo, DetalleJornada, EstadoVivo, JornadaVivo, NivelAlerta } from '@shared/chofer'
import { LineaTiempo } from './LineaTiempo'
import { CapasVivo, type Objetivo } from './MapaVivo'

type Aviso = { clave: string; jornadaId: number; nivel: NivelAlerta; texto: string; ts: string; activa?: boolean }
type EventoPosicion = { jornadaId: number; lat: number; lng: number; ts: string; velocidad: number | null; rumbo: number | null; precision: number | null }

export function Vivo() {
  const [fecha, setFecha] = useState(fechaBA())
  const { datos: estado, setDatos, recargar, cargando, error } = useDatos<EstadoVivo>(`/api/vivo/estado?fecha=${fecha}`)
  const [detalles, setDetalles] = useState<Map<number, DetalleJornada>>(new Map())
  const [objetivos, setObjetivos] = useState<Map<number, Objetivo>>(new Map())
  const [seleccion, setSeleccion] = useState<number | null>(null)
  const [feed, setFeed] = useState<Aviso[]>([])
  const [ahora, setAhora] = useState(Date.now())
  const [conectado, setConectado] = useState(false)
  const jornadas = useMemo(() => estado?.jornadas ?? [], [estado])
  const porId = useMemo(() => new Map(jornadas.map((j) => [j.id, j])), [jornadas])

  // Detalle (recorrido planificado y real, paradas) de cada jornada.
  const cargarDetalle = useCallback(async (id: number) => {
    try {
      const d = await get<DetalleJornada>(`/api/vivo/jornadas/${id}`)
      setDetalles((m) => new Map(m).set(id, d))
    } catch {
      /* se reintenta con la próxima actualización */
    }
  }, [])
  const ids = jornadas.map((j) => j.id).join(',')
  useEffect(() => {
    setDetalles(new Map())
    setSeleccion(null)
    setFeed([])
  }, [fecha])
  useEffect(() => {
    for (const id of ids ? ids.split(',').map(Number) : []) void cargarDetalle(id)
  }, [ids, cargarDetalle])

  // Las proyecciones dependen de la hora: cada 30 s se piden de nuevo (y el reloj, cada 15 s).
  useEffect(() => {
    const t = setInterval(() => void recargar(), 30_000)
    const r = setInterval(() => setAhora(Date.now()), 15_000)
    return () => {
      clearInterval(t)
      clearInterval(r)
    }
  }, [recargar])

  // Última posición de cada camión (de la API; después, de los eventos).
  useEffect(() => {
    setObjetivos((prev) => {
      const m = new Map(prev)
      for (const j of jornadas) if (j.ultimaPosicion && !m.has(j.id)) m.set(j.id, { lat: j.ultimaPosicion.lat, lng: j.ultimaPosicion.lng, rumbo: j.ultimaPosicion.rumbo })
      for (const id of [...m.keys()]) if (!jornadas.some((j) => j.id === id)) m.delete(id)
      return m
    })
  }, [jornadas])

  // Alertas activas al feed (una vez por clave).
  useEffect(() => {
    setFeed((f) => {
      const ya = new Set(f.map((a) => a.clave))
      const nuevas: Aviso[] = jornadas.flatMap((j) => j.alertas.filter((a) => !ya.has(a.clave)).map((a) => ({ ...a, ts: a.desde ?? new Date().toISOString(), activa: true })))
      const activas = new Set(jornadas.flatMap((j) => j.alertas.map((a) => a.clave)))
      return [...nuevas, ...f.map((a) => (a.activa && !activas.has(a.clave) ? { ...a, activa: false } : a))].slice(0, 80)
    })
  }, [jornadas])

  const recarga = useRef<ReturnType<typeof setTimeout> | null>(null)
  const programarRecarga = useCallback(() => {
    if (recarga.current) clearTimeout(recarga.current)
    recarga.current = setTimeout(() => void recargar(), 600)
  }, [recargar])

  useVivo(['vivo'], (e) => {
    setConectado(true)
    if (e.tipo === 'posicion') {
      const p = e.datos as EventoPosicion
      if (!porId.has(p.jornadaId)) return
      setObjetivos((m) => new Map(m).set(p.jornadaId, { lat: p.lat, lng: p.lng, rumbo: p.rumbo }))
      setDetalles((m) => {
        const d = m.get(p.jornadaId)
        if (!d) return m
        return new Map(m).set(p.jornadaId, { ...d, recorrido: [...d.recorrido, [p.lng, p.lat, Date.parse(p.ts)]] })
      })
      setDatos((est) =>
        est
          ? {
              ...est,
              jornadas: est.jornadas.map((j) =>
                j.id === p.jornadaId ? { ...j, ultimaPosicion: { lat: p.lat, lng: p.lng, ts: p.ts, velocidad: p.velocidad, rumbo: p.rumbo, precision: p.precision, bateria: null } } : j,
              ),
            }
          : est,
      )
    } else if (e.tipo === 'parada' || e.tipo === 'jornada') {
      const { jornadaId } = e.datos as { jornadaId: number }
      if (!porId.has(jornadaId)) return
      programarRecarga()
      void cargarDetalle(jornadaId)
    } else if (e.tipo === 'alerta') {
      const a = e.datos as { jornadaId: number; nivel: NivelAlerta; texto: string; ts: string }
      const j = porId.get(a.jornadaId)
      if (!j) return
      setFeed((f) => [{ clave: `ev:${a.ts}:${a.texto}`, ...a }, ...f].slice(0, 80))
      if (a.nivel !== 'info') toast.warning(a.texto, { description: j.vehiculo, duration: 6000 })
    }
  })

  const sel = seleccion != null ? porId.get(seleccion) : undefined
  const detalleSel = seleccion != null ? detalles.get(seleccion) : undefined
  const kpi = useMemo(() => {
    const total = jornadas.reduce((s, j) => s + j.paradas.total, 0)
    const cerradas = jornadas.reduce((s, j) => s + j.paradas.cerradas, 0)
    const entregadas = jornadas.reduce((s, j) => s + j.paradas.entregadas + j.paradas.parciales, 0)
    return {
      enRuta: jornadas.filter((j) => j.estado === 'en_curso').length,
      total,
      cerradas,
      entregadas,
      atrasados: jornadas.filter((j) => j.estado !== 'terminada' && (j.atrasoMin ?? 0) > 20).length,
      extra: jornadas.reduce((s, j) => s + j.costoExtraProyectado, 0),
      extraMin: jornadas.reduce((s, j) => s + j.extraPagaProyectadaMin, 0),
    }
  }, [jornadas])

  return (
    <div className="relative h-full w-full">
      <Mapa>
        <CapasVivo jornadas={jornadas} detalles={detalles} objetivos={objetivos} seleccion={seleccion} alElegir={setSeleccion} />
        <Encuadre detalles={detalles} seleccion={seleccion} deposito={estado?.deposito ?? null} />
      </Mapa>

      {/* Panel izquierdo: el día y las jornadas */}
      <Panel className="absolute top-3 bottom-3 left-3 z-10 flex w-[380px] flex-col overflow-hidden">
        <div className="border-b border-borde px-4 pt-3.5 pb-3">
          <div className="flex items-center gap-2">
            <Radio className="size-5 text-magenta" />
            <h1 className="font-display text-lg font-semibold">En vivo</h1>
            <span className={cn('ml-1 flex items-center gap-1 text-[11px]', conectado ? 'text-verde' : 'text-tenue')}>
              <span className={cn('size-1.5 rounded-full', conectado ? 'latido bg-verde' : 'bg-tenue')} />
              {conectado ? 'en directo' : 'conectando…'}
            </span>
            <label className="ml-auto flex items-center gap-1.5 rounded-lg border border-borde bg-superficie-2/60 px-2 py-1 text-xs text-suave">
              <CalendarDays className="size-3.5" />
              <input type="date" value={fecha} onChange={(e) => e.target.value && setFecha(e.target.value)} className="bg-transparent text-texto outline-none [color-scheme:inherit]" aria-label="Fecha" />
            </label>
          </div>
          <div className="mt-3 grid grid-cols-4 gap-2">
            <Mini etiqueta="En ruta" valor={`${kpi.enRuta}/${jornadas.length}`} />
            <Mini etiqueta="Paradas" valor={kpi.total ? pct(kpi.cerradas / kpi.total) : '—'} detalle={`${kpi.cerradas}/${kpi.total}`} />
            <Mini etiqueta="Atrasados" valor={String(kpi.atrasados)} tono={kpi.atrasados ? 'naranja' : undefined} />
            <Mini etiqueta="Extra" valor={kpi.extra ? pesosCorto(kpi.extra) : '$ 0'} detalle={kpi.extraMin ? duracion(kpi.extraMin) : 'nada'} tono={kpi.extra ? 'rojo' : 'verde'} />
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
          {cargando && !estado ? (
            <Cargando />
          ) : error ? (
            <Vacio titulo="No pude traer el estado">{error}</Vacio>
          ) : !jornadas.length ? (
            <Vacio icono={<Truck className="size-8" />} titulo={`No hay jornadas confirmadas el ${fechaCorta(fecha)}`}>
              Cuando el plan del día se confirme, los camiones aparecen acá con su recorrido.
            </Vacio>
          ) : (
            jornadas.map((j) => <TarjetaJornada key={j.id} j={j} ahora={ahora} elegida={seleccion === j.id} alElegir={() => setSeleccion(seleccion === j.id ? null : j.id)} />)
          )}
        </div>
      </Panel>

      {/* Alertas */}
      <PanelAlertas feed={feed} porId={porId} alElegir={setSeleccion} />

      {/* Línea de tiempo de la elegida */}
      <AnimatePresence>
        {sel && detalleSel && (
          <motion.div
            key={sel.id}
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            className="absolute right-16 bottom-3 left-[404px] z-10 h-[300px]"
          >
            <Panel solido className="h-full overflow-hidden">
              <LineaTiempo d={detalleSel} j={sel} ahora={ahora} alCerrar={() => setSeleccion(null)} />
            </Panel>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** Encuadra todo al cargar y la jornada elegida al elegirla. */
function Encuadre({ detalles, seleccion, deposito }: { detalles: Map<number, DetalleJornada>; seleccion: number | null; deposito: { lat: number; lng: number } | null }) {
  const { mapa } = useMapa()
  const hecho = useRef(false)
  // Los paneles tapan los costados (y abajo, la línea de tiempo); en pantallas chicas, margen chico.
  const ancho = mapa?.getContainer().clientWidth ?? 1400
  const margen = ancho > 1100 ? { top: 60, bottom: seleccion != null ? 330 : 60, left: 410, right: 360 } : 30
  useEffect(() => {
    if (!mapa || hecho.current || !detalles.size) return
    const pts = [...detalles.values()].flatMap((d) => [...(d.geometria ?? []).flat(), ...d.paradas.filter((p) => p.lat != null).map((p) => [p.lng!, p.lat!] as [number, number])])
    if (deposito) pts.push([deposito.lng, deposito.lat])
    if (pts.length) {
      encuadrar(mapa, pts, margen)
      hecho.current = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapa, detalles, deposito])
  useEffect(() => {
    if (!mapa || seleccion == null) return
    const d = detalles.get(seleccion)
    if (!d) return
    const pts = [...d.paradas.filter((p) => p.lat != null).map((p) => [p.lng!, p.lat!] as [number, number]), ...d.recorrido.map(([lng, lat]) => [lng, lat] as [number, number])]
    if (pts.length) encuadrar(mapa, pts, margen)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapa, seleccion])
  return null
}

function Mini({ etiqueta, valor, detalle, tono }: { etiqueta: string; valor: string; detalle?: string; tono?: 'verde' | 'naranja' | 'rojo' }) {
  return (
    <div className="min-w-0 rounded-xl bg-superficie-2/60 px-2 py-1.5">
      <div className="truncate text-[10px] font-medium tracking-wide text-tenue uppercase">{etiqueta}</div>
      <div className={cn('numeros truncate font-display text-base leading-tight font-semibold', tono === 'verde' && 'text-verde', tono === 'naranja' && 'text-naranja', tono === 'rojo' && 'text-rojo')}>{valor}</div>
      {detalle && <div className="numeros truncate text-[10px] text-suave">{detalle}</div>}
    </div>
  )
}

export function hace(iso: string | null, ahora: number): string {
  if (!iso) return 'nunca'
  const min = Math.round((ahora - Date.parse(iso)) / 60_000)
  if (min < 1) return 'recién'
  if (min < 60) return `hace ${min} min`
  return `hace ${duracion(min)}`
}

function TarjetaJornada({ j, ahora, elegida, alElegir }: { j: JornadaVivo; ahora: number; elegida: boolean; alElegir: () => void }) {
  const terminada = j.estado === 'terminada'
  const sinIniciar = j.estado === 'confirmada'
  const atraso = j.atrasoMin
  const tonoAtraso = atraso == null ? 'neutro' : atraso > 45 ? 'rojo' : atraso > 20 ? 'naranja' : atraso < -10 ? 'celeste' : 'verde'
  const textoAtraso = atraso == null ? 'Sin datos' : Math.abs(atraso) <= 5 ? 'A horario' : atraso > 0 ? `+${duracion(atraso)}` : `${duracion(-atraso)} antes`
  const consumido = Math.min(1.5, j.pagoConsumidoMin / j.pagasMin)
  const sinSenal = j.alertas.some((a) => a.tipo === 'sin_senal')
  const velocidad = j.ultimaPosicion?.velocidad
  return (
    <button
      onClick={alElegir}
      className={cn(
        'relative w-full overflow-hidden rounded-xl border bg-superficie/70 p-3 pl-4 text-left transition hover:bg-superficie',
        elegida ? 'border-transparent ring-2 ring-magenta/70' : 'border-borde',
      )}
    >
      <span className="absolute inset-y-0 left-0 w-1.5" style={{ background: j.color }} />
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-display text-sm font-semibold">{j.vehiculo}</div>
          <div className="truncate text-xs text-suave">
            {j.chofer ?? 'Chofer sin nombre'}
            {j.transportista ? ` · ${j.transportista}` : ''}
          </div>
        </div>
        {terminada ? (
          <Insignia tono="verde">
            <CircleCheck className="size-3" /> Terminó {j.finReal ? hhmmIso(j.finReal) : ''}
          </Insignia>
        ) : sinIniciar ? (
          <Insignia tono="neutro">Sin iniciar · {j.codigo}</Insignia>
        ) : (
          <Insignia tono={tonoAtraso}>{textoAtraso}</Insignia>
        )}
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-superficie-2">
          <div className="h-full bg-verde" style={{ width: `${((j.paradas.entregadas + j.paradas.parciales) / Math.max(1, j.paradas.total)) * 100}%` }} />
          <div className="h-full bg-rojo" style={{ width: `${(j.paradas.noEntregadas / Math.max(1, j.paradas.total)) * 100}%` }} />
          {j.paradas.enDestino > 0 && <div className="latido h-full bg-naranja" style={{ width: `${(j.paradas.enDestino / Math.max(1, j.paradas.total)) * 100}%` }} />}
        </div>
        <span className="numeros text-xs font-semibold">
          {j.paradas.cerradas}/{j.paradas.total}
        </span>
      </div>
      <div className="numeros mt-1 flex justify-between text-[11px] text-suave">
        <span>
          {Math.round(j.bultos.entregados)}/{Math.round(j.bultos.plan)} bultos
        </span>
        {!terminada && j.proxima && <span className="max-w-[60%] truncate">→ {j.proxima.nombre}</span>}
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
        <div className="flex items-center gap-1.5 text-suave">
          <Clock className="size-3.5 shrink-0" />
          <span className="numeros truncate">
            Fin {j.finPlan != null ? hhmm(j.finPlan) : '—'}
            {!terminada && j.finProyectado != null && j.finPlan != null && Math.abs(j.finProyectado - j.finPlan) > 5 && (
              <b className={cn('ml-1', j.finProyectado > j.finPlan ? 'text-naranja' : 'text-celeste')}>→ {hhmm(j.finProyectado)}</b>
            )}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-suave">
          {sinSenal ? <SignalZero className="size-3.5 shrink-0 text-rojo" /> : <Signal className="size-3.5 shrink-0" />}
          <span className={cn('truncate', sinSenal && 'font-semibold text-rojo')}>
            {j.ultimaPosicion ? hace(j.ultimaPosicion.ts, ahora) : sinIniciar ? 'sin GPS todavía' : 'sin GPS'}
            {velocidad != null && velocidad > 0.5 && !sinSenal ? ` · ${Math.round(velocidad * 3.6)} km/h` : ''}
          </span>
        </div>
        <div className="col-span-2">
          <div className="flex items-center justify-between text-suave">
            <span className="flex items-center gap-1.5">
              <Timer className="size-3.5" /> Horas pagas
            </span>
            <span className="numeros">
              {duracion(j.pagoConsumidoMin)} de {duracion(j.pagasMin)}
              {j.extraPagaProyectadaMin > 0 && <b className="ml-1.5 text-rojo">+{duracion(j.extraPagaProyectadaMin)} extra ({pesosCorto(j.costoExtraProyectado)})</b>}
            </span>
          </div>
          <div className="relative mt-1 h-1.5 overflow-hidden rounded-full bg-superficie-2">
            <div className={cn('h-full rounded-full', consumido > 1 ? 'bg-rojo' : 'bg-celeste')} style={{ width: `${Math.min(100, consumido * (100 / 1.5))}%` }} />
            <div className="absolute inset-y-0 w-px bg-texto/50" style={{ left: `${100 / 1.5}%` }} title="8 horas" />
          </div>
        </div>
      </div>

      {j.alertas.length > 0 && !terminada && (
        <div className="mt-2.5 flex flex-wrap gap-1">
          {j.alertas.map((a) => (
            <Insignia key={a.clave} tono={a.nivel === 'grave' ? 'rojo' : a.nivel === 'atencion' ? 'naranja' : 'celeste'}>
              <IconoAlerta a={a} /> {a.texto}
            </Insignia>
          ))}
        </div>
      )}
    </button>
  )
}

function IconoAlerta({ a }: { a: Pick<AlertaVivo, 'nivel'> }) {
  if (a.nivel === 'grave') return <Siren className="size-3" />
  if (a.nivel === 'atencion') return <AlertTriangle className="size-3" />
  return <Info className="size-3" />
}

const hhmmIso = (iso: string) =>
  new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))

function PanelAlertas({ feed, porId, alElegir }: { feed: Aviso[]; porId: Map<number, JornadaVivo>; alElegir: (id: number) => void }) {
  const [abierto, setAbierto] = useState(true)
  const activas = feed.filter((a) => a.activa).length
  return (
    <Panel className="absolute top-3 right-14 z-10 flex max-h-[calc(100%-1.5rem)] w-[330px] flex-col overflow-hidden">
      <button onClick={() => setAbierto((v) => !v)} className="flex items-center gap-2 px-4 py-3 text-left">
        <BellRing className={cn('size-4', activas ? 'text-naranja' : 'text-tenue')} />
        <span className="font-display text-sm font-semibold">Alertas</span>
        {activas > 0 && <Insignia tono="naranja">{activas} activas</Insignia>}
        <span className="ml-auto text-xs text-tenue">{abierto ? 'ocultar' : 'ver'}</span>
      </button>
      {abierto && (
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-borde">
          {!feed.length ? (
            <div className="px-4 py-5 text-center text-xs text-suave">Todo tranquilo por ahora.</div>
          ) : (
            <ul className="divide-y divide-borde">
              {feed.map((a) => {
                const j = porId.get(a.jornadaId)
                return (
                  <li key={a.clave}>
                    <button onClick={() => alElegir(a.jornadaId)} className={cn('flex w-full gap-2.5 px-4 py-2.5 text-left hover:bg-superficie-2/50', !a.activa && a.nivel !== 'info' && 'opacity-60')}>
                      <span className={cn('mt-0.5', a.nivel === 'grave' ? 'text-rojo' : a.nivel === 'atencion' ? 'text-naranja' : 'text-celeste')}>
                        <IconoAlerta a={a} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs leading-snug">{a.texto}</span>
                        <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-tenue">
                          <span className="size-2 rounded-full" style={{ background: j?.color }} />
                          {j?.vehiculo ?? `Jornada ${a.jornadaId}`} · {hhmmIso(a.ts)}
                          {a.activa && <b className="text-naranja">· sigue</b>}
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </Panel>
  )
}
