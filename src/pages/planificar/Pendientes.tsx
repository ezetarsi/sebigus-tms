/**
 * Pestaña Pendientes: lo que falta asignar, agrupado por destino, con búsqueda y filtros (tipo de entrega,
 * bultos, fecha de carga) y los destinos sin ubicar aparte, con "ubicar en el mapa". Lo que no entra al mapa
 * (retiros y fuera de la zona de reparto) se ve en su propia lista, con el motivo: no desaparece sin explicación.
 */
import { AlertTriangle, ArrowLeft, ChevronDown, Clock, Crosshair, ExternalLink, Hand, MapPin, MapPinOff, Package, Plus, RotateCcw, Search, Truck, X } from 'lucide-react'
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { EXPLICACION_FUERA, NOMBRE_TIPO_ENTREGA, type FueraDelMapa, type TipoEntrega } from '@shared/alcance'
import type { DestinoFueraDelMapa, DestinoPlan } from '@shared/planes/tipos'
import { nombreRequisito } from '@shared/requisitos'
import { cn } from '@/lib/cn'
import { entero, hhmm, numero } from '@/lib/formato'
import { Campo } from '@/ui/Campo'
import { Vacio } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { diasEsperando, filtrarFuera, tipoFiltro, vistaVigente, type Filtros } from './modelo'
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
  /** Lo pendiente que no entra al mapa (retiros y fuera de zona). */
  fuera: DestinoFueraDelMapa[]
  /** Abrir el destino en la pantalla Destinos (para corregir el punto). */
  alCorregir: (destinoId: number) => void
}

