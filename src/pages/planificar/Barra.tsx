/**
 * Arriba: los números del día (camiones, paradas, bultos, km, horas pagas, extra, productividad,
 * costo y costo por bulto) y las acciones (deshacer/rehacer, sugerir, confirmar).
 */
import * as Menu from '@radix-ui/react-dropdown-menu'
import { motion } from 'motion/react'
import { CheckCheck, ChevronDown, FileText, Layers, Redo2, Sparkles, Truck, Undo2, Users, Wand2 } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import type { ModoSugerir, ResumenPlan } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { duracion, entero, km, pct, pesos, pesosCorto } from '@/lib/formato'
import { Boton } from '@/ui/Boton'
import { Panel } from '@/ui/Panel'
import { Pista } from '@/ui/Pista'
import { Tecla } from './piezas'

function Numero({ etiqueta, valor, detalle, tono, className }: { etiqueta: string; valor: ReactNode; detalle?: ReactNode; tono?: 'rojo' | 'verde'; className?: string }) {
  return (
    <div className={cn('min-w-0 px-2.5 first:pl-0', className)}>
      <div className="text-[10px] font-medium tracking-wide whitespace-nowrap text-tenue uppercase">{etiqueta}</div>
      <div className={cn('font-display numeros text-[17px] leading-tight font-semibold whitespace-nowrap', tono === 'rojo' && 'text-rojo', tono === 'verde' && 'text-verde')}>{valor}</div>
      {detalle != null && <div className="truncate text-[10px] whitespace-nowrap text-tenue">{detalle}</div>}
    </div>
  )
}

