/**
 * Franjas de tráfico: el tiempo del mapa vial (calle libre) se multiplica por el factor de la franja
 * en la que se sale. Un mini gráfico muestra el factor de cada hora del día.
 */
import { Plus, RotateCcw, Save, Trash2 } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { put } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { hhmm } from '@/lib/formato'
import { useDatos } from '@/lib/useDatos'
import { Boton } from '@/ui/Boton'
import { Cargando, MensajeError } from '@/ui/Estados'
import { Pista } from '@/ui/Pista'
import { factorTrafico } from '@shared/optimizador/evaluar'
import type { FranjaTrafico } from '@shared/optimizador/tipos'
import { deHhmm } from '@shared/tiempo'
import { useAncho } from '../costos/Graficos'
import { Bloque } from './Configuracion'
import { agregarFranja } from './franjas'
import type { ParametrosNegocio } from './Parametros'

type Fila = { desde: string; hasta: string; factor: number }

const aFilas = (fs: FranjaTrafico[]): Fila[] => [...fs].sort((a, b) => a.desde - b.desde).map((f) => ({ desde: hhmm(f.desde), hasta: hhmm(f.hasta), factor: f.factor }))

function validar(filas: Fila[]): { franjas: FranjaTrafico[]; error: string | null } {
  const franjas: FranjaTrafico[] = []
  for (const [i, f] of filas.entries()) {
    const desde = deHhmm(f.desde)
    const hasta = f.hasta === '24:00' ? 1440 : deHhmm(f.hasta)
    if (desde == null || hasta == null) return { franjas, error: `Franja ${i + 1}: las horas van como HH:MM.` }
    if (hasta <= desde) return { franjas, error: `Franja ${i + 1}: termina antes de empezar.` }
    if (hasta > 1440) return { franjas, error: `Franja ${i + 1}: el día termina a las 24:00.` }
    franjas.push({ desde, hasta, factor: Math.round(f.factor * 100) / 100 })
  }
  franjas.sort((a, b) => a.desde - b.desde)
  for (let i = 1; i < franjas.length; i++) if (franjas[i].desde < franjas[i - 1].hasta) return { franjas, error: `Hay franjas que se pisan (${hhmm(franjas[i].desde)}).` }
  return { franjas, error: null }
}

