/**
 * En vivo: el control de los transportes en tiempo real.
 *
 * Todos los camiones a la vez en el mapa, moviéndose suave, con un temporizador pegado a cada uno
 * (cuánto le falta para su próximo destino, en rojo si llega tarde) y la línea por las calles de a
 * dónde tiene que ir; lo ya recorrido y lo planificado, en otro estilo y apagables. A la izquierda la
 * lista con filtros (transportista, estado, zona, alertas, atrasados, jornadas) y un buscador que se
 * recuerdan; a la derecha el feed de alertas y de lo que va detectando el GPS. Al elegir un camión se
 * atenúan los demás y abajo aparece todo lo que se sabe de él (y se lo puede seguir con la cámara).
 * "Repetir el día" reproduce los recorridos en el tiempo y la "pantalla de control" es para un
 * monitor en la pared: pantalla completa, sin menús, con las alertas grandes. Si no se eligió otra
 * fecha, sigue al día real (pasa la medianoche sola); la pantalla de control muestra siempre hoy.
 */
import { Filter, History, Maximize, Minimize, Radio, Truck } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { duracion, fechaCorta, pct, pesosCorto } from '@/lib/formato'
import { encuadrar, Mapa, useMapa } from '@/mapa/Mapa'
import { Panel } from '@/ui/Panel'
import { Cargando, Vacio } from '@/ui/Estados'
import type { DetalleJornada } from '@shared/chofer'
import { horaCorta } from './ChipCamion'
import { useAhora, useEnVivo } from './datos'
import { eleccionFecha, fechaVisible, useHoy } from './dia'
import { filtrar, hayFiltros, sanearFiltros, useCapas, useFiltros } from './filtros'
import { CapasVivo } from './MapaVivo'
import { BarraFiltros, BarraRepetir, BotonCapas, ListaAlertas, PanelCamion, TarjetaCamion } from './Paneles'