export function Barra({
  resumen,
  jornadas,
  editable,
  puedeEditar,
  estado,
  puedeDeshacer,
  puedeRehacer,
  alDeshacer,
  alRehacer,
  sugiriendo,
  alSugerir,
  selNombre,
  pendientesVisibles,
  alConfirmar,
  alCodigos,
  alBorrador,
  hayPropuesta,
  className,
  style,
}: {
  resumen: ResumenPlan | null
  jornadas: number
  editable: boolean
  puedeEditar: boolean
  estado: string
  puedeDeshacer: boolean
  puedeRehacer: boolean
  alDeshacer: () => void
  alRehacer: () => void
  sugiriendo: boolean
  alSugerir: (modo: ModoSugerir, soloElegido: boolean) => void
  selNombre: string | null
  pendientesVisibles: number
  alConfirmar: () => void
  alCodigos: () => void
  alBorrador: () => void
  hayPropuesta: boolean
  className?: string
  style?: CSSProperties
}) {
  const r = resumen
  const porBulto = r && r.bultos > 0 ? r.costo / r.bultos : null
  return (
    <Panel className={cn('flex items-center gap-3 px-4 py-2.5', className)} style={style}>
      <div className="flex min-w-0 flex-1 items-center divide-x divide-borde overflow-hidden">
        <Numero etiqueta="Camiones" valor={r ? `${r.camiones}/${jornadas}` : '—'} detalle={r && r.sinAsignar ? `quedan ${entero(r.sinAsignar)} destinos` : 'todo asignado'} />
        <Numero etiqueta="Paradas" valor={r ? entero(r.paradas) : '—'} detalle={r ? `${entero(r.bultos)} bultos` : undefined} />
        <Numero etiqueta="Recorrido" valor={r ? km(r.metros) : '—'} className="hidden xl:block" />
        <Numero etiqueta="Horas pagas" valor={r ? duracion(r.pagoMin) : '—'} detalle={r ? `${pct(r.productividad)} productivo` : undefined} />
        <Numero etiqueta="Extra" valor={r && r.extraMin > 0.5 ? `+${duracion(r.extraMin)}` : '0'} tono={r && r.extraMin > 0.5 ? 'rojo' : 'verde'} detalle={r && r.extraPagaMin ? `se pagan ${duracion(r.extraPagaMin)}` : 'todo en las 8 h'} />
        <Numero etiqueta="Costo del día" valor={r ? <ValorAnimado texto={pesosCorto(r.costo)} /> : '—'} detalle={r ? pesos(r.costo) : undefined} />
        <Numero etiqueta="Por bulto" valor={porBulto != null ? pesos(porBulto) : '—'} className="hidden lg:block" />
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {editable && puedeEditar && (
          <>
            <Pista
              texto={
                <span className="flex items-center gap-1.5">
                  Deshacer <Tecla>Ctrl</Tecla>
                  <Tecla>Z</Tecla>
                </span>
              }
            >
              <Boton tamano="icono" variante="fantasma" onClick={alDeshacer} disabled={!puedeDeshacer || hayPropuesta} aria-label="Deshacer">
                <Undo2 className="size-4" />
              </Boton>
            </Pista>
            <Pista
              texto={
                <span className="flex items-center gap-1.5">
                  Rehacer <Tecla>Ctrl</Tecla>
                  <Tecla>Y</Tecla>
                </span>
              }
            >
              <Boton tamano="icono" variante="fantasma" onClick={alRehacer} disabled={!puedeRehacer || hayPropuesta} aria-label="Rehacer">
                <Redo2 className="size-4" />
              </Boton>
            </Pista>
            <Menu.Root>
              <Menu.Trigger asChild>
                <Boton variante="secundario" cargando={sugiriendo} disabled={!jornadas || hayPropuesta} icono={sugiriendo ? undefined : <Sparkles className="size-4 text-celeste" />}>
                  {sugiriendo ? 'Pensando…' : 'Sugerir'}
                  {!sugiriendo && <ChevronDown className="size-3.5 opacity-60" />}
                </Boton>
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content align="end" sideOffset={8} className="z-50 w-80 rounded-xl border border-borde bg-superficie p-1.5 shadow-flota">
                  <div className="px-2.5 pt-1.5 pb-2 text-[11px] text-tenue">
                    Con los <b className="text-suave">{entero(pendientesVisibles)}</b> destinos que ves en Pendientes. Te muestro la propuesta antes de aplicarla.
                  </div>
                  <OpcionSugerir icono={<Layers className="size-4" />} titulo="Completar lo que falta" texto="Lo que ya armaste queda igual; suma los pendientes donde mejor entren." alElegir={() => alSugerir('completar', false)} />
                  <OpcionSugerir icono={<Wand2 className="size-4" />} titulo="Reoptimizar respetando lo fijado" texto="Rearma todo, menos las paradas con candado." alElegir={() => alSugerir('reoptimizar', false)} />
                  <OpcionSugerir icono={<Truck className="size-4" />} titulo="Usar menos camiones" texto="Trata de dejar algún camión sin usar (si no es una citación ya pagada)." alElegir={() => alSugerir('menos', false)} />
                  {selNombre && (
                    <>
                      <Menu.Separator className="my-1 h-px bg-borde" />
                      <OpcionSugerir icono={<Users className="size-4" />} titulo={`Completar sólo ${selNombre}`} texto="Los demás camiones quedan como están." alElegir={() => alSugerir('completar', true)} />
                    </>
                  )}
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          </>
        )}
        {editable ? (
          puedeEditar && (
            <Boton variante="primario" icono={<CheckCheck className="size-4" />} onClick={alConfirmar} disabled={!jornadas || hayPropuesta}>
              Confirmar
            </Boton>
          )
        ) : (
          <>
            <Boton variante="secundario" icono={<FileText className="size-4" />} onClick={alCodigos}>
              Códigos y hojas
            </Boton>
            {puedeEditar && estado === 'confirmado' && (
              <Boton variante="fantasma" onClick={alBorrador}>
                Volver a borrador
              </Boton>
            )}
          </>
        )}
      </div>
    </Panel>
  )
}

function OpcionSugerir({ icono, titulo, texto, alElegir }: { icono: ReactNode; titulo: string; texto: string; alElegir: () => void }) {
  return (
    <Menu.Item onSelect={alElegir} className="flex cursor-pointer gap-2.5 rounded-lg px-2.5 py-2 outline-none data-[highlighted]:bg-superficie-2">
      <span className="mt-0.5 text-celeste">{icono}</span>
      <span>
        <span className="block text-sm font-medium">{titulo}</span>
        <span className="block text-xs text-suave">{texto}</span>
      </span>
    </Menu.Item>
  )
}

/** Un número que "late" cuando cambia (para notar el efecto de cada clic). */
function ValorAnimado({ texto }: { texto: string }) {
  return (
    <motion.span key={texto} initial={{ opacity: 0.4, y: -3 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="inline-block">
      {texto}
    </motion.span>
  )
}
