/**
 * Gráficos hechos a mano en SVG (sin librería: son columnas y barras, y así siguen la marca).
 *
 * La curva diaria son dos paneles con el mismo eje de días (costo apilado arriba, bultos abajo): dos
 * medidas de distinta escala nunca comparten un eje Y. Un solo tooltip lee los dos.
 * Colores de las series: graficos.css (validados para daltonismo en claro y en oscuro).
 */
import { motion } from 'motion/react'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { entero, fechaCorta, numero, pesos, pesosCorto } from '@/lib/formato'
import type { PuntoSerie } from '@shared/costos'
import './graficos.css'

export function useAncho<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [ancho, setAncho] = useState(0)
  useLayoutEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setAncho(Math.floor(e.contentRect.width)))
    ro.observe(ref.current)
    setAncho(Math.floor(ref.current.getBoundingClientRect().width))
    return () => ro.disconnect()
  }, [])
  return [ref, ancho]
}

/** Marcas "redondas" para el eje Y: 0, 500 mil, 1 M… */
export function marcasY(max: number, cuantas = 4): number[] {
  if (!(max > 0)) return [0]
  const paso0 = max / cuantas
  const mag = 10 ** Math.floor(Math.log10(paso0))
  const paso = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((p) => p >= paso0) ?? 10 * mag
  const marcas: number[] = []
  for (let v = 0; v <= max + paso * 0.001; v += paso) marcas.push(v)
  if (marcas[marcas.length - 1] < max) marcas.push(marcas[marcas.length - 1] + paso)
  return marcas
}

