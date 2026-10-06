/**
 * Arriba: los números del día (camiones, paradas, bultos, km, horas pagas, extra, productividad,
 * costo y costo por bulto) y las acciones (deshacer/rehacer, sugerir, confirmar).
 *
 * Por ancho de pantalla (el panel izquierdo y la barra de navegación se comen ~470 px):
 *  - desde 1680 px: los siete números, cada uno con su detalle;
 *  - de 1440 a 1679: sin Recorrido ni Por bulto aparte (el costo por bulto pasa al detalle del costo);
 *  - debajo de 1440: igual, y los botones quedan en íconos (con su pista).
 * Ningún número se achica por debajo de su texto (no se pisan ni se cortan): si con valores muy largos
 * igual no entraran, se esconde entero el de menos prioridad (useQueNoEntra).
 */
import * as Menu from '@radix-ui/react-dropdown-menu'
import { motion } from 'motion/react'
import { CheckCheck, ChevronDown, FilePen, FileText, Layers, Redo2, Sparkles, Truck, Undo2, Users, Wand2 } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import type { ModoSugerir, ResumenPlan } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { duracion, entero, km, pct, pesos, pesosCorto } from '@/lib/formato'
import { Boton } from '@/ui/Boton'
import { Panel } from '@/ui/Panel'
import { Pista } from '@/ui/Pista'
import { extraDelDia, queNoEntra, type TonoExtra } from './modelo'
import { Tecla } from './piezas'

/** Plata de un indicador: completa hasta $ 99.999; de ahí en más, corta ("$ 120 mil", "$ 1,2 M"). */
const plata = (n: number) => (Math.abs(n) < 100_000 ? pesos(n) : pesosCorto(n))

/** Si con valores muy largos igual no entran, se van primero los últimos de esta lista. */
const PRIORIDAD = ['costo', 'extra', 'camiones', 'horas', 'paradas', 'bulto', 'recorrido'] as const
type Clave = (typeof PRIORIDAD)[number]

/**
 * Qué números no entran en la fila (además de los que ya esconde el ancho de pantalla). Los que no
 * entran quedan fuera del flujo e invisibles, pero se siguen midiendo: vuelven solos cuando hay lugar.
 */
function useQueNoEntra(fila: RefObject<HTMLDivElement | null>): ReadonlySet<string> {
  const [fuera, setFuera] = useState<ReadonlySet<string>>(() => new Set())
  const calcular = useCallback(() => {
    const el = fila.current
    if (!el) return
    const items = ([...el.children] as HTMLElement[])
      .filter((x) => x.dataset.numero && getComputedStyle(x).display !== 'none')
      .map((x) => ({ clave: x.dataset.numero!, ancho: x.offsetWidth }))
    const nuevo = queNoEntra(items, el.clientWidth, PRIORIDAD)
    setFuera((v) => (v.size === nuevo.size && [...nuevo].every((c) => v.has(c)) ? v : nuevo))
  }, [fila])
  // Después de cada dibujo (cambian los valores) y cuando cambia el ancho.
  useLayoutEffect(calcular)
  useEffect(() => {
    const el = fila.current
    if (!el) return
    const ro = new ResizeObserver(calcular)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fila, calcular])
  return fuera
}

