/**
 * Pestaña Pendientes: lo que falta asignar, agrupado por destino, con búsqueda y filtros (expreso,
 * bultos, fecha de carga) y los destinos sin ubicar aparte, con "ubicar en el mapa".
 */
import { ChevronDown, Clock, Crosshair, MapPin, MapPinOff, Package, Plus, RotateCcw, Search, Truck, X } from 'lucide-react'
import { memo, useState } from 'react'
import type { DestinoPlan } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { entero, hhmm, numero } from '@/lib/formato'
import { Campo } from '@/ui/Campo'
import { Vacio } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { diasEsperando, type Filtros } from './modelo'
import { Segmentado } from './piezas'

export type PropsPendientes = {
  fecha: string
  todos: DestinoPlan[]
  visibles: DestinoPlan[]
  filtros: Filtros
  setFiltros: (f: (p: Filtros) => Filtros) => void
  hover: number | null
  setHover: (id: number | null) => void
  /** Camión elegido para conectar (color) o null. */
  conectando: { color: string; nombre: string } | null
  editable: boolean
  alElegir: (destinoId: number) => void
  alEnfocar: (destinoId: number) => void
  ubicando: number | null
  alUbicar: (destinoId: number | null) => void
}

export function Pendientes(p: PropsPendientes) {
  const { filtros: f, setFiltros } = p
  const conPunto = p.visibles.filter((d) => d.lat != null)
  const reintentos = p.todos.filter((d) => d.noEntregados > 0).length
  const sinPunto = p.todos.filter((d) => d.lat == null)
  const [verUbicar, setVerUbicar] = useState(false)
  const bultos = conPunto.reduce((s, d) => s + d.bultos, 0)
  const remitos = conPunto.reduce((s, d) => s + d.remitos, 0)
  const verSinPunto = f.tipo === 'todos' && !f.texto && sinPunto.length > 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b border-borde px-3 pt-3 pb-2.5">
        <div className="relative">
          <Campo
            icono={<Search className="size-4" />}
            placeholder="Buscar destino, cliente, remito, expreso…"
            value={f.texto}
            onChange={(e) => setFiltros((x) => ({ ...x, texto: e.target.value }))}
            className="h-9 pr-8"
            aria-label="Buscar pendientes"
          />
          {f.texto && (
            <button className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-tenue hover:text-texto" onClick={() => setFiltros((x) => ({ ...x, texto: '' }))} aria-label="Borrar búsqueda">
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Segmentado
            tamano="xs"
            valor={f.recientes ? 'r' : 't'}
            alCambiar={(v) => setFiltros((x) => ({ ...x, recientes: v === 'r' }))}
            opciones={[
              { valor: 'r', texto: 'Últimos 3 días', titulo: 'Cargados en los últimos 3 días hábiles hasta la fecha del plan' },
              { valor: 't', texto: 'Todo' },
            ]}
          />
          <Segmentado
            tamano="xs"
            valor={f.tipo}
            alCambiar={(v) => setFiltros((x) => ({ ...x, tipo: v }))}
            opciones={[
              { valor: 'todos', texto: 'Todos' },
              { valor: 'expresos', texto: 'Expresos' },
              { valor: 'clientes', texto: 'Clientes' },
            ]}
          />
          {reintentos > 0 && (
            <button
              onClick={() => setFiltros((x) => ({ ...x, noEntregados: !x.noEntregados }))}
              aria-pressed={f.noEntregados}
              title="Remitos que salieron otro día y no se entregaron: vuelven a ofrecerse para reasignarlos"
              className={cn(
                'inline-flex items-center gap-1 rounded-lg border px-2 py-[3px] text-[11px] font-medium transition',
                f.noEntregados ? 'border-rojo bg-rojo text-white' : 'border-rojo/40 text-rojo hover:bg-rojo/10',
              )}
            >
              <RotateCcw className="size-3" /> No entregados · {reintentos}
            </button>
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          <Segmentado
            tamano="xs"
            valor={f.bultosMin}
            alCambiar={(v) => setFiltros((x) => ({ ...x, bultosMin: v }))}
            opciones={[
              { valor: 0, texto: 'Bultos' },
              { valor: 10, texto: '10+' },
              { valor: 30, texto: '30+' },
              { valor: 100, texto: '100+' },
            ]}
          />
          <Segmentado
            tamano="xs"
            valor={f.orden}
            alCambiar={(v) => setFiltros((x) => ({ ...x, orden: v }))}
            opciones={[
              { valor: 'bultos', texto: <Package className="size-3" />, titulo: 'Más bultos primero' },
              { valor: 'antiguedad', texto: <Clock className="size-3" />, titulo: 'Los que esperan hace más primero' },
              { valor: 'nombre', texto: 'A–Z', titulo: 'Por nombre' },
            ]}
          />
        </div>
        <div className="flex items-center justify-between text-[11px] text-tenue numeros">
          <span>
            <b className="font-semibold text-suave">{entero(conPunto.length)}</b> destinos · {entero(remitos)} remitos · {numero(bultos)} bultos
          </span>
          {f.recientes && <span title="Pendientes en total">de {entero(p.todos.length)}</span>}
        </div>
      </div>

      {p.conectando && (
        <div className="flex items-center gap-2 border-b border-borde px-3 py-1.5 text-[11px] text-suave" style={{ background: `${p.conectando.color}14` }}>
          <span className="size-2 rounded-full" style={{ background: p.conectando.color }} />
          Tocá un destino para sumarlo a <b className="truncate text-texto">{p.conectando.nombre}</b>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {verSinPunto && (
          <div className="border-b border-borde bg-naranja/[0.06]">
            <button onClick={() => setVerUbicar((v) => !v)} className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[11px] font-semibold text-naranja">
              <MapPinOff className="size-3.5" />
              {sinPunto.length} destino{sinPunto.length === 1 ? '' : 's'} sin ubicar
              <span className="font-normal text-suave">· {entero(sinPunto.reduce((s, d) => s + d.bultos, 0))} bultos</span>
              <ChevronDown className={cn('ml-auto size-3.5 transition', verUbicar && 'rotate-180')} />
            </button>
            {(verUbicar || p.ubicando != null) &&
              sinPunto.map((d) => (
                <div key={d.id} className="flex items-center gap-2 px-3 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium">{d.nombre}</div>
                    <div className="truncate text-[11px] text-tenue">{d.direccion}</div>
                  </div>
                  {p.editable && (
                    <button
                      onClick={() => p.alUbicar(p.ubicando === d.id ? null : d.id)}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition',
                        p.ubicando === d.id ? 'border-naranja bg-naranja text-white' : 'border-naranja/40 text-naranja hover:bg-naranja/10',
                      )}
                    >
                      <Crosshair className="size-3" />
                      {p.ubicando === d.id ? 'Tocá el mapa' : 'Ubicar en el mapa'}
                    </button>
                  )}
                </div>
              ))}
          </div>
        )}
        {conPunto.length === 0 ? (
          <Vacio icono={<Package className="size-7" />} titulo={p.todos.length ? 'Nada con estos filtros' : 'No hay nada pendiente'}>
            {p.todos.length ? 'Probá con "Todo" o sacá la búsqueda.' : 'Todo lo que había para entregar ya está en algún camión.'}
          </Vacio>
        ) : (
          conPunto.map((d) => (
            <Fila
              key={d.id}
              d={d}
              fecha={p.fecha}
              resaltada={p.hover === d.id}
              conectando={p.conectando?.color ?? null}
              editable={p.editable}
              alEntrar={p.setHover}
              alElegir={p.alElegir}
              alEnfocar={p.alEnfocar}
            />
          ))
        )}
      </div>
    </div>
  )
}

const Fila = memo(function Fila({
  d,
  fecha,
  resaltada,
  conectando,
  editable,
  alEntrar,
  alElegir,
  alEnfocar,
}: {
  d: DestinoPlan
  fecha: string
  resaltada: boolean
  conectando: string | null
  editable: boolean
  alEntrar: (id: number | null) => void
  alElegir: (id: number) => void
  alEnfocar: (id: number) => void
}) {
  const espera = diasEsperando(d, fecha)
  const Icono = d.esExpreso ? Truck : MapPin
  return (
    <div
      onMouseEnter={() => alEntrar(d.id)}
      onMouseLeave={() => alEntrar(null)}
      onClick={() => (conectando && editable ? alElegir(d.id) : alEnfocar(d.id))}
      className={cn(
        'group flex cursor-pointer items-start gap-2.5 border-b border-borde/50 px-3 py-2 transition-colors',
        resaltada ? 'bg-superficie-2' : 'hover:bg-superficie-2/60',
      )}
    >
      <span
        className={cn(
          'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ring-2',
          d.noEntregados > 0 ? 'text-rojo ring-rojo/70' : d.esExpreso ? 'text-celeste ring-celeste/60' : 'text-magenta ring-magenta/60',
          'bg-white/90',
        )}
      >
        <Icono className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] leading-tight font-medium" title={d.nombre}>
          {d.nombre}
        </div>
        <div className="truncate text-[11px] text-tenue" title={d.direccion}>
          {d.direccion}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1">
          {d.noEntregados > 0 && (
            <Insignia tono="rojo" className="px-1.5 py-0 text-[10px]">
              <RotateCcw className="size-2.5" /> no se entregó {d.noEntregados === 1 ? '' : `(${d.noEntregados})`}
            </Insignia>
          )}
          {espera != null && espera >= 2 && (
            <Insignia tono={espera >= 5 ? 'naranja' : 'neutro'} className="px-1.5 py-0 text-[10px]">
              <Clock className="size-2.5" /> {espera} días
            </Insignia>
          )}
          {d.ventanas.length > 0 && (
            <Insignia tono="celeste" className="px-1.5 py-0 text-[10px]">
              {d.ventanas.map((v) => `${hhmm(v.desde)}–${hhmm(v.hasta)}`).join(' · ')}
            </Insignia>
          )}
          {d.geoRevisar && (
            <Insignia tono="naranja" className="px-1.5 py-0 text-[10px]">
              ubicación dudosa
            </Insignia>
          )}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className="font-display numeros text-sm leading-none font-semibold">{numero(d.bultos)}</span>
        <span className="text-[10px] text-tenue">
          {d.remitos} rem.
        </span>
      </div>
      {conectando && editable && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            alElegir(d.id)
          }}
          className="flex size-6 shrink-0 items-center justify-center self-center rounded-full text-white opacity-0 shadow transition group-hover:opacity-100"
          style={{ background: conectando }}
          aria-label="Sumar al camión"
        >
          <Plus className="size-3.5" />
        </button>
      )}
    </div>
  )
})
