/**
 * Lo que se ve del modo demo (sólo con la demo prendida, salvo el botón del riel):
 *  - FranjaDemo: arriba de todo, la tira de colores de Sebigus y "MODO DEMO · nada de esto es real", con la hora de la
 *    demo y su velocidad. Que se note sin afear.
 *  - PanelDemo: el panel flotante con los escenarios (Día completo, o paso a paso), la velocidad del simulador, cómo va
 *    el día y lo que se viene (para quien presenta).
 *  - BotonDemo: en el riel, prender y apagar (admin y analista).
 *  - CortinaDemo: mientras entra, sale o arma un escenario (después recarga la página).
 */
import { AnimatePresence, motion } from 'motion/react'
import {
  BatteryLow,
  CameraOff,
  CircleAlert,
  Clapperboard,
  FastForward,
  Loader2,
  MapPinned,
  PackagePlus,
  Pause,
  Play,
  Power,
  Presentation,
  RotateCcw,
  Route,
  Satellite,
  Sparkles,
  Timer,
  TriangleAlert,
  Truck,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { fechaBA } from '@shared/tiempo'
import { cn } from '@/lib/cn'
import { fechaCorta } from '@/lib/formato'
import { ahoraMs } from '@/lib/reloj'
import { Boton } from '@/ui/Boton'
import { confirmar } from '@/ui/Dialogo'
import { Pista } from '@/ui/Pista'
import { useDemo, type IncidenteProximo, type Velocidad } from './demo'

const ZONA = 'America/Argentina/Buenos_Aires'
const fmtHora = new Intl.DateTimeFormat('es-AR', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
/** "mar 6/10", como el resto del TMS. */
const fmtDia = { format: (ms: number) => fechaCorta(fechaBA(new Date(ms))) }

/** La hora de la demo, que avanza en pantalla (lib/reloj). */
function useAhoraDemo(cadaMs = 1000): number {
  const [t, setT] = useState(ahoraMs)
  useEffect(() => {
    const i = setInterval(() => setT(ahoraMs()), cadaMs)
    return () => clearInterval(i)
  }, [cadaMs])
  return t
}

const VELOCIDADES: Velocidad[] = [1, 5, 20]

/** x1 · x5 · x20 y la pausa. */
function ControlReloj({ compacto = false }: { compacto?: boolean }) {
  const d = useDemo()
  const r = d.estado?.reloj
  if (!r) return null
  return (
    <div className="flex items-center gap-1">
      <div className="flex items-center rounded-lg border border-borde bg-superficie-2/70 p-0.5" role="radiogroup" aria-label="Velocidad del simulador">
        {VELOCIDADES.map((v) => (
          <button
            key={v}
            role="radio"
            aria-checked={r.velocidad === v}
            onClick={() => void d.reloj({ velocidad: v })}
            className={cn(
              'numeros rounded-md font-semibold transition',
              compacto ? 'px-1.5 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs',
              r.velocidad === v ? 'bg-magenta text-white shadow-[0_4px_14px_-6px_rgb(223_20_132/0.9)]' : 'text-suave hover:text-texto',
            )}
          >
            x{v}
          </button>
        ))}
      </div>
      <Pista texto={r.pausaManual ? 'Seguir' : 'Pausar la demo (los camiones se quedan donde están)'}>
        <button
          onClick={() => void d.reloj({ pausado: !r.pausaManual })}
          className={cn('flex items-center justify-center rounded-lg border border-borde text-suave hover:bg-superficie-2 hover:text-texto', compacto ? 'size-6' : 'size-8', r.pausaManual && 'border-naranja/40 bg-naranja/15 text-naranja')}
          aria-label={r.pausaManual ? 'Seguir' : 'Pausar'}
        >
          {r.pausaManual ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
        </button>
      </Pista>
    </div>
  )
}

/** La tira de arriba: se nota que es la demo, con la hora de la demo. */
export function FranjaDemo() {
  const d = useDemo()
  const ahora = useAhoraDemo()
  if (!d.prendida) return null
  const r = d.estado?.reloj
  return (
    <div className="relative z-30 flex h-9 shrink-0 items-center gap-3 bg-superficie px-3 text-xs">
      <span className="flex min-w-0 items-center gap-2">
        <span className="latido size-2 shrink-0 rounded-full bg-magenta shadow-[0_0_10px_rgb(223_20_132/0.9)]" />
        <span className="bg-gradient-to-r from-magenta via-naranja to-celeste bg-clip-text font-display text-[11px] font-extrabold tracking-[0.22em] whitespace-nowrap text-transparent">MODO DEMO</span>
        <span className="truncate text-suave">· nada de esto es real</span>
      </span>
      <div className="flex-1" />
      {r && (
        <span className="flex items-center gap-2 text-suave">
          <Timer className="size-3.5 text-celeste" />
          <span className="hidden capitalize sm:inline">{fmtDia.format(ahora)}</span>
          <span className="numeros font-display text-sm font-bold text-texto">{fmtHora.format(ahora)}</span>
          {r.pausado ? (
            <span className="rounded-full bg-naranja/15 px-1.5 py-0.5 text-[10px] font-semibold text-naranja">en pausa</span>
          ) : r.velocidad > 1 ? (
            <FastForward className="size-3.5 text-celeste" aria-label={`acelerada x${r.velocidad}`} />
          ) : null}
        </span>
      )}
      <ControlReloj compacto />
      <Boton tamano="sm" variante={d.panelAbierto ? 'secundario' : 'fantasma'} icono={<Clapperboard className="size-3.5" />} onClick={() => d.setPanelAbierto(!d.panelAbierto)}>
        Panel demo
      </Boton>
      <Boton tamano="sm" variante="fantasma" icono={<Power className="size-3.5" />} onClick={() => void d.apagar()}>
        Salir de la demo
      </Boton>
      <span className="confeti pointer-events-none absolute inset-x-0 bottom-0 h-[2px]" />
    </div>
  )
}

const ICONO_INCIDENTE: Record<string, LucideIcon> = {
  detenido: CircleAlert,
  desvio: MapPinned,
  corte: WifiOff,
  bateria: BatteryLow,
  no_pude: TriangleAlert,
  sin_foto: CameraOff,
  demora: Timer,
  tarde: Timer,
  rastreador: Satellite,
}

function enCuanto(ms: number): string {
  const m = Math.round(ms / 60_000)
  if (m < 1) return 'ya'
  if (m < 60) return `en ${m} min`
  return `en ${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim()
}

function Proximo({ x, velocidad }: { x: IncidenteProximo; velocidad: number }) {
  const Icono = ICONO_INCIDENTE[x.tipo] ?? CircleAlert
  return (
    <li className="flex items-start gap-2 py-1">
      <Icono className="mt-0.5 size-3.5 shrink-0 text-naranja" />
      <span className="min-w-0 flex-1 leading-snug text-suave">{x.texto}</span>
      <Pista texto={velocidad > 1 ? `De la demo (a x${velocidad}: ${Math.max(1, Math.round(x.en / 60_000 / velocidad))} min de verdad)` : 'De la demo'}>
        <span className="numeros shrink-0 rounded-full bg-superficie-2 px-1.5 py-0.5 text-[10px] font-semibold text-texto">{enCuanto(x.en)}</span>
      </Pista>
    </li>
  )
}

function PasoAPaso({ icono: Icono, titulo, detalle, alTocar, deshabilitado }: { icono: LucideIcon; titulo: string; detalle: string; alTocar: () => void; deshabilitado?: boolean }) {
  return (
    <button
      onClick={alTocar}
      disabled={deshabilitado}
      className="group flex min-w-0 flex-col items-start gap-1 rounded-xl border border-borde bg-superficie-2/60 p-2.5 text-left transition hover:border-celeste/50 hover:bg-celeste/10 disabled:pointer-events-none disabled:opacity-45"
    >
      <Icono className="size-4 text-celeste" />
      <span className="text-xs leading-tight font-semibold">{titulo}</span>
      <span className="text-[10.5px] leading-snug text-tenue">{detalle}</span>
    </button>
  )
}

/** El panel flotante de la demo. */
export function PanelDemo() {
  const d = useDemo()
  const ahora = useAhoraDemo()
  const r = d.estado?.resumen
  const reloj = d.estado?.reloj
  const ocupado = !!d.trabajando || !!d.estado?.ocupado
  const vacia = !r?.remitos

  const diaCompleto = async () => {
    if (!vacia && !(await confirmar({ titulo: '¿Armar un día completo nuevo?', descripcion: 'La demo empieza de cero: lo que hay ahora se borra y se arma otro día (pedidos, plan confirmado y camiones en la calle).', aceptar: 'Armar de cero' })))
      return
    await d.escenario('dia-completo')
  }
  const reiniciar = async () => {
    if (await confirmar({ titulo: '¿Reiniciar la demo?', descripcion: 'Se borra todo lo de la demo y queda vacía, con el depósito y la flota de la demo. Lo real no se toca.', aceptar: 'Reiniciar', peligro: true })) await d.reiniciar()
  }

  return (
    <AnimatePresence>
      {d.prendida && d.panelAbierto && (
        <motion.aside
          initial={{ opacity: 0, y: -10, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -10, scale: 0.98 }}
          transition={{ duration: 0.18 }}
          className="vidrio fixed top-12 right-3 z-40 flex max-h-[calc(100vh-4rem)] w-[372px] flex-col overflow-hidden rounded-xl2 shadow-flota"
          aria-label="Panel de la demo"
        >
          <span className="confeti h-[3px] w-full shrink-0" />
          <header className="flex items-start gap-3 px-4 pt-3 pb-2">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-magenta to-naranja text-white shadow-[0_8px_20px_-8px_rgb(223_20_132/0.9)]">
              <Clapperboard className="size-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-base font-bold">Demo</h2>
              <p className="text-xs text-suave">Para mostrar el TMS con datos de mentira. Sólo vos la ves: lo real sigue igual.</p>
            </div>
            <button onClick={() => d.setPanelAbierto(false)} className="rounded-lg p-1 text-tenue hover:bg-superficie-2 hover:text-texto" aria-label="Cerrar el panel">
              <X className="size-4" />
            </button>
          </header>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-3">
            <button
              onClick={() => void diaCompleto()}
              disabled={ocupado}
              className="group relative w-full overflow-hidden rounded-xl bg-gradient-to-br from-magenta via-magenta to-[#b8106d] p-3.5 text-left text-white shadow-[0_14px_34px_-14px_rgb(223_20_132/0.95)] transition active:scale-[0.99] disabled:opacity-60"
            >
              <span className="absolute -top-8 -right-6 size-28 rounded-full bg-white/10 blur-xl transition group-hover:bg-white/20" />
              <span className="relative flex items-center gap-2 font-display text-[15px] font-bold">
                <Sparkles className="size-4.5" /> Día completo
              </span>
              <span className="relative mt-1 block text-xs leading-snug text-white/85">Pedidos de hoy en el AMBA, el plan sugerido y confirmado, y los camiones en la calle con su día a media mañana. En unos segundos.</span>
            </button>

            <div>
              <div className="mb-1.5 text-[11px] font-medium tracking-wide text-tenue uppercase">Paso a paso</div>
              <div className="grid grid-cols-3 gap-2">
                <PasoAPaso icono={PackagePlus} titulo="Pedidos nuevos" detalle="Remitos para repartir hoy" alTocar={() => void d.escenario('pedidos-nuevos')} deshabilitado={ocupado} />
                <PasoAPaso icono={Route} titulo="Armar el día" detalle="Sugerido y confirmado" alTocar={() => void d.escenario('armar-dia')} deshabilitado={ocupado || !r?.pendientes} />
                <PasoAPaso icono={Truck} titulo="Camiones en viaje" detalle="A la calle, con el simulador" alTocar={() => void d.escenario('camiones-en-viaje')} deshabilitado={ocupado || !r?.porSalir} />
              </div>
            </div>

            {reloj && (
              <div className="rounded-xl border border-borde bg-superficie/60 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium tracking-wide text-tenue uppercase">Hora de la demo</div>
                    <div className="flex items-baseline gap-2">
                      <span className="numeros font-display text-2xl font-bold">{fmtHora.format(ahora)}</span>
                      <span className="text-xs text-suave capitalize">{fmtDia.format(ahora)}</span>
                    </div>
                  </div>
                  <ControlReloj />
                </div>
                <p className="mt-1.5 text-[11px] leading-snug text-tenue">
                  {reloj.pausado ? 'En pausa: los camiones se quedan donde están.' : reloj.velocidad > 1 ? `Acelerada: cada minuto de verdad pasan ${reloj.velocidad} en la calle.` : 'A la velocidad de verdad.'}
                </p>
                {r && (r.jornadas > 0 || r.remitos > 0) && (
                  <div className="mt-2.5 grid grid-cols-4 gap-2 border-t border-borde pt-2.5 text-center">
                    {[
                      { n: r.remitos, t: 'remitos' },
                      { n: r.enViaje, t: 'en la calle' },
                      { n: r.entregados, t: 'entregados' },
                      { n: r.noEntregados, t: 'no pudo' },
                    ].map((x) => (
                      <div key={x.t}>
                        <div className="numeros font-display text-base font-bold">{x.n}</div>
                        <div className="text-[10px] text-tenue">{x.t}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {d.estado?.historia && (
              <div className="rounded-xl border border-celeste/30 bg-celeste/10 p-2.5">
                <div className="flex items-center gap-2 text-xs">
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-celeste" />
                  <span className="flex-1">
                    Armando los {d.estado.historia.total} días hábiles anteriores para <b>Costos</b>
                  </span>
                  <span className="numeros font-semibold">
                    {d.estado.historia.hechos}/{d.estado.historia.total}
                  </span>
                </div>
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-superficie-2">
                  <div className="h-full rounded-full bg-celeste transition-all duration-500" style={{ width: `${(d.estado.historia.hechos / Math.max(1, d.estado.historia.total)) * 100}%` }} />
                </div>
              </div>
            )}

            {!!r?.simulador.proximos.length && (
              <div>
                <div className="mb-1 text-[11px] font-medium tracking-wide text-tenue uppercase">Lo que se viene (para quien presenta)</div>
                <ul className="text-xs">
                  {r.simulador.proximos.map((x) => (
                    <Proximo key={`${x.jornadaId}:${x.tipo}:${x.texto}`} x={x} velocidad={reloj?.velocidad ?? 1} />
                  ))}
                </ul>
              </div>
            )}
          </div>

          <footer className="flex items-center justify-between gap-2 border-t border-borde px-3 py-2">
            <Boton tamano="sm" variante="fantasma" icono={<RotateCcw className="size-3.5" />} onClick={() => void reiniciar()} disabled={ocupado}>
              Reiniciar demo
            </Boton>
            <Boton tamano="sm" variante="secundario" icono={<Power className="size-3.5" />} onClick={() => void d.apagar()} disabled={ocupado}>
              Salir de la demo
            </Boton>
          </footer>
        </motion.aside>
      )}
    </AnimatePresence>
  )
}

/** En el riel: prender y apagar el modo demo. */
export function BotonDemo() {
  const d = useDemo()
  if (!d.puede && !d.prendida) return null
  const alTocar = async () => {
    if (d.prendida) return d.apagar()
    const si = await confirmar({
      titulo: '¿Prender el modo demo?',
      descripcion: 'Vas a ver pedidos, camiones y recorridos de mentira para mostrar el TMS (con un panel para armar el día y acelerar el tiempo). Sólo vos: los demás siguen viendo lo real, y en Odoo no se escribe nada.',
      aceptar: 'Prender la demo',
    })
    if (si) await d.prender()
  }
  return (
    <Pista texto={d.prendida ? 'Salir del modo demo' : 'Modo demo: mostrar el TMS con datos de mentira'} lado="right">
      <button
        onClick={() => void alTocar()}
        className={cn('relative flex size-11 items-center justify-center rounded-xl text-tenue transition hover:bg-superficie-2 hover:text-texto', d.prendida && 'text-white hover:text-white')}
        aria-label={d.prendida ? 'Salir del modo demo' : 'Prender el modo demo'}
        aria-pressed={d.prendida}
      >
        {d.prendida && <span className="absolute inset-0.5 rounded-[10px] bg-gradient-to-br from-magenta via-naranja to-celeste shadow-[0_6px_18px_-6px_rgb(223_20_132/0.9)]" />}
        <Presentation className="relative size-5" />
      </button>
    </Pista>
  )
}

/** Mientras entra, sale o arma un escenario: una cortina con lo que está pasando (después la página se recarga). */
export function CortinaDemo() {
  const d = useDemo()
  return (
    <AnimatePresence>
      {d.trabajando && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[70] flex items-center justify-center bg-fondo/70 backdrop-blur-md" role="status" aria-live="polite">
          <motion.div initial={{ y: 12, scale: 0.97 }} animate={{ y: 0, scale: 1 }} className="w-[340px] overflow-hidden rounded-xl2 border border-borde bg-superficie shadow-flota">
            <span className="confeti block h-1 w-full" />
            <div className="flex items-center gap-3 p-5">
              <Loader2 className="size-5 shrink-0 animate-spin text-magenta" />
              <div>
                <div className="font-display text-sm font-semibold">{d.trabajando}</div>
                <div className="text-xs text-suave">Modo demo · nada de esto es real</div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
