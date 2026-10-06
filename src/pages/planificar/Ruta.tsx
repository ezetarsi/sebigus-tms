/**
 * Panel derecho: la ruta del camión elegido, por vuelta, ordenable arrastrando (dnd-kit). Cada
 * parada con su ETA, espera, ventana, bultos y remitos. La vuelta activa es donde se suman los
 * puntos que se tocan en el mapa.
 *
 * La lista es una sola (encabezados de vuelta + paradas): arrastrar una parada debajo del
 * encabezado de otra vuelta la cambia de vuelta.
 *
 * Con la ruta ya en la calle, cada parada dice cómo quedó (entregada a qué hora, sus fotos, "sin foto")
 * y tocarla abre el detalle con las fotos de los remitos firmados (DetalleParada).
 */
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { AlertTriangle, Ellipsis, GripVertical, Lock, Plus, Settings2, Trash2, Truck, WandSparkles, X } from 'lucide-react'
import { memo, useCallback, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { EntregaParada } from '@shared/chofer'
import type { JornadaPlan, ParadaPlan, VueltaPlan } from '@shared/optimizador/tipos'
import type { DestinoPlan, ItemAsignacion, JornadaDia, PedidoPlan } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { duracion, entero, hhmm, km, numero, pct, pesos } from '@/lib/formato'
import { anunciosArrastre, INSTRUCCIONES_ARRASTRE } from '@/ui/arrastre'
import { Boton } from '@/ui/Boton'
import { Panel } from '@/ui/Panel'
import { Pista } from '@/ui/Pista'
import { DetalleParada } from '../vivo/DetalleParada'
import { LineaEntrega, useEntregas } from './Entregas'
import { extraDelDia, numeroDeVuelta, vueltaDelPlan } from './modelo'
import { BarraCarga } from './piezas'

export type AccionesRuta = {
  alReordenar: (vueltas: ItemAsignacion[][]) => void
  alElegirVuelta: (vi: number) => void
  alNuevaVuelta: () => void
  alOptimizarOrden: () => void
  alEditar: () => void
  alVaciar: () => void
  alQuitarCamion: () => void
  alCerrar: () => void
  alMenu: (destinoId: number, x: number, y: number) => void
  alFijar: (destinoId: number) => void
  alEnfocar: (destinoId: number) => void
  setHover: (id: number | null) => void
}

export function Ruta({
  jornada,
  vueltas,
  plan,
  destinos,
  remitos,
  vueltaActiva,
  editable,
  hover,
  optimizando,
  acciones,
  rastreador,
  className,
  style,
}: {
  jornada: JornadaDia
  vueltas: ItemAsignacion[][]
  plan: JornadaPlan | undefined
  destinos: Map<number, DestinoPlan>
  remitos: Map<number, PedidoPlan[]>
  vueltaActiva: number
  editable: boolean
  hover: number | null
  optimizando: boolean
  acciones: AccionesRuta
  /** El selector del rastreador GPS que lleva (si hay rastreadores). */
  rastreador?: ReactNode
  className?: string
  style?: CSSProperties
}) {
  const sensores = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const plano = useMemo(() => vueltas.flatMap((v, vi) => [`v:${vi}`, ...v.map((it) => `d:${it.destinoId}`)]), [vueltas])
  const items = useMemo(() => new Map(vueltas.flat().map((it) => [it.destinoId, it])), [vueltas])
  // Lo que dice el lector de pantalla al arrastrar: con los nombres, no "Draggable item d:32…".
  const anuncios = useMemo(() => {
    const nombre = (id: string | number) => `la parada ${destinos.get(Number(String(id).slice(2)))?.nombre ?? ''}`.trim()
    const lugar = (id: string | number) => (String(id).startsWith('v:') ? `el comienzo de la vuelta ${numeroDeVuelta(vueltas, Number(String(id).slice(2)))}` : `el lugar de ${nombre(id)}`)
    return anunciosArrastre(nombre, lugar)
  }, [destinos, vueltas])
  const paradasPlan = useMemo(() => new Map((plan?.vueltas ?? []).flatMap((v) => v.paradas.map((p) => [Number(p.id), p] as const))), [plan])
  // Lo que pasó en cada parada, si la ruta ya salió (las fotos de los remitos, las entregas sin foto).
  const entregas = useEntregas(jornada.id, jornada.estado === 'confirmada' || jornada.estado === 'en_curso' || jornada.estado === 'terminada')
  const [detalle, setDetalle] = useState<{ destinoId: number; numero: number } | null>(null)
  const verEntrega = useCallback((destinoId: number, numero: number) => setDetalle({ destinoId, numero }), [])
  const usada = !!plan?.paradas
  const extra = plan?.extraMin ?? 0
  const pasado = extra > jornada.extraMaxMin + 0.5
  // Roja si se paga; dentro de la tolerancia, naranja y "no se paga".
  const extraRuta = usada && extra > 0.5 ? extraDelDia(extra, plan!.extraPagaMin) : null
  let contador = 0

  const alSoltar = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    let lista = arrayMove(plano, plano.indexOf(String(active.id)), plano.indexOf(String(over.id)))
    // El primer encabezado siempre arriba.
    if (lista[0] !== 'v:0') lista = ['v:0', ...lista.filter((x) => x !== 'v:0')]
    const nuevas: ItemAsignacion[][] = []
    for (const id of lista) {
      if (id.startsWith('v:')) nuevas.push([])
      else nuevas[nuevas.length - 1].push(items.get(Number(id.slice(2)))!)
    }
    acciones.alReordenar(nuevas)
  }

  const avisos = (plan?.avisos ?? []).map((a) =>
    a
      .replace(/parada (\d+)/g, (_, id: string) => destinos.get(Number(id))?.nombre ?? 'una parada')
      .replace(/Se pasa (\d+) min de las horas pagas \(máximo (\d+)\)/, (_, n: string, max: string) =>
        Number(max) > 0 ? `Termina ${duracion(Number(n))} después de las horas pagas (se permiten ${duracion(Number(max))})` : `Termina ${duracion(Number(n))} después de las ${duracion(jornada.pagasMin)} pagas`,
      ),
  )

  return (
    <Panel className={cn('flex flex-col overflow-hidden', className)} style={style}>
      <div className="relative border-b border-borde p-3.5 pb-3">
        <span className="absolute inset-x-0 top-0 h-1" style={{ background: jornada.color }} />
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg text-white" style={{ background: jornada.color }}>
            <Truck className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[15px] leading-tight font-semibold">{jornada.vehiculo.nombre}</h2>
            <div className="truncate text-[11px] text-tenue">{[jornada.transportista?.nombre, jornada.vehiculo.patente, jornada.choferNombre].filter(Boolean).join(' · ')}</div>
          </div>
          {editable && (
            <Pista texto="Editar el camión (citación, capacidad, costos…)">
              <Boton tamano="icono" variante="fantasma" className="size-8" onClick={acciones.alEditar} aria-label="Editar camión">
                <Settings2 className="size-4" />
              </Boton>
            </Pista>
          )}
          <Pista texto="Cerrar (Esc)">
            <Boton tamano="icono" variante="fantasma" className="size-8" onClick={acciones.alCerrar} aria-label="Cerrar">
              <X className="size-4" />
            </Boton>
          </Pista>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-x-3 gap-y-2 text-[11px]">
          <Dato etiqueta="Citación" valor={hhmm(jornada.inicioMin)} />
          <Dato etiqueta={jornada.finModo === 'ultima_entrega' ? 'Se libera' : 'Vuelve'} valor={usada ? hhmm(plan!.fin) : '—'} tono={pasado ? 'rojo' : extra > 0.5 ? 'naranja' : undefined} />
          <Dato etiqueta="Extra" valor={extraRuta?.valor ?? '—'} tono={extraRuta?.tono} detalle={extraRuta?.tono === 'naranja' ? 'no se paga' : extraRuta?.detalle} titulo={extraRuta?.detalle} />
          <Dato etiqueta="Costo" valor={usada ? pesos(plan!.costo.total) : '—'} />
          <Dato etiqueta="Productivo" valor={usada ? pct(plan!.productividad) : '—'} />
          <Dato etiqueta="Recorrido" valor={usada ? km(plan!.metros) : '—'} />
        </div>
        {rastreador && (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-superficie-2/50 py-1 pr-1 pl-2.5">
            <span className="text-[10px] font-medium tracking-wide text-tenue uppercase">Rastreador GPS</span>
            {rastreador}
          </div>
        )}

        {editable && usada && (
          <div className="mt-3 flex gap-1.5">
            <Boton tamano="sm" variante="secundario" className="flex-1 justify-center" icono={<WandSparkles className="size-3.5 text-celeste" />} cargando={optimizando} onClick={acciones.alOptimizarOrden}>
              Optimizar orden
            </Boton>
            <Pista texto="Vaciar este camión (vuelve todo a pendientes)">
              <Boton tamano="sm" variante="fantasma" onClick={acciones.alVaciar} aria-label="Vaciar">
                <Trash2 className="size-3.5" />
              </Boton>
            </Pista>
            <Pista texto="Sacar el camión del plan">
              <Boton tamano="sm" variante="fantasma" className="text-rojo hover:text-rojo" onClick={acciones.alQuitarCamion} aria-label="Sacar camión">
                <X className="size-3.5" />
              </Boton>
            </Pista>
          </div>
        )}
        {editable && !usada && (
          <div className="mt-3 flex items-center justify-between rounded-lg border border-dashed border-borde px-3 py-2 text-xs text-suave">
            Tocá puntos en el mapa (o arrastrá con Shift) para armar la ruta.
            <button onClick={acciones.alQuitarCamion} className="ml-2 shrink-0 text-[11px] text-rojo hover:underline">
              Sacar
            </button>
          </div>
        )}
        {avisos.length > 0 && (
          <div className="mt-3 space-y-1 rounded-lg bg-naranja/10 px-2.5 py-2 text-[11px] text-naranja">
            {avisos.map((a, i) => (
              <div key={i} className="flex gap-1.5">
                <AlertTriangle className="mt-px size-3 shrink-0" /> {a}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
        <DndContext sensors={sensores} collisionDetection={closestCenter} onDragEnd={alSoltar} accessibility={{ announcements: anuncios, screenReaderInstructions: INSTRUCCIONES_ARRASTRE }}>
          <SortableContext items={plano} strategy={verticalListSortingStrategy}>
            {vueltas.map((v, vi) => (
              <div key={`v${vi}`}>
                <Encabezado
                  id={`v:${vi}`}
                  vi={vi}
                  numeroVuelta={numeroDeVuelta(vueltas, vi)}
                  vp={vueltaDelPlan(vueltas, plan, vi)}
                  jornada={jornada}
                  plan={plan}
                  activa={editable && vueltaActiva === vi}
                  editable={editable}
                  vacia={!v.length}
                  esUltima={vi === vueltas.length - 1 || vueltas.slice(vi + 1).every((x) => !x.length)}
                  alElegir={acciones.alElegirVuelta}
                />
                {v.map((it) => {
                  contador++
                  return (
                    <Fila
                      key={it.destinoId}
                      id={`d:${it.destinoId}`}
                      numero={contador}
                      item={it}
                      d={destinos.get(it.destinoId)}
                      pp={paradasPlan.get(it.destinoId)}
                      remitos={remitos.get(it.destinoId) ?? []}
                      color={jornada.color}
                      editable={editable}
                      resaltada={hover === it.destinoId}
                      acciones={acciones}
                      entrega={entregas.get(it.destinoId)}
                      alVerEntrega={verEntrega}
                    />
                  )
                })}
              </div>
            ))}
          </SortableContext>
        </DndContext>
        {editable && (
          <button
            onClick={acciones.alNuevaVuelta}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-borde py-2 text-xs text-suave transition hover:border-tenue hover:text-texto"
          >
            <Plus className="size-3.5" /> Nueva vuelta {vueltas.filter((v) => v.length).length >= jornada.vueltasMax && <span className="text-naranja">(máximo {jornada.vueltasMax})</span>}
          </button>
        )}
      </div>
      <DetalleParada e={detalle ? (entregas.get(detalle.destinoId) ?? null) : null} numero={detalle?.numero ?? null} alCerrar={() => setDetalle(null)} />
    </Panel>
  )
}

function Dato({ etiqueta, valor, tono, detalle, titulo }: { etiqueta: string; valor: string; tono?: 'rojo' | 'naranja' | 'verde'; detalle?: string; titulo?: string }) {
  return (
    <div className="min-w-0" title={titulo}>
      <div className="text-[10px] font-medium tracking-wide text-tenue uppercase">{etiqueta}</div>
      <div className={cn('font-display numeros truncate text-[13px] font-semibold', tono === 'rojo' && 'text-rojo', tono === 'naranja' && 'text-naranja', tono === 'verde' && 'text-verde')}>{valor}</div>
      {detalle && <div className="truncate text-[10px] text-tenue">{detalle}</div>}
    </div>
  )
}

function Encabezado({
  id,
  vi,
  numeroVuelta,
  vp,
  jornada,
  plan,
  activa,
  editable,
  vacia,
  esUltima,
  alElegir,
}: {
  id: string
  vi: number
  numeroVuelta: number
  vp: VueltaPlan | undefined
  jornada: JornadaDia
  plan: JornadaPlan | undefined
  activa: boolean
  editable: boolean
  vacia: boolean
  esUltima: boolean
  alElegir: (vi: number) => void
}) {
  const { setNodeRef, transform, transition } = useSortable({ id, disabled: { draggable: true, droppable: false } })
  const libera = esUltima && jornada.finModo === 'ultima_entrega'
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn(vi > 0 && 'mt-2')}>
      <button
        onClick={() => editable && alElegir(vi)}
        className={cn(
          'w-full rounded-lg border px-2.5 py-1.5 text-left transition',
          activa ? 'border-transparent bg-superficie-2 shadow-[inset_3px_0_0_var(--c)]' : 'border-transparent hover:bg-superficie-2/60',
          !editable && 'cursor-default',
        )}
        style={{ ['--c' as string]: jornada.color }}
      >
        <div className="flex items-center gap-2 text-[11px]">
          <span className="font-display text-xs font-semibold">Vuelta {numeroVuelta}</span>
          {vp && <span className="text-tenue numeros">sale {hhmm(vp.salida)}</span>}
          {activa && <span className="ml-auto rounded-full px-1.5 text-[10px] font-medium text-white" style={{ background: jornada.color }}>conectando acá</span>}
        </div>
        {vp && (
          <div className="mt-1 flex items-center gap-2 text-[10px] text-tenue numeros">
            <BarraCarga usado={vp.bultos} total={jornada.capacidadBultos} color={jornada.color} className="h-1" />
            <span className={cn('shrink-0', vp.sobrecarga && 'font-semibold text-rojo')}>
              {entero(vp.bultos)}/{jornada.capacidadBultos ?? '∞'} b.
            </span>
            <span className="shrink-0">
              {vp.regreso != null ? `vuelve ${hhmm(vp.regreso)}` : libera && plan ? `regreso ${duracion(plan.regresoNoPagoMin)} no se paga` : ''}
            </span>
          </div>
        )}
        {vacia && <div className="mt-0.5 text-[11px] text-tenue">{editable ? 'Vacía: tocá puntos en el mapa para sumarlos acá.' : 'Sin paradas'}</div>}
      </button>
    </div>
  )
}

const Fila = memo(function Fila({
  id,
  numero: n,
  item,
  d,
  pp,
  remitos,
  color,
  editable,
  resaltada,
  acciones,
  entrega,
  alVerEntrega,
}: {
  id: string
  numero: number
  item: ItemAsignacion
  d: DestinoPlan | undefined
  pp: ParadaPlan | undefined
  remitos: PedidoPlan[]
  color: string
  editable: boolean
  resaltada: boolean
  acciones: AccionesRuta
  /** Cómo quedó (la ruta ya salió). */
  entrega?: EntregaParada
  alVerEntrega: (destinoId: number, numero: number) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: !editable })
  if (!d) return null
  const espera = pp?.esperaMin ?? 0
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        'group relative flex items-center gap-2 rounded-lg py-1.5 pr-1.5 pl-1 transition-colors',
        resaltada ? 'bg-superficie-2' : 'hover:bg-superficie-2/60',
        isDragging && 'z-10 bg-superficie shadow-flota',
        pp?.fueraDeVentana && 'bg-rojo/10',
      )}
      onMouseEnter={() => acciones.setHover(d.id)}
      onMouseLeave={() => acciones.setHover(null)}
      onContextMenu={(e) => {
        if (!editable) return
        e.preventDefault()
        acciones.alMenu(d.id, e.clientX, e.clientY)
      }}
    >
      {editable ? (
        <span {...attributes} {...listeners} className="cursor-grab touch-none text-tenue opacity-40 group-hover:opacity-100 active:cursor-grabbing" aria-label="Arrastrar para reordenar">
          <GripVertical className="size-3.5" />
        </span>
      ) : (
        <span className="w-3.5" />
      )}
      <button
        onClick={() => acciones.alEnfocar(d.id)}
        className={cn('flex size-6 shrink-0 items-center justify-center rounded-full font-display text-[11px] font-bold text-white numeros', item.fija && 'ring-2 ring-offset-1 ring-offset-superficie')}
        style={{ background: color, ['--tw-ring-color' as string]: color }}
        title={item.fija ? (item.ordenFijo ? 'Fijada al camión y al orden' : 'Fijada al camión') : 'Ver en el mapa'}
      >
        {n}
      </button>
      <div className="min-w-0 flex-1 cursor-pointer" onClick={() => acciones.alEnfocar(d.id)}>
        <div className="flex items-center gap-1">
          <span className="truncate text-[12.5px] leading-tight font-medium" title={d.nombre}>
            {d.nombre}
          </span>
          {item.fija && <Lock className="size-3 shrink-0 text-tenue" />}
        </div>
        <div className="flex items-center gap-1.5 text-[10.5px] text-tenue numeros">
          <span className="truncate" title={remitos.map((r) => `${r.nombre} · ${r.clienteNombre} · ${numero(r.bultos)} b.`).join('\n')}>
            {numero(d.bultos)} b. · {remitos.length} rem.
          </span>
          {d.ventanas.length > 0 && (
            <span className={cn('shrink-0', pp?.fueraDeVentana ? 'font-semibold text-rojo' : 'text-celeste')}>
              {d.ventanas.map((w) => `${hhmm(w.desde)}–${hhmm(w.hasta)}`).join(' / ')}
            </span>
          )}
          {espera > 0.5 && <span className="shrink-0 text-amarillo">espera {duracion(espera)}</span>}
        </div>
        {entrega && <LineaEntrega e={entrega} alAbrir={() => alVerEntrega(d.id, n)} />}
      </div>
      <div className="shrink-0 text-right numeros">
        <div className={cn('font-display text-[13px] leading-tight font-semibold', pp?.fueraDeVentana && 'text-rojo')}>{pp ? hhmm(pp.inicio) : '—'}</div>
        <div className="text-[10px] text-tenue">{pp ? `sale ${hhmm(pp.salida)}` : ''}</div>
      </div>
      {editable && (
        <button
          className="rounded-md p-1 text-tenue opacity-0 transition group-hover:opacity-100 hover:bg-superficie-2 hover:text-texto"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
            acciones.alMenu(d.id, r.left, r.bottom)
          }}
          aria-label="Más acciones"
        >
          <Ellipsis className="size-3.5" />
        </button>
      )}
    </div>
  )
})
