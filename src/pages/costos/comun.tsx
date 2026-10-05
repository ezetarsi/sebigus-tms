/**
 * Piezas chicas que comparten las pantallas de costos y flota: rangos de fechas, formatos de horas
 * y los avisos de datos (dudoso / estimado / info).
 */
import { AlertTriangle, Calculator, Info } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Pista } from '@/ui/Pista'
import { lunesDe, rangoTemporada, sumarDias, type AvisoDato, type Fuente, type NivelAviso } from '@shared/costos'

export type Preset = 'hoy' | 'semana' | 'mes' | '30dias' | 'ddn' | 'dic' | 'personalizado'

export const PRESETS: { id: Exclude<Preset, 'personalizado'>; etiqueta: string; titulo: string }[] = [
  { id: 'hoy', etiqueta: 'Hoy', titulo: 'Hoy' },
  { id: 'semana', etiqueta: 'Semana', titulo: 'Esta semana (de lunes a hoy)' },
  { id: 'mes', etiqueta: 'Mes', titulo: 'Este mes' },
  { id: '30dias', etiqueta: '30 días', titulo: 'Los últimos 30 días' },
  { id: 'ddn', etiqueta: 'DDN', titulo: 'Temporada Día del Niño (febrero a agosto)' },
  { id: 'dic', etiqueta: 'DIC', titulo: 'Temporada Navidad (septiembre a enero)' },
]

export function rangoDe(p: Exclude<Preset, 'personalizado'>, hoy: string): [string, string] {
  switch (p) {
    case 'hoy':
      return [hoy, hoy]
    case 'semana':
      return [lunesDe(hoy), hoy]
    case 'mes':
      return [`${hoy.slice(0, 8)}01`, hoy]
    case '30dias':
      return [sumarDias(hoy, -29), hoy]
    case 'ddn':
    case 'dic':
      return rangoTemporada(p, hoy)
  }
}

/** "1/9/2026" */
export function fechaLarga(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return `${d}/${m}/${y}`
}

/** 95 → "1,6 h" (horas con un decimal). */
export function horas(min: number | null | undefined, decimales = 1): string {
  if (min == null || !Number.isFinite(min)) return '—'
  return `${(min / 60).toLocaleString('es-AR', { maximumFractionDigits: decimales })} h`
}

export const TONO_AVISO: Record<NivelAviso, string> = {
  dudoso: 'text-rojo bg-rojo/12 border-rojo/30',
  estimado: 'text-celeste bg-celeste/12 border-celeste/30',
  info: 'text-suave bg-superficie-2 border-borde',
}

const ICONO_AVISO: Record<NivelAviso, typeof Info> = { dudoso: AlertTriangle, estimado: Calculator, info: Info }

export const NOMBRE_AVISO: Record<NivelAviso, string> = { dudoso: 'Dato dudoso', estimado: 'Estimado', info: 'Para saber' }

export function IconoAviso({ nivel, className }: { nivel: NivelAviso; className?: string }) {
  const I = ICONO_AVISO[nivel]
  return <I className={cn('size-3.5 shrink-0', className)} aria-label={NOMBRE_AVISO[nivel]} />
}

/** Los avisos de una jornada como iconitos con su explicación al pasar el mouse. */
export function ChipsAvisos({ avisos }: { avisos: AvisoDato[] }) {
  if (!avisos.length) return null
  const niveles = (['dudoso', 'estimado', 'info'] as NivelAviso[]).filter((n) => avisos.some((a) => a.nivel === n))
  return (
    <span className="inline-flex gap-1">
      {niveles.map((n) => (
        <Pista
          key={n}
          texto={
            <ul className="space-y-1">
              {avisos
                .filter((a) => a.nivel === n)
                .map((a) => (
                  <li key={a.codigo}>{a.texto}</li>
                ))}
            </ul>
          }
        >
          <span className={cn('inline-flex size-6 items-center justify-center rounded-full border', TONO_AVISO[n])} tabIndex={0}>
            <IconoAviso nivel={n} />
          </span>
        </Pista>
      ))}
    </span>
  )
}

export function ListaAvisos({ avisos }: { avisos: AvisoDato[] }) {
  if (!avisos.length) return null
  return (
    <ul className="space-y-1.5">
      {avisos.map((a) => (
        <li key={a.codigo} className={cn('flex items-start gap-2 rounded-xl border px-3 py-2 text-xs', TONO_AVISO[a.nivel])}>
          <IconoAviso nivel={a.nivel} className="mt-px" />
          <span className="text-texto">
            <b className="font-semibold">{NOMBRE_AVISO[a.nivel]}:</b> {a.texto}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Marca chiquita al lado de un número que no es "real": estimado, plan o sin dato. */
export function MarcaFuente({ fuente, children }: { fuente: Fuente; children?: ReactNode }) {
  if (fuente === 'real') return <>{children}</>
  const texto = fuente === 'estimado' ? 'Estimado con la regla (Odoo no tiene el importe)' : fuente === 'plan' ? 'Según el plan (todavía no hay dato real)' : 'Sin dato'
  return (
    <Pista texto={texto}>
      <span className="inline-flex items-baseline gap-0.5">
        {children}
        <sup className={cn('text-[9px] font-semibold', fuente === 'estimado' ? 'text-celeste' : fuente === 'plan' ? 'text-tenue' : 'text-rojo')}>
          {fuente === 'estimado' ? 'est' : fuente === 'plan' ? 'plan' : '?'}
        </sup>
      </span>
    </Pista>
  )
}

/** Fondo con brillos de la marca detrás de los paneles de vidrio. */
export function FondoMarca() {
  return (
    <div className="pointer-events-none fixed inset-0 -z-0 overflow-hidden" aria-hidden>
      <div className="absolute -top-40 -left-24 size-[520px] rounded-full bg-magenta/14 blur-[120px]" />
      <div className="absolute top-1/3 -right-32 size-[520px] rounded-full bg-celeste/12 blur-[120px]" />
      <div className="absolute -bottom-48 left-1/3 size-[460px] rounded-full bg-naranja/8 blur-[120px]" />
    </div>
  )
}

/** Control segmentado (períodos, áreas, métricas). */
export function Segmentado<T extends string>({
  opciones,
  valor,
  alCambiar,
  tamano = 'md',
  etiqueta,
}: {
  opciones: { id: T; etiqueta: ReactNode; titulo?: string }[]
  valor: T | null
  alCambiar: (v: T) => void
  tamano?: 'sm' | 'md'
  etiqueta: string
}) {
  return (
    <div role="group" aria-label={etiqueta} className="inline-flex rounded-xl border border-borde bg-superficie-2/60 p-0.5">
      {opciones.map((o) => (
        <button
          key={o.id}
          type="button"
          title={o.titulo}
          aria-pressed={valor === o.id}
          onClick={() => alCambiar(o.id)}
          className={cn(
            'rounded-[10px] font-medium whitespace-nowrap transition',
            tamano === 'sm' ? 'h-7 px-2.5 text-[11px]' : 'h-8 px-3 text-xs',
            valor === o.id ? 'bg-magenta text-white shadow-[0_6px_18px_-8px_rgb(223_20_132/0.9)]' : 'text-suave hover:bg-superficie hover:text-texto',
          )}
        >
          {o.etiqueta}
        </button>
      ))}
    </div>
  )
}
