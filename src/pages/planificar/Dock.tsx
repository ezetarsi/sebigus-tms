/**
 * Los camiones sobre el mapa: todo se arma por vehículo sin salir del mapa. Cada camión es una
 * pastilla con su color, número de atajo, paradas y a qué hora se libera; tocarla lo elige para
 * conectar puntos (otra vez, lo suelta). El elegido muestra sus acciones (vuelta nueva, optimizar el
 * orden, editar). Soltar un punto arrastrado sobre una pastilla lo manda al final de ese camión.
 */
import { motion } from 'motion/react'
import { Plus, Settings2, Split, WandSparkles } from 'lucide-react'
import { forwardRef, memo, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react'
import type { JornadaPlan } from '@shared/optimizador/tipos'
import type { JornadaDia } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { hhmm } from '@/lib/formato'
import { Panel } from '@/ui/Panel'
import { Pista } from '@/ui/Pista'
import { Tecla } from './piezas'

export type AccionesDock = {
  alElegir: (id: number | null) => void
  alNuevaVuelta: () => void
  alOptimizar: () => void
  alEditar: () => void
}

export function Dock({
  jornadas,
  planes,
  sel,
  vueltaActiva,
  editable,
  optimizando,
  acciones,
  agregar,
  className,
  style,
}: {
  jornadas: JornadaDia[]
  planes: Map<number, JornadaPlan>
  sel: number | null
  /** Número (1..n) de la vuelta donde se suman los puntos del camión elegido. */
  vueltaActiva: number
  editable: boolean
  optimizando: boolean
  acciones: AccionesDock
  /** El botón para sumar camiones (si se puede editar). */
  agregar?: ReactNode
  className?: string
  style?: CSSProperties
}) {
  const elegida = jornadas.find((j) => j.id === sel)
  return (
    <div className={cn('pointer-events-none flex flex-col items-center gap-1.5', className)} style={style}>
      <Panel className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl p-1">
        {jornadas.map((j, i) => (
          <Pastilla
            key={j.id}
            j={j}
            indice={i}
            plan={planes.get(j.id)}
            elegida={sel === j.id}
            alElegir={acciones.alElegir}
            // Dos vehículos con el mismo nombre (pasa en Odoo): se distinguen por la patente.
            detalle={jornadas.some((o) => o.id !== j.id && o.vehiculo.nombre === j.vehiculo.nombre) ? j.vehiculo.patente : null}
          />
        ))}
        {agregar}
        {!jornadas.length && !agregar && <span className="px-3 py-1.5 text-xs text-tenue">Sin camiones para este día</span>}
      </Panel>
      {elegida && (
        // Nunca más ancho que el lugar entre los paneles: si no entra en un renglón, el texto pasa a dos
        // (cortando entre las indicaciones) y los botones quedan a la derecha.
        <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} key={elegida.id} className="pointer-events-auto max-w-full">
          <Panel className="flex max-w-full items-center gap-1 rounded-[18px] py-1 pr-1.5 pl-3 text-xs">
            <span className="mr-1 min-w-0 leading-snug text-suave">
              {editable ? (
                <>
                  <span className="whitespace-nowrap">
                    Conectando en la <b className="text-texto">vuelta {vueltaActiva}</b>
                  </span>{' '}
                  {/* Debajo de 1440 px quedan sólo la vuelta y el lazo (lo demás está en las pistas). */}
                  <span className="max-[1439px]:hidden">
                    · <span className="whitespace-nowrap">clic suma o saca</span> · <span className="whitespace-nowrap">arrastrá para reordenar</span>
                  </span>{' '}
                  ·{' '}
                  <span className="whitespace-nowrap">
                    <Tecla>Shift</Tecla> lazo
                  </span>
                </>
              ) : (
                <>Mirando la ruta de {elegida.vehiculo.nombre}</>
              )}
            </span>
            {editable && (
              <>
                <Accion texto="Empezar otra vuelta" tecla="N" alHacer={acciones.alNuevaVuelta}>
                  <Split className="size-3.5" /> <span className="max-[1439px]:sr-only">Vuelta</span>
                </Accion>
                <Accion texto="Optimizar el orden de este camión" tecla="O" alHacer={acciones.alOptimizar} ocupado={optimizando}>
                  <WandSparkles className="size-3.5 text-celeste" /> <span className="max-[1439px]:sr-only">Orden</span>
                </Accion>
                <Accion texto="Citación, capacidad, costos, chofer" alHacer={acciones.alEditar}>
                  <Settings2 className="size-3.5" />
                </Accion>
              </>
            )}
            <Tecla className="ml-1 shrink-0">Esc</Tecla>
          </Panel>
        </motion.div>
      )}
    </div>
  )
}

