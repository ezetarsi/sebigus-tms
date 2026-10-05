/**
 * Menú contextual de una parada (clic derecho en el mapa o en la lista): fijar/desfijar, mover a
 * otro camión, empezar una vuelta nueva desde acá, quitar. Si el destino está pendiente: sumarlo a
 * un camión.
 */
import * as Menu from '@radix-ui/react-dropdown-menu'
import { ArrowRightLeft, Crosshair, ListOrdered, Lock, LockOpen, Plus, Split, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import type { DestinoPlan, JornadaDia } from '@shared/planes/tipos'
import { numero } from '@/lib/formato'
import type { Ubicacion } from './modelo'

export type EstadoMenu = { destinoId: number; x: number; y: number }

export type AccionesMenu = {
  alFijar: (destinoId: number, campo: 'fija' | 'ordenFijo') => void
  alMover: (destinoId: number, jornadaId: number) => void
  alVueltaDesde: (destinoId: number) => void
  alQuitar: (destinoId: number) => void
  alEnfocar: (destinoId: number) => void
}

const ITEM = 'flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none data-[highlighted]:bg-superficie-2 data-[disabled]:opacity-40'

export function MenuParada({
  menu,
  destino,
  ubicacion,
  jornadas,
  acciones,
  alCerrar,
}: {
  menu: EstadoMenu
  destino: DestinoPlan | undefined
  ubicacion: Ubicacion | undefined
  jornadas: JornadaDia[]
  acciones: AccionesMenu
  alCerrar: () => void
}) {
  if (!destino) return null
  const propia = ubicacion ? jornadas.find((j) => j.id === ubicacion.jornadaId) : undefined
  const otras = jornadas.filter((j) => j.id !== ubicacion?.jornadaId)
  const item = (icono: ReactNode, texto: ReactNode, fn: () => void, deshabilitado = false) => (
    <Menu.Item className={ITEM} disabled={deshabilitado} onSelect={fn}>
      <span className="text-tenue">{icono}</span>
      {texto}
    </Menu.Item>
  )
  return (
    <Menu.Root open onOpenChange={(v) => !v && alCerrar()} modal={false}>
      <Menu.Trigger asChild>
        <span className="pointer-events-none fixed size-px" style={{ left: menu.x, top: menu.y }} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="start" sideOffset={4} className="z-50 min-w-60 rounded-xl border border-borde bg-superficie p-1.5 shadow-flota" onCloseAutoFocus={(e) => e.preventDefault()}>
          <div className="px-2.5 pt-1 pb-1.5">
            <div className="max-w-64 truncate text-sm font-semibold">{destino.nombre}</div>
            <div className="text-[11px] text-tenue">
              {propia ? (
                <span className="inline-flex items-center gap-1">
                  <span className="size-2 rounded-full" style={{ background: propia.color }} />
                  {propia.vehiculo.nombre} · parada {ubicacion!.numero}
                </span>
              ) : (
                `Pendiente · ${numero(destino.bultos)} bultos · ${destino.remitos} remito(s)`
              )}
            </div>
          </div>
          <Menu.Separator className="my-1 h-px bg-borde" />
          {ubicacion ? (
            <>
              {item(ubicacion.item.fija ? <LockOpen className="size-4" /> : <Lock className="size-4" />, ubicacion.item.fija ? 'Desfijar' : 'Fijar a este camión', () => acciones.alFijar(destino.id, 'fija'))}
              {item(<ListOrdered className="size-4" />, ubicacion.item.ordenFijo ? 'Liberar el orden' : 'Fijar también el orden', () => acciones.alFijar(destino.id, 'ordenFijo'))}
              {otras.length > 0 && (
                <Menu.Sub>
                  <Menu.SubTrigger className={ITEM}>
                    <span className="text-tenue">
                      <ArrowRightLeft className="size-4" />
                    </span>
                    Mover a otro camión
                    <span className="ml-auto text-tenue">›</span>
                  </Menu.SubTrigger>
                  <Menu.Portal>
                    <Menu.SubContent sideOffset={6} className="z-50 min-w-52 rounded-xl border border-borde bg-superficie p-1.5 shadow-flota">
                      {otras.map((j) => (
                        <Menu.Item key={j.id} className={ITEM} onSelect={() => acciones.alMover(destino.id, j.id)}>
                          <span className="size-2.5 rounded-full" style={{ background: j.color }} />
                          {j.vehiculo.nombre}
                        </Menu.Item>
                      ))}
                    </Menu.SubContent>
                  </Menu.Portal>
                </Menu.Sub>
              )}
              {item(<Split className="size-4" />, 'Empezar una vuelta nueva desde acá', () => acciones.alVueltaDesde(destino.id), ubicacion.orden === 0)}
              {item(<Crosshair className="size-4" />, 'Ver en el mapa', () => acciones.alEnfocar(destino.id))}
              <Menu.Separator className="my-1 h-px bg-borde" />
              <Menu.Item className={`${ITEM} text-rojo`} onSelect={() => acciones.alQuitar(destino.id)}>
                <Trash2 className="size-4" /> Quitar del camión
              </Menu.Item>
            </>
          ) : (
            <>
              {jornadas.length === 0 && <div className="px-2.5 py-1.5 text-xs text-tenue">Sumá un camión primero.</div>}
              {jornadas.map((j) => (
                <Menu.Item key={j.id} className={ITEM} onSelect={() => acciones.alMover(destino.id, j.id)}>
                  <Plus className="size-4 text-tenue" />
                  <span className="size-2.5 rounded-full" style={{ background: j.color }} />
                  Sumar a {j.vehiculo.nombre}
                </Menu.Item>
              ))}
              {item(<Crosshair className="size-4" />, 'Ver en el mapa', () => acciones.alEnfocar(destino.id))}
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