function Numero({
  clave,
  fuera,
  etiqueta,
  valor,
  detalle,
  tono,
  titulo,
  className,
}: {
  clave: Clave
  fuera: ReadonlySet<string>
  etiqueta: string
  valor: ReactNode
  detalle?: ReactNode
  tono?: TonoExtra
  titulo?: string
  className?: string
}) {
  return (
    <div
      data-numero={clave}
      aria-hidden={fuera.has(clave) || undefined}
      className={cn(
        'h-[52px] shrink-0 border-l border-borde px-3 first:border-l-0 first:pl-0 max-[1439px]:px-2.5 max-[1439px]:first:pl-0',
        fuera.has(clave) && 'pointer-events-none invisible absolute top-0 left-0',
        className,
      )}
      title={titulo}
    >
      <div className="text-[10px] leading-[15px] font-medium tracking-wide whitespace-nowrap text-tenue uppercase">{etiqueta}</div>
      <div
        className={cn(
          'font-display numeros text-[17px] leading-[22px] font-semibold whitespace-nowrap',
          tono === 'rojo' && 'text-rojo',
          tono === 'naranja' && 'text-naranja',
          tono === 'verde' && 'text-verde',
        )}
      >
        {valor}
      </div>
      {detalle != null && <div className="text-[10px] leading-[15px] whitespace-nowrap text-tenue">{detalle}</div>}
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
  const porParada = r && r.paradas > 0 ? r.costo / r.paradas : null
  const extra = r ? extraDelDia(r.extraMin, r.extraPagaMin) : null
  const fila = useRef<HTMLDivElement>(null)
  const fuera = useQueNoEntra(fila)
  return (
    <Panel className={cn('flex items-center gap-3 px-4 py-2.5', className)} style={style}>
      {/* Los números nunca se achican: lo que no entra se esconde entero (por pantalla o, si igual no entra, por prioridad). */}
      <div ref={fila} className="relative flex h-[52px] min-w-0 flex-1 items-start overflow-hidden">
        <Numero clave="camiones" fuera={fuera} etiqueta="Camiones" valor={r ? `${r.camiones}/${jornadas}` : '—'} detalle={r ? (r.sinAsignar ? `quedan ${entero(r.sinAsignar)} destinos` : 'todo asignado') : undefined} />
        <Numero clave="paradas" fuera={fuera} etiqueta="Paradas" valor={r ? entero(r.paradas) : '—'} detalle={r ? `${entero(r.bultos)} bultos` : undefined} />
        <Numero
          clave="recorrido"
          fuera={fuera}
          etiqueta="Recorrido"
          valor={r ? km(r.metros) : '—'}
          detalle={r && r.camiones > 0 ? `${km(r.metros / r.camiones)} por camión` : undefined}
          className="hidden min-[1680px]:block"
        />
        <Numero clave="horas" fuera={fuera} etiqueta="Horas pagas" valor={r ? duracion(r.pagoMin) : '—'} detalle={r ? `${pct(r.productividad)} productivo` : undefined} />
        <Numero clave="extra" fuera={fuera} etiqueta="Extra" valor={extra?.valor ?? '—'} tono={extra?.tono} detalle={extra?.detalle} />
        <Numero
          clave="costo"
          fuera={fuera}
          etiqueta="Costo del día"
          valor={r ? <ValorAnimado texto={pesosCorto(r.costo)} /> : '—'}
          titulo={r ? pesos(r.costo) : undefined}
          detalle={
            r ? (
              <>
                {/* Sin lugar para el número Por bulto, el costo por bulto va acá. */}
                <span className="min-[1680px]:hidden">{porBulto != null ? `${plata(porBulto)} por bulto` : pesos(r.costo)}</span>
                <span className="hidden min-[1680px]:inline">{pesos(r.costo)}</span>
              </>
            ) : undefined
          }
        />
        <Numero
          clave="bulto"
          fuera={fuera}
          etiqueta="Por bulto"
          valor={porBulto != null ? plata(porBulto) : '—'}
          detalle={porParada != null ? `${plata(porParada)} por parada` : undefined}
          className="hidden min-[1680px]:block"
        />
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
              <Pista texto="Sugerir: completar, reoptimizar o usar menos camiones">
                <Menu.Trigger asChild>
                  <Boton
                    variante="secundario"
                    className="max-[1439px]:gap-1 max-[1439px]:px-2.5"
                    cargando={sugiriendo}
                    disabled={!jornadas || hayPropuesta}
                    icono={sugiriendo ? undefined : <Sparkles className="size-4 text-celeste" />}
                    aria-label={sugiriendo ? 'Pensando la propuesta' : 'Sugerir'}
                  >
                    <TextoBoton>{sugiriendo ? 'Pensando…' : 'Sugerir'}</TextoBoton>
                    {!sugiriendo && <ChevronDown className="size-3.5 opacity-60" />}
                  </Boton>
                </Menu.Trigger>
              </Pista>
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
            <Pista texto="Confirmar el plan: códigos de los choferes y hojas de ruta">
              <Boton variante="primario" className="max-[1439px]:w-10 max-[1439px]:justify-center max-[1439px]:px-0" icono={<CheckCheck className="size-4" />} onClick={alConfirmar} disabled={!jornadas || hayPropuesta} aria-label="Confirmar">
                <TextoBoton>Confirmar</TextoBoton>
              </Boton>
            </Pista>
          )
        ) : (
          <>
            <Pista texto="Códigos de los choferes, hojas de ruta y de carga">
              <Boton variante="secundario" className="max-[1439px]:w-10 max-[1439px]:justify-center max-[1439px]:px-0" icono={<FileText className="size-4" />} onClick={alCodigos} aria-label="Códigos y hojas">
                <TextoBoton>Códigos y hojas</TextoBoton>
              </Boton>
            </Pista>
            {puedeEditar && estado === 'confirmado' && (
              <Pista texto="Volver a borrador para cambiarlo (los códigos se conservan)">
                <Boton variante="fantasma" className="max-[1439px]:w-10 max-[1439px]:justify-center max-[1439px]:px-0" icono={<FilePen className="size-4 min-[1440px]:hidden" />} onClick={alBorrador} aria-label="Volver a borrador">
                  <TextoBoton>Volver a borrador</TextoBoton>
                </Boton>
              </Pista>
            )}
          </>
        )}
      </div>
    </Panel>
  )
}

/** El texto de un botón de la barra: debajo de 1440 px el botón queda en ícono (el texto sigue para el lector de pantalla). */
function TextoBoton({ children }: { children: ReactNode }) {
  return <span className="max-[1439px]:sr-only">{children}</span>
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