export function Trafico() {
  const { puedeEditar } = useSesion()
  const { datos, error, setDatos } = useDatos<ParametrosNegocio>('/api/parametros')
  const [filas, setFilas] = useState<Fila[]>([])
  const [guardando, setGuardando] = useState(false)
  /** La franja recién agregada (desde, "HH:MM"): se resalta hasta que se toca algo. */
  const [nueva, setNueva] = useState<string | null>(null)
  useEffect(() => {
    if (datos) setFilas(aFilas(datos.trafico))
  }, [datos])
  const { franjas, error: invalido } = useMemo(() => validar(filas), [filas])

  if (error) return <MensajeError>{error}</MensajeError>
  if (!datos) return <Cargando />
  const sucio = JSON.stringify(aFilas(datos.trafico)) !== JSON.stringify(filas)

  const cambiar = (i: number, c: Partial<Fila>) => {
    setNueva(null)
    setFilas(filas.map((f, k) => (k === i ? { ...f, ...c } : f)))
  }
  // La nueva va en un hueco del día o, si está todo cubierto, partiendo la última (nunca encima de otra).
  const agregar = () => {
    if (invalido) return toast.error(invalido)
    const r = agregarFranja(franjas)
    if (!r) return toast.error('No queda lugar para otra franja: achicá alguna primero.')
    setFilas(aFilas(r.franjas))
    setNueva(hhmm(r.nueva.desde))
    if (r.partida) toast.info(`El día ya estaba cubierto: la franja de ${hhmm(r.partida.desde)} quedó partida en dos a las ${hhmm(r.nueva.desde)}.`, { description: 'Las dos tienen el mismo factor: cambiá el de la nueva.' })
  }
  const guardar = async () => {
    if (invalido) return toast.error(invalido)
    setGuardando(true)
    try {
      setDatos(await put<ParametrosNegocio>('/api/parametros', { trafico: franjas }))
      setNueva(null)
      toast.success('Franjas guardadas')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  return (
    <div className="space-y-5">
      <Bloque
        titulo="Tráfico según la hora"
        bajada="El mapa vial da el tiempo con la calle libre. Cada franja lo multiplica por su factor según la hora en que se sale: 1,45 = un viaje de 20 minutos tarda 29. Fuera de las franjas, 1. Se va a calibrar con los tiempos reales del GPS de los choferes."
      >
        <GraficoFactor franjas={invalido ? datos.trafico : franjas} />
      </Bloque>
      <Bloque
        titulo="Franjas"
        derecha={
          puedeEditar && (
            <Pista texto={invalido ? 'Corregí las franjas antes de agregar otra' : 'Va en un hueco del día; si está todo cubierto, parte la última en dos'}>
              <span>
                <Boton tamano="sm" icono={<Plus className="size-3.5" />} onClick={agregar} disabled={!!invalido}>
                  Agregar franja
                </Boton>
              </span>
            </Pista>
          )
        }
      >
        <div className="space-y-2">
          <div className="grid grid-cols-[90px_90px_1fr_120px_36px] gap-3 px-1 text-[11px] text-tenue">
            <span>Desde</span>
            <span>Hasta</span>
            <span>Factor</span>
            <span>20 min libres son</span>
            <span />
          </div>
          {filas.map((f, i) => (
            <motion.div
              layout
              key={i}
              className={cn('grid grid-cols-[90px_90px_1fr_120px_36px] items-center gap-3 rounded-xl bg-superficie-2/50 px-1 py-1.5 transition-shadow', nueva === f.desde && 'bg-magenta/8 ring-1 ring-magenta/40')}
            >
              <input disabled={!puedeEditar} aria-label={`Franja ${i + 1} desde`} value={f.desde} onChange={(e) => cambiar(i, { desde: e.target.value })} className="h-9 rounded-lg border border-borde bg-superficie px-2 text-sm numeros outline-none focus:border-celeste/60" />
              <input disabled={!puedeEditar} aria-label={`Franja ${i + 1} hasta`} value={f.hasta} onChange={(e) => cambiar(i, { hasta: e.target.value })} className="h-9 rounded-lg border border-borde bg-superficie px-2 text-sm numeros outline-none focus:border-celeste/60" />
              <div className="flex items-center gap-3">
                <input
                  disabled={!puedeEditar}
                  type="range"
                  min={0.8}
                  max={2.5}
                  step={0.05}
                  value={f.factor}
                  aria-label={`Factor de la franja ${i + 1}`}
                  onChange={(e) => cambiar(i, { factor: Number(e.target.value) })}
                  className="w-full accent-[#df1484]"
                />
                <span className="w-12 text-right font-display text-sm font-semibold numeros">{f.factor.toFixed(2).replace('.', ',')}</span>
              </div>
              <span className="text-sm text-suave numeros">{Math.round(20 * f.factor)} min</span>
              {puedeEditar ? (
                <button type="button" aria-label={`Borrar franja ${i + 1}`} onClick={() => {
                    setNueva(null)
                    setFilas(filas.filter((_, k) => k !== i))
                  }} className="rounded-lg p-2 text-tenue hover:bg-rojo/10 hover:text-rojo">
                  <Trash2 className="size-4" />
                </button>
              ) : (
                <span />
              )}
            </motion.div>
          ))}
        </div>
        {invalido && <p className="mt-3 text-sm text-rojo">{invalido}</p>}
        {sucio && puedeEditar && (
          <div className="mt-4 flex justify-end gap-2">
            <Boton
              variante="fantasma"
              icono={<RotateCcw className="size-4" />}
              onClick={() => {
                setNueva(null)
                setFilas(aFilas(datos.trafico))
              }}
            >
              Descartar
            </Boton>
            <Boton variante="primario" icono={<Save className="size-4" />} cargando={guardando} disabled={!!invalido} onClick={() => void guardar()}>
              Guardar
            </Boton>
          </div>
        )}
      </Bloque>
    </div>
  )
}

/** El factor de cada hora (columnas) con la línea de la calle libre (1). */
function GraficoFactor({ franjas }: { franjas: FranjaTrafico[] }) {
  const [ref, ancho] = useAncho<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const ALTO = 150
  const ARRIBA = 10
  const IZQ = 44
  const ABAJO = 20
  const horas = Array.from({ length: 24 }, (_, h) => ({ h, factor: factorTrafico(franjas, h * 60 + 30) }))
  const max = Math.max(2, ...horas.map((x) => x.factor))
  const banda = (ancho - IZQ) / 24
  const barra = Math.min(24, banda * 0.7)
  const y = (f: number) => ARRIBA + (ALTO - ARRIBA) - (f / max) * (ALTO - ARRIBA)
  return (
    <div ref={ref} className="relative" onPointerLeave={() => setHover(null)}>
      {ancho > 0 && (
        <svg width={ancho} height={ALTO + ABAJO} role="img" aria-label="Factor de tráfico por hora del día" className="block">
          {[0, 1, 2, max > 2.5 ? 3 : null].filter((v): v is number => v != null && v <= max).map((v) => (
            <g key={v}>
              <line x1={IZQ} x2={ancho} y1={y(v)} y2={y(v)} className={v === 1 ? 'stroke-tenue' : 'stroke-[var(--g-grilla)]'} strokeDasharray={v === 1 ? '0' : undefined} strokeWidth={1} />
              <text x={IZQ - 6} y={y(v) + 3} textAnchor="end" className="fill-tenue text-[10px] numeros">
                {v === 1 ? '1 libre' : v}
              </text>
            </g>
          ))}
          {horas.map(({ h, factor }) => {
            const alto = ALTO - y(factor)
            const x = IZQ + h * banda + (banda - barra) / 2
            const r = Math.min(4, barra / 2)
            return (
              <g key={h} onPointerEnter={() => setHover(h)}>
                <rect x={IZQ + h * banda} y={0} width={banda} height={ALTO + ABAJO} fill="transparent" />
                <motion.path
                  initial={false}
                  animate={{ d: `M${x},${ALTO}V${ALTO - alto + r}Q${x},${ALTO - alto} ${x + r},${ALTO - alto}H${x + barra - r}Q${x + barra},${ALTO - alto} ${x + barra},${ALTO - alto + r}V${ALTO}Z` }}
                  transition={{ duration: 0.35 }}
                  // Una sola tinta: más tráfico, más intensa (escala secuencial).
                  className={cn(factor > 1 ? 'fill-[var(--g-2)]' : 'fill-[var(--g-1)]', hover === h && 'brightness-110')}
                  style={{ opacity: factor > 1 ? 0.45 + 0.55 * Math.min(1, (factor - 1) / Math.max(0.01, max - 1)) : 0.8 }}
                />
                {h % 3 === 0 && (
                  <text x={IZQ + h * banda + banda / 2} y={ALTO + 14} textAnchor="middle" className="fill-tenue text-[10px] numeros">
                    {h}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      )}
      {hover != null && (
        <div className="pointer-events-none absolute top-0 rounded-lg border border-borde bg-superficie px-2.5 py-1.5 text-xs shadow-flota" style={{ left: Math.min(Math.max(0, IZQ + hover * banda - 50), Math.max(0, ancho - 150)) }}>
          <b className="numeros">{horas[hover].factor.toFixed(2).replace('.', ',')}</b> <span className="text-suave">de {hover}:00 a {hover + 1}:00</span>
        </div>
      )}
    </div>
  )
}
