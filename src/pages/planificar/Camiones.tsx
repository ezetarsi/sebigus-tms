/**
 * Pestaña Camiones: una tarjeta por jornada (color, vehículo, transportista, citación, barra de
 * carga por vuelta, barra de las 8 h, costo y productividad) y sumar camiones (de la flota o de las
 * citaciones de Odoo).
 */
import * as Popover from '@radix-ui/react-popover'
import { AlertTriangle, CalendarArrowDown, ChevronRight, History, Loader2, Plus, Satellite, Truck } from 'lucide-react'
import { memo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { JornadaPlan } from '@shared/optimizador/tipos'
import type { JornadaDia, PlanDia } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { duracion, entero, fechaCorta, hhmm, km, pct, pesosCorto } from '@/lib/formato'
import { Boton } from '@/ui/Boton'
import { Vacio } from '@/ui/Estados'
import type { Asig } from './modelo'
import { BarraCarga, BarraTiempo, Tecla } from './piezas'
import type { Mutar } from './sincro'
import { pedir } from './usePlan'

export function Camiones({
  dia,
  vista,
  planes,
  sel,
  editable,
  alElegir,
  mutar,
}: {
  dia: PlanDia
  vista: Asig
  planes: Map<number, JornadaPlan>
  sel: number | null
  editable: boolean
  alElegir: (id: number | null) => void
  /** Las escrituras del plan van por la cola del plan (no pisan lo que se está armando en el mapa). */
  mutar: Mutar
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-3">
        {dia.jornadas.length === 0 && (
          <Vacio icono={<Truck className="size-8" />} titulo="Todavía no hay camiones">
            Sumá los camiones citados para este día (o traé las citaciones de Odoo) y empezá a conectar puntos.
          </Vacio>
        )}
        {dia.jornadas.map((j, i) => (
          <Tarjeta
            key={j.id}
            j={j}
            indice={i}
            plan={planes.get(j.id)}
            vueltas={vista.find((a) => a.jornadaId === j.id)?.vueltas.filter((v) => v.length).length ?? 0}
            elegida={sel === j.id}
            alElegir={alElegir}
          />
        ))}
        {dia.referencia.length > 0 && (
          <div className="pt-2">
            <div className="mb-1.5 flex items-center gap-1.5 px-1 text-[11px] font-semibold tracking-wide text-tenue uppercase">
              <History className="size-3.5" /> En Odoo ese día · referencia
            </div>
            {dia.referencia.map((r) => (
              <div key={r.id} className="mb-1.5 flex items-center gap-2 rounded-xl border border-dashed border-borde px-3 py-2 opacity-60" title="Citación histórica de Odoo: sólo para comparar, no se edita">
                <Truck className="size-3.5 shrink-0 text-tenue" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium">{r.vehiculo}</div>
                  <div className="truncate text-[10px] text-tenue">{[r.transportista, r.patente].filter(Boolean).join(' · ')}</div>
                </div>
                <div className="text-right text-[11px] numeros">
                  <div>
                    {hhmm(r.inicioMin)} → {r.finMin != null ? hhmm(r.finMin) : '?'}
                  </div>
                  {r.costo != null && <div className="text-[10px] text-tenue">{pesosCorto(r.costo)}</div>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {editable && (
        <div className="border-t border-borde p-3">
          <AgregarCamion dia={dia} mutar={mutar} />
        </div>
      )}
    </div>
  )
}

const Tarjeta = memo(function Tarjeta({
  j,
  indice,
  plan,
  vueltas,
  elegida,
  alElegir,
}: {
  j: JornadaDia
  indice: number
  plan: JornadaPlan | undefined
  vueltas: number
  elegida: boolean
  alElegir: (id: number | null) => void
}) {
  const usada = !!plan?.paradas
  const productivo = plan ? plan.productividad * Math.max(plan.pagoMin, j.pagasMin) : 0
  const avisos = plan?.avisos.length ?? 0
  const extra = plan?.extraMin ?? 0
  return (
    <button
      onClick={() => alElegir(elegida ? null : j.id)}
      className={cn(
        'relative w-full overflow-hidden rounded-xl border bg-superficie/70 p-3 pl-4 text-left transition hover:bg-superficie',
        elegida ? 'border-transparent shadow-[0_0_0_2px_var(--c)]' : 'border-borde',
      )}
      style={{ ['--c' as string]: j.color }}
    >
      <span className="absolute top-0 bottom-0 left-0 w-1.5" style={{ background: j.color }} />
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {indice < 9 && <Tecla>{indice + 1}</Tecla>}
            <span className="truncate text-sm font-semibold">{j.vehiculo.nombre}</span>
            {j.estado !== 'borrador' && <span className="rounded-full bg-verde/15 px-1.5 text-[10px] font-medium text-verde">{j.estado === 'confirmada' ? 'confirmada' : j.estado.replace('_', ' ')}</span>}
            {j.rastreador && (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-celeste/15 px-1.5 text-[10px] font-medium text-celeste" title={`Lleva el rastreador ${j.rastreador.nombre}`}>
                <Satellite className="size-2.5" />
                {j.rastreador.nombre}
              </span>
            )}
          </div>
          <div className="truncate text-[11px] text-tenue">
            {[j.transportista?.nombre, j.vehiculo.patente, j.choferNombre].filter(Boolean).join(' · ') || 'Sin transportista'}
          </div>
        </div>
        <div className="text-right">
          <div className="font-display numeros text-sm font-semibold">{usada ? pesosCorto(plan!.costo.total) : '—'}</div>
          <div className="text-[10px] text-tenue">{usada ? `${pct(plan!.productividad)} productivo` : 'sin usar'}</div>
        </div>
      </div>

      <div className="mt-2.5 flex items-center justify-between text-[11px] numeros">
        <span className="text-suave">
          <b className="text-texto">{hhmm(j.inicioMin)}</b>
          {usada && (
            <>
              {' → '}
              <b className={cn(extra > 0.5 ? 'text-rojo' : 'text-texto')}>{hhmm(plan!.fin)}</b>
              <span className="text-tenue"> · {j.finModo === 'ultima_entrega' ? 'se libera en la última' : 'vuelve al depósito'}</span>
            </>
          )}
        </span>
        {usada && <span className={cn('font-medium', extra > 0.5 ? 'text-rojo' : 'text-tenue')}>{extra > 0.5 ? `+${duracion(extra)}` : duracion(plan!.pagoMin)}</span>}
      </div>
      <div className="mt-1.5">
        <BarraTiempo pagoMin={usada ? plan!.pagoMin : 0} pagasMin={j.pagasMin} productivoMin={productivo} color={j.color} />
      </div>

      {usada && (
        <>
          <div className="mt-2.5 space-y-1">
            {plan!.vueltas.map((v) => (
              <div key={v.numero} className="flex items-center gap-2 text-[10px] text-tenue numeros">
                <span className="w-6 shrink-0">V{v.numero}</span>
                <BarraCarga usado={v.bultos} total={j.capacidadBultos} color={j.color} />
                <span className={cn('w-16 shrink-0 text-right', v.sobrecarga && 'font-semibold text-rojo')}>
                  {entero(v.bultos)}/{j.capacidadBultos ?? '∞'}
                </span>
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-3 text-[11px] text-suave numeros">
            <span>
              <b className="text-texto">{plan!.paradas}</b> paradas
            </span>
            <span>
              <b className="text-texto">{entero(plan!.bultos)}</b> bultos
            </span>
            <span>{km(plan!.metros)}</span>
            {vueltas > 1 && <span>{vueltas} vueltas</span>}
            {avisos > 0 && (
              <span className="ml-auto inline-flex items-center gap-1 text-naranja" title={plan!.avisos.join('\n')}>
                <AlertTriangle className="size-3" /> {avisos}
              </span>
            )}
          </div>
        </>
      )}
      {!usada && <div className="mt-2 flex items-center gap-1 text-[11px] text-tenue">Elegilo y tocá puntos en el mapa <ChevronRight className="size-3" /></div>}
    </button>
  )
})

export function AgregarCamion({
  dia,
  mutar,
  disparador,
  lado = 'right',
}: {
  dia: PlanDia
  mutar: Mutar
  /** El botón que lo abre (por defecto, "Agregar camión" a lo ancho). */
  disparador?: ReactNode
  lado?: 'right' | 'bottom'
}) {
  const [abierto, setAbierto] = useState(false)
  const [ocupado, setOcupado] = useState<number | 'odoo' | null>(null)
  const [sinCitaciones, setSinCitaciones] = useState<string | null>(null)
  const libres = dia.vehiculos.filter((v) => !v.enPlan)
  const porTransportista = new Map<string, typeof libres>()
  for (const v of libres) {
    const k = v.transportista ?? 'Sin transportista'
    porTransportista.set(k, [...(porTransportista.get(k) ?? []), v])
  }

  const sumar = async (vehiculoId: number) => {
    setOcupado(vehiculoId)
    try {
      // Primero se guarda lo pendiente del mapa; lo que se toque mientras tanto se conserva.
      await mutar(() => pedir<PlanDia>(`/api/planes/${dia.plan.fecha}/jornadas`, 'POST', { vehiculoId }))
      setAbierto(false)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setOcupado(null)
    }
  }

  const citaciones = async (desdeFecha?: string) => {
    setOcupado('odoo')
    try {
      const r = await mutar(
        () =>
          pedir<{ resultado: { creadas: number; omitidas: { citacion: string; motivo: string }[]; ultimaFecha: string | null; encontradas: number }; dia: PlanDia }>(
            `/api/planes/${dia.plan.fecha}/citaciones`,
            'POST',
            desdeFecha ? { desdeFecha } : {},
          ),
        (x) => x.dia,
      )
      const { creadas, omitidas, encontradas, ultimaFecha } = r.resultado
      if (!encontradas) {
        setSinCitaciones(ultimaFecha)
        return
      }
      setSinCitaciones(null)
      if (creadas) toast.success(`${creadas} ${creadas === 1 ? 'camión' : 'camiones'} ${desdeFecha ? `como el ${fechaCorta(desdeFecha)}` : 'de las citaciones de Odoo'}`)
      if (omitidas.length) toast.message(`${omitidas.length} ${omitidas.length === 1 ? 'citación no se sumó' : 'citaciones no se sumaron'}`, { description: omitidas.map((o) => `${o.citacion}: ${o.motivo}`).join('\n') })
      if (creadas) setAbierto(false)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setOcupado(null)
    }
  }

  return (
    <Popover.Root open={abierto} onOpenChange={setAbierto}>
      <Popover.Trigger asChild>
        {disparador ?? (
          <Boton variante="secundario" className="w-full justify-center" icono={<Plus className="size-4" />}>
            Agregar camión
          </Boton>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side={lado} align={lado === 'right' ? 'end' : 'center'} sideOffset={lado === 'right' ? 14 : 8} className="z-50 max-h-[70vh] w-80 overflow-y-auto rounded-xl border border-borde bg-superficie p-2 shadow-flota">
          <button
            onClick={() => void citaciones()}
            disabled={ocupado != null}
            className="flex w-full items-center gap-2.5 rounded-lg bg-celeste/10 px-3 py-2.5 text-left text-sm font-medium text-celeste transition hover:bg-celeste/15 disabled:opacity-60"
          >
            {ocupado === 'odoo' ? <Loader2 className="size-4 animate-spin" /> : <CalendarArrowDown className="size-4" />}
            <span className="flex-1">
              Traer citaciones de Odoo
              <span className="block text-[11px] font-normal text-suave">Las del {fechaCorta(dia.plan.fecha)}, con su hora y su costo</span>
            </span>
          </button>
          {sinCitaciones !== undefined && sinCitaciones !== null && (
            <div className="mt-2 rounded-lg border border-borde bg-superficie-2/60 p-2.5 text-xs text-suave">
              No hay citaciones en Odoo para el {fechaCorta(dia.plan.fecha)}.
              <button onClick={() => void citaciones(sinCitaciones)} className="mt-1.5 block font-medium text-magenta hover:underline">
                Usar los mismos camiones que el {fechaCorta(sinCitaciones)} →
              </button>
            </div>
          )}
          <div className="mt-2 px-1 pb-1 text-[11px] font-semibold tracking-wide text-tenue uppercase">O elegí de la flota</div>
          {libres.length === 0 && <div className="px-2 py-3 text-xs text-tenue">Ya están todos los vehículos de reparto en el plan.</div>}
          {[...porTransportista.entries()].map(([t, vs]) => (
            <div key={t} className="mb-1">
              <div className="px-2 pt-1.5 pb-0.5 text-[11px] font-medium text-suave">{t}</div>
              {vs.map((v) => (
                <button
                  key={v.id}
                  disabled={ocupado != null}
                  onClick={() => void sumar(v.id)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-superficie-2 disabled:opacity-60"
                >
                  {ocupado === v.id ? <Loader2 className="size-3.5 animate-spin text-magenta" /> : <Truck className="size-3.5 text-tenue" />}
                  <span className="flex-1 truncate">{v.nombre}</span>
                  <span className="text-[11px] text-tenue">{[v.patente, v.capacidadBultos ? `${v.capacidadBultos} b.` : null].filter(Boolean).join(' · ')}</span>
                </button>
              ))}
            </div>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
