/**
 * La jornada como una tira en el tiempo: la banda paga de 8 h, lo trabajado, la extra en naranja y
 * el regreso al depósito rayado (pagado) o punteado (el que ya no se paga).
 */
import { cn } from '@/lib/cn'
import { duracion, hhmm } from '@/lib/formato'
import type { FilaCosto } from '@shared/costos'

export type Escala = { desde: number; hasta: number }

export function escalaDe(filas: Pick<FilaCosto, 'inicioMin' | 'pagasMin' | 'finMin' | 'regreso'>[]): Escala {
  let desde = 6 * 60
  let hasta = 18 * 60
  for (const f of filas) {
    desde = Math.min(desde, f.inicioMin - 30)
    const fin = Math.max(f.inicioMin + f.pagasMin, f.finMin ?? 0) + (f.regreso && !f.regreso.pagado ? f.regreso.min : 0)
    hasta = Math.max(hasta, fin + 30)
  }
  return { desde: Math.floor(desde / 60) * 60, hasta: Math.ceil(hasta / 60) * 60 }
}

export function Tira({ f, escala, grande }: { f: Pick<FilaCosto, 'inicioMin' | 'pagasMin' | 'finMin' | 'extraMin' | 'regreso' | 'finFuente'>; escala: Escala; grande?: boolean }) {
  const total = escala.hasta - escala.desde
  const pos = (m: number) => `${((m - escala.desde) / total) * 100}%`
  const ancho = (a: number, b: number) => `${(Math.max(0, b - a) / total) * 100}%`
  const finPago = f.inicioMin + f.pagasMin
  const fin = f.finMin
  const reg = f.regreso
  const titulo =
    fin != null
      ? `${hhmm(f.inicioMin)} → ${hhmm(fin)} (${duracion(fin - f.inicioMin)})${f.extraMin > 0 ? ` · ${duracion(f.extraMin)} de extra` : ''}${reg ? ` · regreso ${reg.pagado ? 'pagado' : 'no pagado'} ≈ ${duracion(reg.min)}` : ''}`
      : `${hhmm(f.inicioMin)} → sin hora de fin`
  return (
    <div className={cn('relative w-full rounded-full bg-superficie-2', grande ? 'h-4' : 'h-2')} title={titulo} role="img" aria-label={titulo}>
      {/* La banda paga (8 h) */}
      <div className="absolute inset-y-0 rounded-full bg-[var(--g-1)]/25" style={{ left: pos(f.inicioMin), width: ancho(f.inicioMin, finPago) }} />
      {fin != null && (
        <>
          <div className={cn('absolute inset-y-0 rounded-l-full bg-[var(--g-1)]', fin <= finPago && 'rounded-r-full', f.finFuente === 'plan' && 'opacity-60')} style={{ left: pos(f.inicioMin), width: ancho(f.inicioMin, Math.min(fin, finPago)) }} />
          {fin > finPago && <div className="absolute inset-y-0 rounded-r-full bg-[var(--g-2)]" style={{ left: pos(finPago), width: ancho(finPago, fin) }} />}
          {reg?.pagado && reg.min > 0 && (
            <div className="trama-regreso absolute inset-y-0 rounded-r-full bg-superficie/70" style={{ left: pos(fin - reg.min), width: ancho(fin - reg.min, fin) }} />
          )}
          {reg && !reg.pagado && reg.min > 0 && (
            <div className="absolute inset-y-0 rounded-r-full border border-dashed border-verde/80" style={{ left: pos(fin), width: ancho(fin, fin + reg.min) }} />
          )}
        </>
      )}
      {fin == null && <div className="absolute inset-y-0 w-1 rounded-full bg-tenue/60" style={{ left: pos(finPago) }} />}
    </div>
  )
}

/** Eje de horas para la tira grande. */
export function EjeHoras({ escala }: { escala: Escala }) {
  const marcas: number[] = []
  for (let m = escala.desde; m <= escala.hasta; m += 60) marcas.push(m)
  const total = escala.hasta - escala.desde
  return (
    <div className="relative h-4 text-[10px] text-tenue numeros">
      {marcas.map((m) => (
        <span key={m} className="absolute -translate-x-1/2" style={{ left: `${((m - escala.desde) / total) * 100}%` }}>
          {hhmm(m).slice(0, 2)}
        </span>
      ))}
    </div>
  )
}
