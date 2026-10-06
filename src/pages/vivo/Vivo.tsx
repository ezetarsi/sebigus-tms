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
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { demora, duracion, fechaCorta, pct, pesosCorto, plural } from '@/lib/formato'
import { encuadrar, Mapa, useMapa } from '@/mapa/Mapa'
import { Panel } from '@/ui/Panel'
import { Cargando, Vacio } from '@/ui/Estados'
import type { DetalleJornada, JornadaVivo } from '@shared/chofer'
import { horaCorta } from './ChipCamion'
import { useAhora, useEnVivo } from './datos'
import { eleccionFecha, fechaVisible, useHoy } from './dia'
import { claveListas, encuadraSolo, puntosDelDia, REENCUADRE_CONTROL_MS } from './encuadre'
import { fotoEn, kpiEn, rangoRepeticion, type FotoRepeticion } from './repetir'
import { filtrar, grupoDe, hayFiltros, sanearFiltros, useCapas, useFiltros } from './filtros'
import { CapasVivo } from './MapaVivo'
import { BarraFiltros, BarraRepetir, BotonCapas, ListaAlertas, PanelCamion, TarjetaCamion, type Apretada } from './Paneles'

export function Vivo() {
  const [control, setControl] = useState(() => new URLSearchParams(window.location.search).get('control') === '1')
  const { puedeEditar } = useSesion()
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

  // Repitiendo el día: cómo estaba cada camión a esa hora. La lista, los números de arriba y los estados
  // del filtro (cuántos hay en cada uno, y a quiénes muestra tocar uno) siguen esa hora, no la de ahora.
  const tRepetir = repetir?.t ?? null
  const fotos = useMemo(() => (tRepetir == null ? null : new Map(v.jornadas.map((j) => [j.id, fotoEn(j, v.detalles.get(j.id), tRepetir)]))), [tRepetir, v.jornadas, v.detalles])
  const grupoVisto = useCallback((j: JornadaVivo) => fotos?.get(j.id)?.grupo ?? grupoDe(j), [fotos])
  // Repitiendo, el estado cambia con la hora: la lista es la misma mientras no cambie quién entra.
  const claveVisibles = filtrar(v.jornadas, filtros, grupoVisto)
    .map((j) => j.id)
    .join(',')
  const visibles = useMemo(() => {
    const ids = new Set(claveVisibles ? claveVisibles.split(',').map(Number) : [])
    return v.jornadas.filter((j) => ids.has(j.id))
  }, [v.jornadas, claveVisibles])
  const idsVisibles = useMemo(() => visibles.map((j) => j.id), [visibles])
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

  // ── Repetir el día: el rango es el de los recorridos de los camiones que pasan los filtros (sin el
  // estado, que repitiendo cambia con la hora), hasta que terminó el último (el "Terminé" llega
  // después de su último punto: al final de la repetición, todos los que terminaron dicen "Terminó").
  const sinEstado = useMemo(() => filtrar(v.jornadas, { ...filtros, estados: [] }), [v.jornadas, filtros])
  const rango = useMemo(() => rangoRepeticion(sinEstado.map((j) => v.detalles.get(j.id))), [sinEstado, v.detalles])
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
    const enElTiempo = fotos ? kpiEn(js.flatMap((j) => fotos.get(j.id) ?? [])) : null
    const total = enElTiempo?.total ?? js.reduce((s, j) => s + j.paradas.total, 0)
    const cerradas = enElTiempo?.cerradas ?? js.reduce((s, j) => s + j.paradas.cerradas, 0)
    return {
      repitiendo: !!enElTiempo,
      enRuta: enElTiempo?.enRuta ?? js.filter((j) => j.estado === 'en_curso').length,
      total,
      cerradas,
      atrasados: js.filter((j) => j.estado !== 'terminada' && (j.atrasoMin ?? 0) > 20).length,
      alertas: js.reduce((s, j) => s + j.alertas.filter((a) => a.nivel !== 'info').length, 0),
      extra: js.reduce((s, j) => s + j.costoExtraProyectado, 0),
      extraMin: js.reduce((s, j) => s + j.extraPagaProyectadaMin, 0),
    }
  }, [visibles, fotos])

  // Lo que tapan los paneles (para encuadrar y para ubicar lo de abajo): a la derecha, el panel
  // (w 330/450) más los botones de zoom (right-14); arriba, la barra (en la de control, dos renglones).
  const margenIzq = control ? 16 : 412
  const margenDer = control ? 516 : 360
  const margen = { top: control ? 112 : 70, bottom: seleccion != null ? 350 : 60, left: control ? 32 : 420, right: control ? 530 : 410 }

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
        <Encuadre detalles={v.detalles} visibles={idsVisibles} objetivos={v.objetivos} seleccion={seleccion} deposito={v.estado?.deposito ?? null} margen={margen} seguir={seguir} control={control} />
      </Mapa>

      {/* Arriba: capas, repetir y pantalla de control (en la de control no se mete debajo del panel de la derecha: baja de línea). */}
      {/* data-tapa-mapa: lo que está encima del mapa (los temporizadores de los camiones no van debajo). */}
      <div data-tapa-mapa className={cn('absolute top-3 z-20 flex items-center gap-2', control ? 'left-4 flex-wrap' : 'left-[404px]')} style={control ? { right: margenDer + 8 } : undefined}>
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
            {/* Repitiendo, el atraso y la extra de esa hora no se saben: no se muestran los de ahora. */}
            <KpiLinea etiqueta="Atrasados" valor={kpi.repitiendo ? '—' : String(kpi.atrasados)} tono={kpi.atrasados && !kpi.repitiendo ? 'text-naranja' : undefined} />
            <KpiLinea etiqueta="Extra" valor={kpi.repitiendo ? '—' : kpi.extra ? pesosCorto(kpi.extra) : '$ 0'} tono={kpi.repitiendo ? undefined : kpi.extra ? 'text-rojo' : 'text-verde'} />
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
        <Panel data-tapa-mapa className="absolute top-3 bottom-3 left-3 z-10 flex w-[388px] flex-col overflow-hidden">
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
              {kpi.repitiendo ? (
                <>
                  <Mini etiqueta="Atrasados" valor="—" detalle="repitiendo" />
                  <Mini etiqueta="Extra" valor="—" detalle="repitiendo" />
                </>
              ) : (
                <>
                  <Mini etiqueta="Atrasados" valor={String(kpi.atrasados)} tono={kpi.atrasados ? 'naranja' : undefined} detalle={plural(kpi.alertas, 'alerta')} />
                  <Mini etiqueta="Extra" valor={kpi.extra ? pesosCorto(kpi.extra) : '$ 0'} detalle={kpi.extraMin ? duracion(kpi.extraMin) : 'nada'} tono={kpi.extra ? 'rojo' : 'verde'} />
                </>
              )}
            </div>
            <div className="mt-3">
              <BarraFiltros jornadas={v.jornadas} filtros={filtros} cambiar={cambiarFiltros} limpiar={limpiarFiltros} visibles={visibles.length} grupo={grupoVisto} repitiendo={tRepetir} />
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
              visibles.map((j) => <TarjetaCamion key={j.id} j={j} foto={fotos?.get(j.id) ?? null} elegida={seleccion === j.id} alElegir={() => elegir(seleccion === j.id ? null : j.id)} />)
            )}
          </div>
        </Panel>
      )}

      {/* Derecha: alertas (y en la pantalla de control, los camiones en grande) */}
      <Panel data-tapa-mapa className={cn('absolute top-3 right-14 z-10 flex flex-col overflow-hidden', control ? 'bottom-3 w-[450px]' : 'max-h-[calc(100%-1.5rem)] w-[330px]', !control && sel && 'max-h-[calc(100%-25rem)]')}>
        {control ? (
          <ColumnaControl visibles={visibles} fotos={fotos} seleccion={seleccion} elegir={elegir}>
            <ListaAlertas feed={v.feed} porId={v.porId} alElegir={elegir} grande soloAlertasAlAbrir />
          </ColumnaControl>
        ) : (
          <div className="flex h-[min(520px,calc(100vh-2rem))] min-h-0 flex-col">
            <ListaAlertas feed={v.feed} porId={v.porId} alElegir={elegir} />
          </div>
        )}
      </Panel>

      {/* Abajo: repetir el día, o el camión elegido */}
      <AnimatePresence>
        {repetir && rango && (
          <motion.div key="repetir" data-tapa-mapa initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }} className="absolute right-16 z-20" style={{ left: margenIzq - 8, bottom: sel ? 340 : 12 }}>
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
          <motion.div key={`sel-${sel.id}`} data-tapa-mapa initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 24 }} className="absolute bottom-3 z-10 h-[320px]" style={{ left: margenIzq - 8, right: control ? margenDer : 56 }}>
            <Panel solido className="h-full overflow-hidden">
              <PanelCamion j={sel} d={v.detalles.get(sel.id)} repetir={repetir?.t ?? null} seguir={seguir} alSeguir={() => setSeguir((s) => !s)} alCerrar={() => elegir(null)} rastreadorEditable={puedeEditar && fecha === hoy} />
            </Panel>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/**
 * La columna de la pantalla de control: los camiones del día ENTEROS (es un monitor que nadie toca:
 * nadie va a scrollear) y las alertas con lo que queda. Las tarjetas no crecen con las alertas (la más
 * grave va en el renglón del chofer) y, si igual no entran, se aprietan: primero sin la línea de la
 * próxima parada, después en dos renglones. Sólo con muchísimos camiones queda el scroll.
 */