const Pastilla = memo(function Pastilla({
  j,
  indice,
  plan,
  elegida,
  alElegir,
  detalle,
}: {
  j: JornadaDia
  indice: number
  plan: JornadaPlan | undefined
  elegida: boolean
  alElegir: (id: number | null) => void
  detalle: string | null
}) {
  const usada = !!plan?.paradas
  const extra = (plan?.extraMin ?? 0) > 0.5
  // La extra que se paga va en rojo; la de la tolerancia (no se paga), en naranja.
  const extraPaga = (plan?.extraPagaMin ?? 0) > 0.5
  const problema = plan?.vueltas.some((v) => v.sobrecarga || v.paradas.some((p) => p.fueraDeVentana))
  return (
    <button
      data-soltar-jornada={j.id}
      onClick={() => alElegir(elegida ? null : j.id)}
      className={cn('flex shrink-0 items-center gap-2 rounded-xl px-2.5 py-1.5 text-left transition', elegida ? 'text-white shadow-md' : 'hover:bg-superficie-2')}
      style={elegida ? { background: j.color } : undefined}
      title={`${j.vehiculo.nombre}${indice < 9 ? ` (tecla ${indice + 1})` : ''}`}
    >
      {indice < 9 && <Tecla className={cn(elegida && 'border-white/40 bg-white/20 text-white')}>{indice + 1}</Tecla>}
      {!elegida && <span className="size-2.5 shrink-0 rounded-full" style={{ background: j.color }} />}
      <span className="max-w-40 truncate text-xs font-semibold">
        {j.vehiculo.nombre}
        {detalle && <span className="ml-1 font-normal opacity-75">{detalle}</span>}
      </span>
      <span className={cn('text-[11px] numeros', elegida ? 'text-white/85' : 'text-tenue')}>
        {usada ? (
          <>
            {plan!.paradas} p ·{' '}
            <b className={cn(extra && (elegida ? 'rounded bg-white/25 px-1' : extraPaga ? 'text-rojo' : 'text-naranja'))}>{hhmm(plan!.fin)}</b>
          </>
        ) : (
          'vacío'
        )}
      </span>
      {problema && <span className={cn('size-1.5 rounded-full', elegida ? 'bg-white' : 'bg-rojo')} title="Tiene algo para revisar" />}
    </button>
  )
})

function Accion({ texto, tecla, alHacer, ocupado, children }: { texto: string; tecla?: string; alHacer: () => void; ocupado?: boolean; children: ReactNode }) {
  return (
    <Pista
      texto={
        <span className="flex items-center gap-1.5">
          {texto} {tecla && <Tecla>{tecla}</Tecla>}
        </span>
      }
    >
      <button onClick={alHacer} disabled={ocupado} className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 font-medium whitespace-nowrap text-suave transition hover:bg-superficie-2 hover:text-texto disabled:opacity-50">
        {children}
      </button>
    </Pista>
  )
}

export const BotonAgregar = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function BotonAgregar(props, ref) {
  return (
    <button ref={ref} {...props} className="flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium text-suave hover:bg-superficie-2 hover:text-texto">
      <Plus className="size-3.5" /> Camión
    </button>
  )
})