/** Una columna con el extremo de los datos redondeado (4 px) y la base recta. */
function columna(x: number, y: number, w: number, h: number, r = 4): string {
  if (h <= 0) return ''
  const rr = Math.min(r, w / 2, h)
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`
}

export const SERIES_COSTO = [
  { id: 'servicio', nombre: 'Servicio', clase: 'fill-[var(--g-1)]', trazo: 'bg-[var(--g-1)]' },
  { id: 'extra', nombre: 'Horas extra', clase: 'fill-[var(--g-2)]', trazo: 'bg-[var(--g-2)]' },
  { id: 'otros', nombre: 'Peajes y otros', clase: 'fill-[var(--g-3)]', trazo: 'bg-[var(--g-3)]' },
] as const

export function Leyenda({ items }: { items: { nombre: string; trazo: string }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-suave">
      {items.map((i) => (
        <span key={i.nombre} className="inline-flex items-center gap-1.5">
          <span className={cn('size-2.5 rounded-[3px]', i.trazo)} />
          {i.nombre}
        </span>
      ))}
    </div>
  )
}

const IZQ = 58
const DER = 10

/** Costo (apilado) y bultos por día, con el mismo eje de días. */
export function GraficoDiario({ serie, alElegirDia }: { serie: PuntoSerie[]; alElegirDia?: (fecha: string) => void }) {
  const [ref, ancho] = useAncho<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const ALTO_COSTO = 200
  const ALTO_BULTOS = 92
  const SEP = 26
  const ABAJO = 22
  const alto = ALTO_COSTO + SEP + ALTO_BULTOS + ABAJO
  const n = Math.max(1, serie.length)
  const plotW = Math.max(10, ancho - IZQ - DER)
  const banda = plotW / n
  const barra = Math.max(2, Math.min(24, banda * 0.72))

  const { yCosto, yBultos, maxCosto, maxBultos } = useMemo(() => {
    const mc = marcasY(Math.max(...serie.map((p) => p.total), 0))
    const mb = marcasY(Math.max(...serie.map((p) => p.bultos), 0), 2)
    return { yCosto: mc, yBultos: mb, maxCosto: mc[mc.length - 1] || 1, maxBultos: mb[mb.length - 1] || 1 }
  }, [serie])

  const escC = (v: number) => (v / maxCosto) * ALTO_COSTO
  const escB = (v: number) => (v / maxBultos) * ALTO_BULTOS
  const x0 = (i: number) => IZQ + i * banda + (banda - barra) / 2
  const baseB = ALTO_COSTO + SEP + ALTO_BULTOS

  // Etiquetas del eje: todos los días si entran; si no, los lunes.
  const cadaDia = banda >= 34
  const etiquetas = serie.map((p, i) => ({ i, p })).filter(({ p }) => cadaDia || new Date(p.fecha + 'T12:00:00Z').getUTCDay() === 1)

  const p = hover != null ? serie[hover] : null
  const izqTooltip = hover != null ? Math.min(Math.max(IZQ + hover * banda + banda / 2 - 110, 0), ancho - 220) : 0

  return (
    <div ref={ref} className="relative w-full select-none" onPointerLeave={() => setHover(null)}>
      {ancho > 0 && (
        <svg width={ancho} height={alto} role="img" aria-label="Costo y bultos por día" className="block overflow-visible">
          {/* Grilla y eje Y del costo */}
          {yCosto.map((v) => (
            <g key={`c${v}`}>
              <line x1={IZQ} x2={ancho - DER} y1={ALTO_COSTO - escC(v)} y2={ALTO_COSTO - escC(v)} className="stroke-[var(--g-grilla)]" strokeWidth={1} />
              <text x={IZQ - 8} y={ALTO_COSTO - escC(v) + 4} textAnchor="end" className="fill-tenue text-[10px] numeros">
                {v === 0 ? '0' : pesosCorto(v)}
              </text>
            </g>
          ))}
          {yBultos.map((v) => (
            <g key={`b${v}`}>
              <line x1={IZQ} x2={ancho - DER} y1={baseB - escB(v)} y2={baseB - escB(v)} className="stroke-[var(--g-grilla)]" strokeWidth={1} />
              <text x={IZQ - 8} y={baseB - escB(v) + 4} textAnchor="end" className="fill-tenue text-[10px] numeros">
                {entero(v)}
              </text>
            </g>
          ))}
          <text x={IZQ} y={ALTO_COSTO + SEP - 8} className="fill-suave text-[11px] font-medium">
            Bultos
          </text>

          {/* Día bajo el mouse */}
          {hover != null && <rect x={IZQ + hover * banda} y={0} width={banda} height={baseB} rx={6} className="fill-superficie-2/70" />}

          {serie.map((d, i) => {
            const segs = [d.servicio, d.extra, d.otros]
            let acumulado = 0
            const cuantos = segs.filter((s) => s > 0).length
            let dibujados = 0
            return (
              <g key={d.fecha}>
                <motion.g initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ duration: 0.5, delay: Math.min(i * 0.012, 0.4), ease: [0.2, 0.8, 0.2, 1] }} style={{ originY: 1 }}>
                  {segs.map((s, k) => {
                    if (s <= 0) return null
                    dibujados++
                    const h0 = escC(acumulado)
                    acumulado += s
                    const h1 = escC(acumulado)
                    const esTope = dibujados === cuantos
                    // 2 px de aire entre segmentos apilados.
                    const gap = dibujados > 1 ? 2 : 0
                    const y = ALTO_COSTO - h1
                    const hgt = Math.max(0, h1 - h0 - gap)
                    return esTope ? (
                      <path key={k} d={columna(x0(i), y, barra, hgt)} className={SERIES_COSTO[k].clase} />
                    ) : (
                      <rect key={k} x={x0(i)} y={y} width={barra} height={hgt} className={SERIES_COSTO[k].clase} />
                    )
                  })}
                </motion.g>
                {d.bultos > 0 && (
                  <motion.path
                    initial={{ scaleY: 0 }}
                    animate={{ scaleY: 1 }}
                    transition={{ duration: 0.5, delay: Math.min(i * 0.012, 0.4) + 0.1 }}
                    style={{ originY: 1 }}
                    d={columna(x0(i), baseB - escB(d.bultos), barra, escB(d.bultos))}
                    className="fill-[var(--g-4)]"
                  />
                )}
              </g>
            )
          })}

          <line x1={IZQ} x2={ancho - DER} y1={ALTO_COSTO} y2={ALTO_COSTO} className="stroke-borde" />
          <line x1={IZQ} x2={ancho - DER} y1={baseB} y2={baseB} className="stroke-borde" />
          {etiquetas.map(({ i, p: d }) => (
            <text key={d.fecha} x={IZQ + i * banda + banda / 2} y={baseB + 16} textAnchor="middle" className={cn('text-[10px] numeros', hover === i ? 'fill-texto' : 'fill-tenue')}>
              {cadaDia ? Number(d.fecha.slice(8)) : fechaCorta(d.fecha)}
            </text>
          ))}

          {/* Zonas de hover: el día entero (más grande que la barra). */}
          {serie.map((d, i) => (
            <rect
              key={`h${d.fecha}`}
              x={IZQ + i * banda}
              y={0}
              width={banda}
              height={baseB + ABAJO}
              fill="transparent"
              onPointerEnter={() => setHover(i)}
              onPointerMove={() => setHover(i)}
              onClick={() => d.jornadas && alElegirDia?.(d.fecha)}
              className={d.jornadas && alElegirDia ? 'cursor-pointer' : undefined}
            />
          ))}
        </svg>
      )}
      {p && (
        <div className="pointer-events-none absolute top-2 z-10 w-[220px] rounded-xl border border-borde bg-superficie/95 p-3 text-xs shadow-flota backdrop-blur" style={{ left: izqTooltip }}>
          <div className="mb-1.5 font-medium text-suave">{fechaCorta(p.fecha)}</div>
          {p.jornadas ? (
            <>
              <div className="font-display text-lg font-semibold numeros">{pesos(p.total)}</div>
              <FilaTooltip trazo="bg-[var(--g-1)]" valor={pesos(p.servicio)} nombre="Servicio" />
              <FilaTooltip trazo="bg-[var(--g-2)]" valor={pesos(p.extra)} nombre="Extra" />
              {p.otros > 0 && <FilaTooltip trazo="bg-[var(--g-3)]" valor={pesos(p.otros)} nombre="Peajes y otros" />}
              <div className="my-1.5 h-px bg-borde" />
              <FilaTooltip trazo="bg-[var(--g-4)]" valor={numero(p.bultos)} nombre="bultos" />
              <div className="mt-1 text-suave numeros">
                {p.jornadas} {p.jornadas === 1 ? 'jornada' : 'jornadas'} · {p.paradas} destinos · {p.bultos > 0 ? `${pesos(p.total / p.bultos)} por bulto` : 'sin bultos'}
              </div>
            </>
          ) : (
            <div className="text-tenue">Sin jornadas</div>
          )}
        </div>
      )}
    </div>
  )
}

function FilaTooltip({ trazo, valor, nombre }: { trazo: string; valor: ReactNode; nombre: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className={cn('h-0.5 w-3 rounded-full', trazo)} />
      <span className="font-semibold numeros">{valor}</span>
      <span className="text-suave">{nombre}</span>
    </div>
  )
}

/** Barras horizontales (rankings): el largo es el valor, el texto va al lado. */
export function BarraHorizontal({ valor, max, clase = 'bg-[var(--g-1)]' }: { valor: number; max: number; clase?: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(1, valor / max)) : 0
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-superficie-2">
      <motion.div className={cn('h-full rounded-full', clase)} initial={{ width: 0 }} animate={{ width: `${pct * 100}%` }} transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }} />
    </div>
  )
}

/** Barra partida en proporciones (el costo total: servicio / extra / otros). */
export function BarraPartida({ partes }: { partes: { valor: number; clase: string; nombre: string }[] }) {
  const total = partes.reduce((s, p) => s + Math.max(0, p.valor), 0)
  return (
    <div className="flex h-2.5 w-full gap-[2px] overflow-hidden rounded-full">
      {partes
        .filter((p) => p.valor > 0)
        .map((p, i) => (
          <motion.div
            key={p.nombre}
            title={`${p.nombre}: ${pesos(p.valor)}`}
            className={cn('h-full first:rounded-l-full last:rounded-r-full', p.clase)}
            initial={{ width: 0 }}
            animate={{ width: `${(p.valor / total) * 100}%` }}
            transition={{ duration: 0.7, delay: i * 0.08, ease: [0.2, 0.8, 0.2, 1] }}
          />
        ))}
    </div>
  )
}

/** Mini curva (12–40 puntos) para una tarjeta. */
export function Chispa({ valores, clase = 'stroke-[var(--g-1)]' }: { valores: (number | null)[]; clase?: string }) {
  const W = 120
  const H = 30
  const vs = valores.map((v) => (v == null || !Number.isFinite(v) ? null : v))
  const nums = vs.filter((v): v is number => v != null)
  if (nums.length < 2) return null
  const max = Math.max(...nums)
  const min = Math.min(...nums)
  const x = (i: number) => (i / Math.max(1, vs.length - 1)) * W
  const y = (v: number) => H - 3 - ((v - min) / (max - min || 1)) * (H - 6)
  let d = ''
  vs.forEach((v, i) => {
    if (v == null) return
    d += `${d && vs[i - 1] != null ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`
  })
  const ult = vs.length - 1 - [...vs].reverse().findIndex((v) => v != null)
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden className="overflow-visible">
      <motion.path d={d} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={clase} initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.9 }} />
      <circle cx={x(ult)} cy={y(vs[ult]!)} r={3.5} className={cn('fill-superficie', clase)} strokeWidth={2} />
    </svg>
  )
}