function ColumnaControl({
  visibles,
  fotos,
  seleccion,
  elegir,
  children,
}: {
  visibles: JornadaVivo[]
  fotos: Map<number, FotoRepeticion> | null
  seleccion: number | null
  elegir: (id: number | null) => void
  children: React.ReactNode
}) {
  const columna = useRef<HTMLDivElement>(null)
  const lista = useRef<HTMLDivElement>(null)
  const [apretada, setApretada] = useState<Apretada>(0)
  const [alto, setAlto] = useState(0)
  useEffect(() => {
    const el = columna.current
    if (!el) return
    const ro = new ResizeObserver(() => setAlto(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Otra cantidad de camiones u otro alto (pantalla completa, la ventana): se prueba de nuevo desde la
  // más cómoda, y se aprieta hasta que entren. Todo antes de pintar: no se ve saltar.
  useLayoutEffect(() => setApretada(0), [visibles.length, alto])
  useLayoutEffect(() => {
    const el = lista.current
    if (el && apretada < 2 && el.scrollHeight > el.clientHeight + 1) setApretada((apretada + 1) as Apretada)
  })
  return (
    <div ref={columna} className="flex h-full min-h-0 flex-col">
      <div ref={lista} data-apretada={apretada} className="max-h-[70%] min-h-0 shrink-0 overflow-y-auto border-b border-borde p-3">
        <div className="mb-2 flex items-center gap-2 px-1 text-sm font-semibold">
          <Truck className="size-4 text-magenta" /> Camiones
          <span className="numeros text-xs font-normal text-suave">{visibles.length}</span>
        </div>
        <div className={apretada === 2 ? 'space-y-1' : 'space-y-1.5'}>
          {visibles.map((j) => (
            <TarjetaCamion key={j.id} j={j} compacta apretada={apretada} foto={fotos?.get(j.id) ?? null} elegida={seleccion === j.id} alElegir={() => elegir(seleccion === j.id ? null : j.id)} />
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  )
}

/**
 * El encuadre del mapa: todos los camiones (recorridos, paradas, dónde están y el depósito) a medida
 * que llegan sus detalles, al entrar y al salir de la pantalla de control y, en ésta, cada minuto (es
 * para un monitor que nadie toca). Si alguien mueve el mapa a mano no se le encuadra encima; un camión
 * elegido se encuadra al elegirlo (si no se lo está siguiendo).
 */
function Encuadre({
  detalles,
  visibles,
  objetivos,
  seleccion,
  deposito,
  margen,
  seguir,
  control,
}: {
  detalles: Map<number, DetalleJornada>
  visibles: number[]
  objetivos: Map<number, { lat: number; lng: number }>
  seleccion: number | null
  deposito: { lat: number; lng: number } | null
  margen: { top: number; bottom: number; left: number; right: number }
  seguir: boolean
  control: boolean
}) {
  const { mapa } = useMapa()
  /** La última vez que alguien movió el mapa a mano (null = nunca, o desde el último cambio de modo). */
  const tocado = useRef<number | null>(null)
  const ultimo = useRef({ detalles, visibles, objetivos, deposito, margen, seleccion, seguir, control })
  ultimo.current = { detalles, visibles, objetivos, deposito, margen, seleccion, seguir, control }

  const pad = useCallback(() => {
    const m = ultimo.current.margen
    const ancho = mapa?.getContainer().clientWidth ?? 1400
    return ancho > m.left + m.right + 300 ? m : 30
  }, [mapa])
  const todo = useCallback(() => {
    if (!mapa) return
    const u = ultimo.current
    const pts = puntosDelDia(u.detalles, u.visibles, u.objetivos, u.deposito)
    if (pts.length) encuadrar(mapa, pts, pad())
  }, [mapa, pad])
  const elegido = useCallback(() => {
    const u = ultimo.current
    const d = u.seleccion != null ? u.detalles.get(u.seleccion) : undefined
    if (!mapa || !d || u.seguir) return
    const pts = [...d.paradas.filter((p) => p.lat != null).map((p) => [p.lng!, p.lat!] as [number, number]), ...d.recorrido.slice(-400).map(([lng, lat]) => [lng, lat] as [number, number])]
    if (pts.length) encuadrar(mapa, pts, pad())
  }, [mapa, pad])
  const siCorresponde = useCallback(() => {
    const u = ultimo.current
    if (encuadraSolo({ control: u.control, seleccion: u.seleccion, tocado: tocado.current, ahora: Date.now() })) todo()
  }, [todo])

  // Lo que mueve la persona (arrastrar, la ruedita, los botones de zoom) trae el evento original.
  useEffect(() => {
    if (!mapa) return
    const alMover = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) tocado.current = Date.now()
    }
    mapa.on('movestart', alMover)
    return () => {
      mapa.off('movestart', alMover)
    }
  }, [mapa])

  // Llega el detalle de otro camión (al abrir llegan de a uno): se encuadra con todos los que hay.
  const listas = claveListas(detalles, visibles)
  useEffect(() => {
    if (!mapa || !listas) return
    const t = setTimeout(siCorresponde, 200)
    return () => clearTimeout(t)
  }, [mapa, listas, siCorresponde])

  // Entrar o salir de la pantalla de control: cambia el tamaño del mapa (y la pantalla completa tarda
  // un poco); se encuadra de nuevo todo, o el elegido, cuando ya tiene su tamaño nuevo.
  const primera = useRef(true)
  useEffect(() => {
    if (!mapa) return
    if (primera.current) {
      primera.current = false
      return
    }
    tocado.current = null
    const t = setTimeout(() => {
      mapa.resize()
      if (ultimo.current.seleccion != null) elegido()
      else todo()
    }, 350)
    return () => clearTimeout(t)
  }, [mapa, control, todo, elegido])

  // Cambió el tamaño del mapa (pantalla completa, la ventana): de nuevo, si nadie lo movió a mano.
  useEffect(() => {
    if (!mapa) return
    let t: ReturnType<typeof setTimeout> | undefined
    const ro = new ResizeObserver(() => {
      clearTimeout(t)
      t = setTimeout(siCorresponde, 400)
    })
    ro.observe(mapa.getContainer())
    return () => {
      clearTimeout(t)
      ro.disconnect()
    }
  }, [mapa, siCorresponde])

  // La pantalla de control se reencuadra sola cada tanto (un camión que se fue lejos sigue entrando).
  useEffect(() => {
    if (!mapa || !control) return
    const t = setInterval(siCorresponde, REENCUADRE_CONTROL_MS)
    return () => clearInterval(t)
  }, [mapa, control, siCorresponde])

  // Elegir un camión lo encuadra; en la pantalla de control, soltarlo vuelve a mostrar todos.
  const antes = useRef(seleccion)
  useEffect(() => {
    const habia = antes.current
    antes.current = seleccion
    if (!mapa) return
    if (seleccion != null) elegido()
    else if (habia != null && ultimo.current.control) todo()
  }, [mapa, seleccion, elegido, todo])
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
      title={latencia ? `Del teléfono a esta pantalla: mediana ${demora(latencia.p50)}, p95 ${demora(latencia.p95)} (${plural(latencia.n, 'punto')})` : 'Esperando posiciones'}
      data-latencia-p50={latencia?.p50 ?? ''}
      data-latencia-p95={latencia?.p95 ?? ''}
      data-latencia-n={latencia?.n ?? 0}
    >
      <span className={cn('size-1.5 shrink-0 rounded-full', conectado ? 'latido bg-verde' : 'bg-tenue')} />
      <span className="truncate">{conectado ? (latencia ? `en directo · ${demora(latencia.p50)}` : 'en directo') : 'conectando…'}</span>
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
