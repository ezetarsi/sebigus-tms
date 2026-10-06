/**
 * Línea de tiempo (tipo Gantt) de todas las jornadas: la banda paga desde la citación, la carga, el
 * manejo, la atención, la espera, la extra en rojo y el regreso que ya no se paga como línea
 * fantasma. Pasando el mouse se ve el detalle de cada tramo.
 */
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { JornadaPlan } from '@shared/optimizador/tipos'
import { minutoBA } from '@shared/tiempo'
import type { DestinoPlan, JornadaDia, JornadaReferencia } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { duracion, fechaBA, hhmm, numero } from '@/lib/formato'
import { Panel } from '@/ui/Panel'
import { ANCHO_TEXTO_EXTRA, ejeTiempo, tramos, type Tramo } from './modelo'

const ETIQUETA = 200

/** Rayados de la línea de tiempo (carga en el depósito, espera por la ventana y extra). */
const RAYADO_CARGA = 'bg-[repeating-linear-gradient(135deg,rgb(115_118_136/0.55)_0_2px,rgb(115_118_136/0.18)_2px_6px)]'
const RAYADO_ESPERA = 'bg-[repeating-linear-gradient(135deg,rgb(234_179_8/0.7)_0_2px,rgb(234_179_8/0.2)_2px_6px)]'
const RAYADO_EXTRA = 'bg-[repeating-linear-gradient(135deg,rgb(239_68_68/0.5)_0_3px,rgb(239_68_68/0.15)_3px_7px)]'
/** La extra dentro de la tolerancia (no se paga): naranja, como en la barra. */
const RAYADO_TOLERANCIA = 'bg-[repeating-linear-gradient(135deg,rgb(240_138_1/0.5)_0_3px,rgb(240_138_1/0.15)_3px_7px)]'

type Detalle = { x: number; y: number; titulo: string; lineas: string[]; color: string }