export function Pendientes(p: PropsPendientes) {
  const { filtros: f, setFiltros } = p
  const conPunto = p.visibles.filter((d) => d.lat != null)
  const reintentos = p.todos.filter((d) => d.noEntregados > 0).length
  const sinPunto = p.todos.filter((d) => d.lat == null)
  const [verUbicar, setVerUbicar] = useState(false)
  const bultos = conPunto.reduce((s, d) => s + d.bultos, 0)
  const remitos = conPunto.reduce((s, d) => s + d.remitos, 0)
  const verSinPunto = tipoFiltro(f) === 'todos' && !f.texto && sinPunto.length > 0
  const fueraVisibles = useMemo(() => filtrarFuera(p.fuera, f, p.fecha), [p.fuera, f, p.fecha])
  const cuantos = (m: FueraDelMapa) => fueraVisibles.filter((x) => x.motivo === m).length
  const vista = vistaVigente(f, p.fuera, p.fecha)
  // Si la lista que se miraba quedó vacía (por la fecha de carga), se vuelve a la del mapa también en los filtros.
  useEffect(() => {
    if (f.vista !== vista) setFiltros((x) => ({ ...x, vista }))
  }, [f.vista, vista, setFiltros])
  const verVista = (v: Filtros['vista']) => setFiltros((x) => ({ ...x, vista: x.vista === v ? 'mapa' : v }))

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
            valor={tipoFiltro(f)}
            alCambiar={(v) => setFiltros((x) => ({ ...x, tipo: v, vista: 'mapa' }))}
            opciones={[
              { valor: 'todos', texto: 'Todos' },
              { valor: 'reparto_propio', texto: 'Propio', titulo: 'Remitos del transportista "Reparto Propio"' },
              { valor: 'expreso', texto: 'Expresos', titulo: 'Remitos que llevamos al depósito de un expreso o transporte' },
              { valor: 'sin_transportista', texto: 'Sin transp.', titulo: 'Remitos sin transportista en Odoo' },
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
        {(cuantos('retiro') > 0 || cuantos('fuera_de_zona') > 0 || vista !== 'mapa') && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-tenue">Fuera del mapa:</span>
            {(cuantos('retiro') > 0 || vista === 'retiro') && (
              <ChipFuera activo={vista === 'retiro'} tono="neutro" alTocar={() => verVista('retiro')} titulo={EXPLICACION_FUERA.retiro.texto}>
                <Hand className="size-3" /> Retiros · {cuantos('retiro')}
              </ChipFuera>
            )}
            {(cuantos('fuera_de_zona') > 0 || vista === 'fuera_de_zona') && (
              <ChipFuera activo={vista === 'fuera_de_zona'} tono="naranja" alTocar={() => verVista('fuera_de_zona')} titulo={EXPLICACION_FUERA.fuera_de_zona.texto}>
                <AlertTriangle className="size-3" /> Fuera de zona · {cuantos('fuera_de_zona')}
              </ChipFuera>
            )}
          </div>
        )}
        {vista === 'mapa' && (
          <div className="flex items-center justify-between text-[11px] text-tenue numeros">
            <span>
              <b className="font-semibold text-suave">{entero(conPunto.length)}</b> destinos · {entero(remitos)} remitos · {numero(bultos)} bultos
            </span>
            {f.recientes && <span title="Pendientes en total">de {entero(p.todos.length)}</span>}
          </div>
        )}
      </div>

      {vista !== 'mapa' ? (
        <ListaFuera motivo={vista} lista={fueraVisibles.filter((x) => x.motivo === vista)} alVolver={() => verVista(vista)} alCorregir={p.alCorregir} />
      ) : (
        <>

      {p.conectando && (
        <div className="flex items-center gap-2 border-b border-borde px-3 py-1.5 text-[11px] text-suave" style={{ background: `${p.conectando.color}14` }}>
          <span className="size-2 rounded-full" style={{ background: p.conectando.color }} />
          Tocá un destino para sumarlo a <b className="truncate text-texto">{p.conectando.nombre}</b>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {cuantos('fuera_de_zona') > 0 && (
          <button
            onClick={() => verVista('fuera_de_zona')}
            className="flex w-full items-center gap-1.5 border-b border-borde bg-naranja/[0.06] px-3 py-2 text-left text-[11px] font-semibold text-naranja hover:bg-naranja/10"
            title={EXPLICACION_FUERA.fuera_de_zona.texto}
          >
            <AlertTriangle className="size-3.5 shrink-0" />
            {cuantos('fuera_de_zona')} destino{cuantos('fuera_de_zona') === 1 ? '' : 's'} fuera de la zona de reparto
            <span className="font-normal text-suave">· revisalos</span>
            <ChevronDown className="ml-auto size-3.5 -rotate-90" />
          </button>
        )}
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
        </>
      )}
    </div>
  )
}

function ChipFuera({ activo, tono, alTocar, titulo, children }: { activo: boolean; tono: 'neutro' | 'naranja'; alTocar: () => void; titulo: string; children: ReactNode }) {
  return (
    <button
      onClick={alTocar}
      aria-pressed={activo}
      title={titulo}
      className={cn(
        'inline-flex items-center gap-1 rounded-lg border px-2 py-[3px] text-[11px] font-medium transition',
        tono === 'naranja'
          ? activo
            ? 'border-naranja bg-naranja text-white'
            : 'border-naranja/40 text-naranja hover:bg-naranja/10'
          : activo
            ? 'border-texto/60 bg-superficie-2 text-texto'
            : 'border-borde text-suave hover:bg-superficie-2/70',
      )}
    >
      {children}
    </button>
  )
}

/** Retiros o fuera de zona: lo que no va al mapa, con el motivo y qué hacer. */
function ListaFuera({ motivo, lista, alVolver, alCorregir }: { motivo: FueraDelMapa; lista: DestinoFueraDelMapa[]; alVolver: () => void; alCorregir: (id: number) => void }) {
  const e = EXPLICACION_FUERA[motivo]
  const bultos = lista.reduce((s, x) => s + x.bultos, 0)
  const remitos = lista.reduce((s, x) => s + x.remitos, 0)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={cn('border-b border-borde px-3 py-2.5', motivo === 'fuera_de_zona' ? 'bg-naranja/[0.07]' : 'bg-superficie-2/50')}>
        <div className="flex items-center gap-2">
          <button onClick={alVolver} className="rounded-md p-0.5 text-tenue transition hover:bg-superficie-2 hover:text-texto" aria-label="Volver a los del mapa" title="Volver a los del mapa">
            <ArrowLeft className="size-4" />
          </button>
          <span className={cn('text-[13px] font-semibold', motivo === 'fuera_de_zona' && 'text-naranja')}>{e.titulo}</span>
          <span className="ml-auto text-[11px] text-tenue numeros">
            {entero(lista.length)} destinos · {entero(remitos)} rem. · {numero(bultos)} bultos
          </span>
        </div>
        <p className="mt-1 text-[11px] leading-snug text-suave">{e.texto}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {lista.length === 0 ? (
          <Vacio icono={<Package className="size-7" />} titulo="Nada acá con estos filtros">
            Probá con "Todo" o sacá la búsqueda.
          </Vacio>
        ) : (
          lista.map((x) => {
            const transportistas = [...new Set(x.pedidos.map((q) => q.transportista).filter((t): t is string => !!t))]
            return (
              <div key={`${x.motivo}:${x.destino.id}`} className="flex items-start gap-2.5 border-b border-borde/50 px-3 py-2">
                <span
                  className={cn(
                    'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-white/90 ring-2',
                    motivo === 'fuera_de_zona' ? 'text-naranja ring-naranja/60' : 'text-tenue ring-borde',
                  )}
                >
                  {motivo === 'fuera_de_zona' ? <AlertTriangle className="size-3.5" /> : <Hand className="size-3.5" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] leading-tight font-medium" title={x.destino.nombre}>
                    {x.destino.nombre}
                  </div>
                  <div className="truncate text-[11px] text-tenue" title={x.destino.direccion}>
                    {x.destino.direccion}
                    {x.destino.localidad ? ` · ${x.destino.localidad}` : ''}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {transportistas.map((t) => (
                      <Insignia key={t} tono="neutro" className="px-1.5 py-0 text-[10px]">
                        {t}
                      </Insignia>
                    ))}
                    {motivo === 'fuera_de_zona' && x.destino.geoFuente === 'manual' && (
                      <Insignia tono="magenta" className="px-1.5 py-0 text-[10px]">
                        marcado a mano
                      </Insignia>
                    )}
                  </div>
                  {motivo === 'fuera_de_zona' && (
                    <button onClick={() => alCorregir(x.destino.id)} className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-celeste hover:underline">
                      <ExternalLink className="size-3" /> Corregir el punto en Destinos
                    </button>
                  )}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="font-display numeros text-sm leading-none font-semibold">{numero(x.bultos)}</span>
                  <span className="text-[10px] text-tenue">{x.remitos} rem.</span>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

const TONO_TIPO: Record<Exclude<TipoEntrega, 'retiro'>, 'magenta' | 'celeste' | 'neutro'> = { reparto_propio: 'magenta', expreso: 'celeste', sin_transportista: 'neutro' }
const CORTO_TIPO: Record<Exclude<TipoEntrega, 'retiro'>, string> = { reparto_propio: 'Propio', expreso: 'Expreso', sin_transportista: 'Sin transp.' }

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
          {d.tipos.map((t) =>
            t === 'retiro' ? null : (
              <Insignia key={t} tono={TONO_TIPO[t]} className="px-1.5 py-0 text-[10px]" title={NOMBRE_TIPO_ENTREGA[t]}>
                {CORTO_TIPO[t]}
              </Insignia>
            ),
          )}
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
          {d.requiere.map((r) => (
            <Insignia key={r} tono="amarillo" className="px-1.5 py-0 text-[10px]" title="Requisito del destino: sólo lo puede llevar un camión que lo cumpla">
              {nombreRequisito(r)}
            </Insignia>
          ))}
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