export function Vivo() {
  const [control, setControl] = useState(() => new URLSearchParams(window.location.search).get('control') === '1')
  const hoy = useHoy()
  /** La fecha elegida a mano en el calendario (null = seguir el día de hoy). */
  const [elegida, setElegida] = useState<string | null>(null)
  const fecha = fechaVisible(elegida, hoy, control)
  const v = useEnVivo(fecha)
  // Lo del momento (estado, alertas, atrasados, jornadas, búsqueda) vale sólo el día en que se eligió.
  const [guardados, cambiarFiltros, limpiarFiltros] = useFiltros(hoy)
  // Lo recordado que hoy no existe (una jornada de otro día, un transportista sin camiones) no deja la pantalla vacía.
  const filtros = useMemo(() => sanearFiltros(guardados, v.jornadas), [guardados, v.jornadas])
  const [capas, cambiarCapas] = useCapas()
  const [seleccion, setSeleccion] = useState<number | null>(null)
  const [seguir, setSeguir] = useState(false)
  const [repetir, setRepetir] = useState<{ t: number; jugando: boolean; velocidad: number } | null>(null)
  // Otro día (la medianoche o el calendario): lo que se estaba repitiendo era del anterior.
  useEffect(() => setRepetir(null), [fecha])

  const visibles = useMemo(() => filtrar(v.jornadas, filtros), [v.jornadas, filtros])
  const sel = seleccion != null ? v.porId.get(seleccion) : undefined
  const elegir = (id: number | null) => {
    setSeleccion((s) => (id === s ? s : id))
    if (id == null) setSeguir(false)
  }
  useEffect(() => {
    if (seleccion != null && !visibles.some((j) => j.id === seleccion)) setSeleccion(null)
  }, [visibles, seleccion])
  // El elegido se refresca más seguido (estados en el tiempo, hitos).
  const { cargarDetalle } = v
  useEffect(() => {
    if (seleccion == null) return
    void cargarDetalle(seleccion)
    const t = setInterval(() => void cargarDetalle(seleccion), 15_000)
    return () => clearInterval(t)
  }, [seleccion, cargarDetalle])

  // ── Repetir el día: el rango es el de los recorridos de los camiones visibles.
  const rango = useMemo(() => {
    let a = Infinity
    let b = -Infinity
    for (const j of visibles) {
      const r = v.detalles.get(j.id)?.recorrido
      if (r?.length) {
        a = Math.min(a, r[0][2])
        b = Math.max(b, r[r.length - 1][2])
      }
    }
    return Number.isFinite(a) ? { desde: a, hasta: b } : null
  }, [visibles, v.detalles])
  useEffect(() => {
    if (!repetir?.jugando || !rango) return
    let ultimo = performance.now()
    const t = setInterval(() => {
      const ahora = performance.now()
      const dt = ahora - ultimo
      ultimo = ahora
      setRepetir((r) => {
        if (!r) return r
        const nt = r.t + dt * r.velocidad
        return nt >= rango.hasta ? { ...r, t: rango.hasta, jugando: false } : { ...r, t: nt }
      })
    }, 100)
    return () => clearInterval(t)
  }, [repetir?.jugando, rango])

  // ── Pantalla de control: pantalla completa (y se sale con Esc).
  const raiz = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!control) return
    void raiz.current?.requestFullscreen?.().catch(() => {})
    const alSalir = () => !document.fullscreenElement && setControl(false)
    document.addEventListener('fullscreenchange', alSalir)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setControl(false)
    window.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('fullscreenchange', alSalir)
      window.removeEventListener('keydown', esc)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [control])

  const kpi = useMemo(() => {
    const js = visibles
    const total = js.reduce((s, j) => s + j.paradas.total, 0)
    const cerradas = js.reduce((s, j) => s + j.paradas.cerradas, 0)
    return {
      enRuta: js.filter((j) => j.estado === 'en_curso').length,
      total,
      cerradas,
      atrasados: js.filter((j) => j.estado !== 'terminada' && (j.atrasoMin ?? 0) > 20).length,
      alertas: js.reduce((s, j) => s + j.alertas.filter((a) => a.nivel !== 'info').length, 0),
      extra: js.reduce((s, j) => s + j.costoExtraProyectado, 0),
      extraMin: js.reduce((s, j) => s + j.extraPagaProyectadaMin, 0),
    }
  }, [visibles])

  const margenIzq = control ? 16 : 412
  const margenDer = control ? 476 : 360

  return (
    <div ref={raiz} className={cn('relative h-full w-full bg-fondo', control && 'fixed inset-0 z-[60]')}>
      <Mapa>
        <CapasVivo
          jornadas={visibles}
          detalles={v.detalles}
          objetivos={v.objetivos}
          rutas={v.rutas}
          capas={capas}
          seleccion={seleccion}
          seguir={seguir}
          repetir={repetir?.t ?? null}
          alElegir={elegir}
        />
        <Encuadre detalles={v.detalles} visibles={visibles.map((j) => j.id)} seleccion={seleccion} deposito={v.estado?.deposito ?? null} margen={{ top: 70, bottom: seleccion != null ? 350 : 70, left: margenIzq, right: margenDer }} seguir={seguir} />
      </Mapa>

      {/* Arriba: capas, repetir y pantalla de control (en la de control no se mete debajo del panel de la derecha: baja de línea). */}
      <div className={cn('absolute top-3 z-20 flex items-center gap-2', control ? 'left-4 flex-wrap' : 'left-[404px]')} style={control ? { right: margenDer + 8 } : undefined}>
        {control && <RelojControl fecha={fecha} conectado={v.conectado} />}
        <BotonCapas capas={capas} cambiar={cambiarCapas} />
        <button
          onClick={() => setRepetir((r) => (r ? null : rango ? { t: rango.desde, jugando: true, velocidad: 120 } : null))}
          disabled={!rango}
          className={cn('vidrio flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-medium shadow-flota disabled:opacity-40', repetir && 'ring-2 ring-magenta')}
        >
          <History className="size-4" /> Repetir el día
        </button>
        <button onClick={() => setControl((c) => !c)} className="vidrio flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-medium shadow-flota">
          {control ? <Minimize className="size-4" /> : <Maximize className="size-4" />} {control ? 'Salir de la pantalla de control' : 'Pantalla de control'}
        </button>
        {control && (
          <div className="vidrio flex h-9 items-center gap-4 rounded-xl px-4 text-xs shadow-flota">
            <KpiLinea etiqueta="En ruta" valor={`${kpi.enRuta}/${visibles.length}`} />
            <KpiLinea etiqueta="Paradas" valor={kpi.total ? pct(kpi.cerradas / kpi.total) : '—'} />
            <KpiLinea etiqueta="Atrasados" valor={String(kpi.atrasados)} tono={kpi.atrasados ? 'text-naranja' : undefined} />
            <KpiLinea etiqueta="Extra" valor={kpi.extra ? pesosCorto(kpi.extra) : '$ 0'} tono={kpi.extra ? 'text-rojo' : 'text-verde'} />
          </div>
        )}
        {control && hayFiltros(filtros) && v.jornadas.length > 0 && (
          // En la pantalla de control no se ven los filtros: que se sepa que hay y se puedan sacar.
          <button onClick={limpiarFiltros} className="vidrio flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-magenta shadow-flota" title="Sacar los filtros">
            <Filter className="size-3.5" /> Filtrado: {visibles.length} de {v.jornadas.length} · Limpiar
          </button>
        )}
      </div>

      {/* Izquierda: el día, los filtros y los camiones */}
      {!control && (
        <Panel className="absolute top-3 bottom-3 left-3 z-10 flex w-[388px] flex-col overflow-hidden">
          <div className="border-b border-borde px-4 pt-3.5 pb-3">
            <div className="flex items-center gap-2">
              <Radio className="size-5 shrink-0 text-magenta" />
              {/* El título no se parte: si falta lugar, lo que se achica es la latencia. */}
              <h1 className="shrink-0 font-display text-lg font-semibold whitespace-nowrap">En vivo</h1>
              <Latencia conectado={v.conectado} huboConexion={v.huboConexion} latencia={v.latencia} />
              {/* El calendario ya trae su ícono: uno solo, y le queda lugar a la latencia. */}
              <label className="ml-auto flex shrink-0 items-center rounded-lg border border-borde bg-superficie-2/60 px-2 py-1 text-xs text-suave" title="Ver otro día">
                <input type="date" value={fecha} onChange={(e) => e.target.value && setElegida(eleccionFecha(e.target.value, hoy))} className="bg-transparent text-texto outline-none" aria-label="Fecha" />
              </label>
            </div>
            <div className="mt-3 grid grid-cols-4 gap-2">
              <Mini etiqueta="En ruta" valor={`${kpi.enRuta}/${visibles.length}`} />
              <Mini etiqueta="Paradas" valor={kpi.total ? pct(kpi.cerradas / kpi.total) : '—'} detalle={`${kpi.cerradas}/${kpi.total}`} />
              <Mini etiqueta="Atrasados" valor={String(kpi.atrasados)} tono={kpi.atrasados ? 'naranja' : undefined} detalle={`${kpi.alertas} alertas`} />
              <Mini etiqueta="Extra" valor={kpi.extra ? pesosCorto(kpi.extra) : '$ 0'} detalle={kpi.extraMin ? duracion(kpi.extraMin) : 'nada'} tono={kpi.extra ? 'rojo' : 'verde'} />
            </div>
            <div className="mt-3">
              <BarraFiltros jornadas={v.jornadas} filtros={filtros} cambiar={cambiarFiltros} limpiar={limpiarFiltros} visibles={visibles.length} />
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {v.cargando && !v.estado ? (
              <Cargando />
            ) : v.error ? (
              <Vacio titulo="No pude traer el estado">{v.error}</Vacio>
            ) : !v.jornadas.length ? (
              <Vacio icono={<Truck className="size-8" />} titulo={`No hay jornadas confirmadas el ${fechaCorta(fecha)}`}>
                Cuando el plan del día se confirme, los camiones aparecen acá con su recorrido.
              </Vacio>
            ) : !visibles.length ? (
              <Vacio titulo="Ningún camión con estos filtros">
                <button onClick={limpiarFiltros} className="text-magenta underline">
                  Limpiar los filtros
                </button>
              </Vacio>
            ) : (
              visibles.map((j) => <TarjetaCamion key={j.id} j={j} elegida={seleccion === j.id} alElegir={() => elegir(seleccion === j.id ? null : j.id)} />)
            )}
          </div>
        </Panel>
      )}

      {/* Derecha: alertas (y en la pantalla de control, los camiones en grande) */}
      <Panel className={cn('absolute top-3 right-14 z-10 flex flex-col overflow-hidden', control ? 'bottom-3 w-[450px]' : 'max-h-[calc(100%-1.5rem)] w-[330px]', !control && sel && 'max-h-[calc(100%-25rem)]')}>
        {control ? (
          <div className="flex h-full min-h-0 flex-col">
            <div className="max-h-[46%] min-h-0 overflow-y-auto border-b border-borde p-3">
              <div className="mb-2 flex items-center gap-2 px-1 text-sm font-semibold">
                <Truck className="size-4 text-magenta" /> Camiones
                <span className="numeros text-xs font-normal text-suave">{visibles.length}</span>
              </div>
              <div className="space-y-2">
                {visibles.map((j) => (
                  <TarjetaCamion key={j.id} j={j} elegida={seleccion === j.id} alElegir={() => elegir(seleccion === j.id ? null : j.id)} />
                ))}
              </div>
            </div>
            <div className="min-h-0 flex-1">
              <ListaAlertas feed={v.feed} porId={v.porId} alElegir={elegir} grande />
            </div>
          </div>
        ) : (
          <div className="flex h-[min(520px,calc(100vh-2rem))] min-h-0 flex-col">
            <ListaAlertas feed={v.feed} porId={v.porId} alElegir={elegir} />
          </div>
        )}
      </Panel>

      {/* Abajo: repetir el día, o el camión elegido */}
      <AnimatePresence>
        {repetir && rango && (
          <motion.div key="repetir" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }} className="absolute right-16 z-20" style={{ left: margenIzq - 8, bottom: sel ? 340 : 12 }}>
            <BarraRepetir
              desde={rango.desde}
              hasta={rango.hasta}
              t={repetir.t}
              jugando={repetir.jugando}
              velocidad={repetir.velocidad}
              alCambiar={(t) => setRepetir((r) => (r ? { ...r, t, jugando: false } : r))}
              alJugar={() => setRepetir((r) => (r ? { ...r, jugando: !r.jugando, t: r.t >= rango.hasta ? rango.desde : r.t } : r))}
              alVelocidad={(vel) => setRepetir((r) => (r ? { ...r, velocidad: vel } : r))}
              alSalir={() => setRepetir(null)}
            />
          </motion.div>
        )}
        {sel && (
          <motion.div key={`sel-${sel.id}`} initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 24 }} className="absolute bottom-3 z-10 h-[320px]" style={{ left: margenIzq - 8, right: control ? margenDer : 56 }}>
            <Panel solido className="h-full overflow-hidden">
              <PanelCamion j={sel} d={v.detalles.get(sel.id)} repetir={repetir?.t ?? null} seguir={seguir} alSeguir={() => setSeguir((s) => !s)} alCerrar={() => elegir(null)} />
            </Panel>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** Encuadra todo al cargar y la jornada elegida al elegirla (si no se la está siguiendo). */