export function LineaTiempo({
  fecha,
  jornadas,
  referencia = [],
  planes,
  destinos,
  sel,
  alElegir,
  alEnfocar,
  alMedir,
  className,
  style,
}: {
  fecha: string
  jornadas: JornadaDia[]
  /** Citaciones de Odoo de ese día (atenuadas, sólo para comparar). */
  referencia?: JornadaReferencia[]
  planes: Map<number, JornadaPlan>
  destinos: Map<number, DestinoPlan>
  sel: number | null
  alElegir: (id: number) => void
  alEnfocar: (destinoId: number) => void
  alMedir: (alto: number) => void
  className?: string
  style?: CSSProperties
}) {
  const [abierta, setAbierta] = useState(true)
  const [detalle, setDetalle] = useState<Detalle | null>(null)
  const [anchoPista, setAnchoPista] = useState(0)
  const caja = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!caja.current) return
    const ro = new ResizeObserver(([e]) => {
      alMedir(e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height)
      // La pista: lo que queda a la derecha de los nombres (menos el margen de los costados).
      setAnchoPista(Math.max(0, e.contentRect.width - ETIQUETA - 24))
    })
    ro.observe(caja.current)
    return () => ro.disconnect()
  }, [alMedir])

  const filas = useMemo(
    () =>
      jornadas.map((j) => {
        const plan = planes.get(j.id)
        return { j, plan, tramos: plan?.paradas ? tramos(plan) : [] }
      }),
    [jornadas, planes],
  )

  // Eje: de 6 a 19 como mínimo, más lo que haga falta (y el lugar para el texto de la extra).
  const [desde, hasta] = useMemo(
    () =>
      ejeTiempo(
        filas.map(({ j, plan, tramos: ts }) => ({
          inicioMin: j.inicioMin,
          pagasMin: j.pagasMin,
          hasta: ts.length ? Math.max(...ts.map((t) => t.hasta)) : null,
          finExtra: plan?.paradas && plan.fin > j.inicioMin + j.pagasMin + 0.5 ? plan.fin + (plan.regresoNoPagoMin || 0) : null,
        })),
        referencia,
        anchoPista,
      ),
    [filas, referencia, anchoPista],
  )
  const total = hasta - desde
  const x = (m: number) => `${((m - desde) / total) * 100}%`
  const w = (a: number, b: number) => `${(Math.max(0, b - a) / total) * 100}%`
  const horas = Array.from({ length: total / 60 + 1 }, (_, i) => desde + i * 60)
  const ahora = fecha === fechaBA() ? minutoBA() : null

  const mostrar = (e: React.MouseEvent, j: JornadaDia, plan: JornadaPlan, t: Tramo | 'extra' | 'banda') => {
    const r = caja.current!.getBoundingClientRect()
    let titulo = ''
    let lineas: string[] = []
    if (t === 'banda') {
      titulo = `${j.vehiculo.nombre}: ${duracion(j.pagasMin)} pagas`
      lineas = [`Citación ${hhmm(j.inicioMin)} · las horas pagas terminan ${hhmm(j.inicioMin + j.pagasMin)}`, `Termina ${hhmm(plan.fin)} (${duracion(plan.pagoMin)})`]
    } else if (t === 'extra') {
      titulo = `Extra: ${duracion(plan.extraMin)}`
      lineas = [plan.extraPagaMin ? `Se pagan ${duracion(plan.extraPagaMin)} (${new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(plan.costo.extra)})` : 'Dentro de la tolerancia: no se paga']
    } else {
      const d = t.destinoId != null ? destinos.get(t.destinoId) : undefined
      const pp = plan.vueltas.flatMap((v) => v.paradas).find((p) => Number(p.id) === t.destinoId)
      const rango = `${hhmm(t.desde)}–${hhmm(t.hasta)} · ${duracion(t.hasta - t.desde)}`
      switch (t.tipo) {
        case 'carga':
          titulo = `Carga en el depósito · vuelta ${t.vuelta}`
          lineas = [rango, `${numero(plan.vueltas[t.vuelta - 1]?.bultos ?? 0)} bultos`]
          break
        case 'manejo':
          titulo = `Manejo hacia la parada ${t.numero}`
          lineas = [d?.nombre ?? '', rango, pp ? `${numero(pp.metros / 1000)} km` : '']
          break
        case 'espera':
          titulo = `Espera en la parada ${t.numero}`
          lineas = [d?.nombre ?? '', rango, d?.ventanas.length ? `Recibe ${d.ventanas.map((v) => `${hhmm(v.desde)}–${hhmm(v.hasta)}`).join(' / ')}` : '']
          break
        case 'atencion':
          titulo = `${t.numero}. ${d?.nombre ?? 'Parada'}`
          lineas = [`Llega ${pp ? hhmm(pp.llegada) : '—'} · atiende ${rango}`, d ? `${numero(d.bultos)} bultos · ${d.remitos} remito(s)` : '', d?.direccion ?? '']
          if (pp?.fueraDeVentana) lineas.push('⚠ Llega fuera del horario de recepción')
          break
        case 'regreso':
          titulo = `Vuelta al depósito · vuelta ${t.vuelta}`
          lineas = [rango]
          break
        case 'fantasma':
          titulo = 'Regreso que ya no se paga'
          lineas = [`${duracion(t.hasta - t.desde)} de vuelta al depósito`, 'El operario se libera en la última entrega.']
          break
      }
    }
    setDetalle({ x: e.clientX - r.left, y: e.clientY - r.top, titulo, lineas: lineas.filter(Boolean), color: j.color })
  }

  return (
    <Panel className={cn('relative overflow-visible', className)} style={style}>
      <div ref={caja} className="relative">
        <div className="flex items-center gap-3 px-3 pt-2 pb-1.5">
          <button onClick={() => setAbierta((v) => !v)} className="flex items-center gap-1 font-display text-xs font-semibold text-suave hover:text-texto" aria-expanded={abierta}>
            {abierta ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />} Línea de tiempo
          </button>
          {abierta && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-tenue">
              <Ref clase="bg-superficie-2 ring-1 ring-borde">horas pagas</Ref>
              <Ref clase={RAYADO_CARGA}>carga</Ref>
              <Ref clase="bg-celeste/45">manejo</Ref>
              <Ref clase="bg-celeste">entrega</Ref>
              <Ref clase={RAYADO_ESPERA}>espera</Ref>
              <Ref clase={RAYADO_EXTRA}>extra</Ref>
              <Ref clase="border border-dashed border-tenue">no se paga</Ref>
            </div>
          )}
        </div>
        {abierta && (
          <div className="relative max-h-[30vh] overflow-y-auto px-3 pb-2" onMouseLeave={() => setDetalle(null)}>
            {/* Eje */}
            <div className="relative h-4" style={{ marginLeft: ETIQUETA }}>
              {horas.map((h) => (
                <span key={h} className="absolute -translate-x-1/2 text-[10px] text-tenue numeros" style={{ left: x(h) }}>
                  {hhmm(h).slice(0, 2)}
                </span>
              ))}
            </div>
            <div className="relative">
              {/* Grilla de horas y "ahora" */}
              <div className="pointer-events-none absolute inset-y-0 right-0" style={{ left: ETIQUETA }}>
                {horas.map((h) => (
                  <span key={h} className="absolute inset-y-0 w-px bg-borde" style={{ left: x(h) }} />
                ))}
                {ahora != null && ahora > desde && ahora < hasta && <span className="absolute inset-y-0 z-10 w-0.5 bg-magenta" style={{ left: x(ahora) }} />}
              </div>
              {filas.length === 0 && !referencia.length && <div className="py-3 text-center text-xs text-tenue">Sumá camiones para ver su día.</div>}
              {filas.map(({ j, plan, tramos: ts }) => {
                const fin = plan?.paradas ? plan.fin : null
                const finPago = j.inicioMin + j.pagasMin
                // La extra que no se paga (dentro de la tolerancia) va en naranja, no en rojo.
                const tolerada = !!plan && plan.extraPagaMin <= 0.5
                return (
                  <div key={j.id} className={cn('relative flex h-7 items-center rounded-md', sel === j.id && 'bg-superficie-2/70')}>
                    <button onClick={() => alElegir(j.id)} className="flex shrink-0 items-center gap-1.5 overflow-hidden pr-2 text-left" style={{ width: ETIQUETA }}>
                      <span className="size-2.5 shrink-0 rounded-full" style={{ background: j.color }} />
                      <span className={cn('truncate text-[11px]', sel === j.id ? 'font-semibold text-texto' : 'text-suave')}>
                        {j.vehiculo.nombre}
                        {jornadas.some((o) => o.id !== j.id && o.vehiculo.nombre === j.vehiculo.nombre) && j.vehiculo.patente ? ` ${j.vehiculo.patente}` : ''}
                      </span>
                      <span className="ml-auto shrink-0 text-[10px] text-tenue numeros">{fin != null ? `${hhmm(j.inicioMin)}–${hhmm(fin)}` : hhmm(j.inicioMin)}</span>
                    </button>
                    <div className="relative h-5 flex-1">
                      {/* Banda paga */}
                      <div
                        className="absolute inset-y-0 rounded-[5px] bg-superficie-2 ring-1 ring-borde ring-inset"
                        style={{ left: x(j.inicioMin), width: w(j.inicioMin, finPago) }}
                        onMouseMove={(e) => plan && mostrar(e, j, plan, 'banda')}
                      />
                      {plan &&
                        ts.map((t, i) => (
                          <div
                            key={i}
                            className={cn(
                              'absolute',
                              t.tipo === 'fantasma' ? 'inset-y-[3px] rounded-r-[4px] border border-l-0 border-dashed' : 'inset-y-[2px]',
                              t.tipo === 'carga' && RAYADO_CARGA,
                              t.tipo === 'espera' && RAYADO_ESPERA,
                              t.tipo === 'atencion' && 'rounded-[3px]',
                              t.destinoId != null && 'cursor-pointer',
                            )}
                            style={{
                              left: x(t.desde),
                              width: w(t.desde, t.hasta),
                              background: t.tipo === 'atencion' ? j.color : t.tipo === 'manejo' ? `${j.color}73` : t.tipo === 'regreso' ? `${j.color}40` : undefined,
                              borderColor: t.tipo === 'fantasma' ? `${j.color}aa` : undefined,
                              boxShadow: t.tipo === 'atencion' ? 'inset 0 0 0 0.5px rgb(0 0 0 / 0.25)' : undefined,
                            }}
                            onMouseMove={(e) => mostrar(e, j, plan, t)}
                            onClick={() => {
                              alElegir(j.id)
                              if (t.destinoId != null) alEnfocar(t.destinoId)
                            }}
                          >
                            {t.tipo === 'fantasma' && ((t.hasta - t.desde) / total) * anchoPista > 52 && <span className="absolute inset-0 flex items-center justify-center text-[9px] whitespace-nowrap text-tenue">no se paga</span>}
                          </div>
                        ))}
                      {plan && fin != null && fin > finPago + 0.5 && (
                        <div
                          className={cn(tolerada ? RAYADO_TOLERANCIA : RAYADO_EXTRA, 'absolute inset-y-0 rounded-r-[5px] ring-1 ring-inset', tolerada ? 'ring-naranja/70' : 'ring-rojo/70')}
                          style={{ left: x(finPago), width: w(finPago, fin) }}
                          onMouseMove={(e) => mostrar(e, j, plan, 'extra')}
                        />
                      )}
                      {plan && fin != null && fin > finPago + 0.5 && (
                        <span
                          className={cn('pointer-events-none absolute top-1/2 -translate-y-1/2 pl-1 text-[10px] font-semibold whitespace-nowrap numeros', tolerada ? 'text-naranja' : 'text-rojo')}
                          style={{ left: `min(${x(fin + (plan.regresoNoPagoMin || 0))}, calc(100% - ${ANCHO_TEXTO_EXTRA}px))` }}
                        >
                          +{duracion(plan.extraMin)}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
              {referencia.map((r) => (
                <div key={`odoo-${r.id}`} className="relative flex h-6 items-center opacity-55" title="Citación de Odoo de ese día: sólo referencia">
                  <div className="flex shrink-0 items-center gap-1.5 overflow-hidden pr-2" style={{ width: ETIQUETA }}>
                    <span className="rounded bg-superficie-2 px-1 text-[9px] font-semibold tracking-wide text-tenue uppercase">Odoo</span>
                    <span className="truncate text-[11px] text-tenue">{r.vehiculo}</span>
                    <span className="ml-auto shrink-0 text-[10px] text-tenue numeros">
                      {hhmm(r.inicioMin)}–{r.finMin != null ? hhmm(r.finMin) : '?'}
                    </span>
                  </div>
                  <div className="relative h-3 flex-1">
                    <div className="absolute inset-y-0 rounded-[4px] border border-dashed border-tenue/60 bg-tenue/15" style={{ left: x(r.inicioMin), width: w(r.inicioMin, r.finMin ?? r.inicioMin + 480) }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        {detalle && (
          <div
            className="pointer-events-none absolute z-30 w-64 -translate-x-1/2 -translate-y-full rounded-lg border border-borde bg-superficie px-3 py-2 text-xs shadow-flota"
            style={{ left: Math.max(140, Math.min(detalle.x, (caja.current?.clientWidth ?? 0) - 140)), top: detalle.y - 10 }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <span className="size-2 shrink-0 rounded-full" style={{ background: detalle.color }} />
              <span className="truncate">{detalle.titulo}</span>
            </div>
            {detalle.lineas.map((l, i) => (
              <div key={i} className={cn('mt-0.5 text-suave numeros', l.startsWith('⚠') && 'text-rojo')}>
                {l}
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  )
}

function Ref({ clase, children }: { clase: string; children: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={cn('inline-block h-2 w-3.5 rounded-[2px]', clase)} />
      {children}
    </span>
  )
}