function Encuadre({
  detalles,
  visibles,
  seleccion,
  deposito,
  margen,
  seguir,
}: {
  detalles: Map<number, DetalleJornada>
  visibles: number[]
  seleccion: number | null
  deposito: { lat: number; lng: number } | null
  margen: { top: number; bottom: number; left: number; right: number }
  seguir: boolean
}) {
  const { mapa } = useMapa()
  const hecho = useRef(false)
  const pad = () => {
    const ancho = mapa?.getContainer().clientWidth ?? 1400
    return ancho > margen.left + margen.right + 300 ? margen : 30
  }
  useEffect(() => {
    if (!mapa || hecho.current || !detalles.size) return
    const pts = [...detalles.values()]
      .filter((d) => visibles.includes(d.id))
      .flatMap((d) => [...(d.geometria ?? []).flat(), ...d.paradas.filter((p) => p.lat != null).map((p) => [p.lng!, p.lat!] as [number, number])])
    if (deposito) pts.push([deposito.lng, deposito.lat])
    if (pts.length) {
      encuadrar(mapa, pts, pad())
      hecho.current = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapa, detalles, deposito])
  useEffect(() => {
    if (!mapa || seleccion == null || seguir) return
    const d = detalles.get(seleccion)
    if (!d) return
    const pts = [...d.paradas.filter((p) => p.lat != null).map((p) => [p.lng!, p.lat!] as [number, number]), ...d.recorrido.slice(-400).map(([lng, lat]) => [lng, lat] as [number, number])]
    if (pts.length) encuadrar(mapa, pts, pad())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapa, seleccion])
  return null
}

function Latencia({ conectado, huboConexion, latencia }: { conectado: boolean; huboConexion: boolean; latencia: { p50: number; p95: number; n: number } | null }) {
  // Se cortó (red, servidor, sesión): lo que se ve se actualiza cada 20 s, no al instante.
  if (!conectado && huboConexion)
    return (
      <span className="ml-1 flex min-w-0 items-center gap-1 text-[11px] text-naranja" title="Se cortó la conexión en tiempo real: se reintenta solo. Mientras tanto se actualiza cada 20 s.">
        <span className="size-1.5 shrink-0 rounded-full bg-naranja" /> <span className="truncate">sin conexión · reconectando…</span>
      </span>
    )
  return (
    <span
      className={cn('ml-1 flex min-w-0 items-center gap-1 text-[11px] whitespace-nowrap', conectado ? 'text-verde' : 'text-tenue')}
      title={latencia ? `Del teléfono a esta pantalla: mediana ${(latencia.p50 / 1000).toFixed(1).replace('.', ',')} s, p95 ${(latencia.p95 / 1000).toFixed(1).replace('.', ',')} s (${latencia.n} puntos)` : 'Esperando posiciones'}
      data-latencia-p50={latencia?.p50 ?? ''}
      data-latencia-p95={latencia?.p95 ?? ''}
      data-latencia-n={latencia?.n ?? 0}
    >
      <span className={cn('size-1.5 shrink-0 rounded-full', conectado ? 'latido bg-verde' : 'bg-tenue')} />
      <span className="truncate">{conectado ? (latencia ? `en directo · ${latencia.p50 < 1000 ? `${Math.round(latencia.p50)} ms` : `${(latencia.p50 / 1000).toFixed(1).replace('.', ',')} s`}` : 'en directo') : 'conectando…'}</span>
    </span>
  )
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

function KpiLinea({ etiqueta, valor, tono }: { etiqueta: string; valor: string; tono?: string }) {
  return (
    <span className="flex items-baseline gap-1.5">
      <span className="text-[10px] tracking-wide text-tenue uppercase">{etiqueta}</span>
      <span className={cn('numeros font-display text-sm font-semibold', tono)}>{valor}</span>
    </span>
  )
}

/** La pantalla de control: el día y la hora, y si los datos llegan al instante. */
function RelojControl({ fecha, conectado }: { fecha: string; conectado: boolean }) {
  const ahora = useAhora(1000)
  return (
    <div className="vidrio flex h-9 items-center gap-2.5 rounded-xl px-4 shadow-flota" title={conectado ? 'En directo' : 'Sin conexión en tiempo real: se reintenta solo'}>
      <span className={cn('size-2 rounded-full', conectado ? 'latido bg-verde' : 'bg-naranja')} />
      <span className="text-xs font-medium text-suave first-letter:uppercase">{fechaCorta(fecha)}</span>
      <span className="numeros font-display text-lg font-semibold">{horaCorta(ahora)}</span>
    </div>
  )
}
