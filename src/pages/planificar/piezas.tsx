/**
 * Piezas chicas de la pantalla Planificar: control segmentado, barras de carga y de tiempo, teclas.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

export function Segmentado<T extends string | number>({
  valor,
  opciones,
  alCambiar,
  className,
  tamano = 'sm',
}: {
  valor: T
  opciones: { valor: T; texto: ReactNode; titulo?: string }[]
  alCambiar: (v: T) => void
  className?: string
  tamano?: 'xs' | 'sm'
}) {
  return (
    <div className={cn('inline-flex rounded-lg border border-borde bg-superficie-2/60 p-0.5', className)} role="radiogroup">
      {opciones.map((o) => (
        <button
          key={String(o.valor)}
          type="button"
          role="radio"
          aria-checked={o.valor === valor}
          title={o.titulo}
          onClick={() => alCambiar(o.valor)}
          className={cn(
            'rounded-md font-medium whitespace-nowrap transition',
            tamano === 'xs' ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs',
            o.valor === valor ? 'bg-superficie text-texto shadow-sm' : 'text-tenue hover:text-texto',
          )}
        >
          {o.texto}
        </button>
      ))}
    </div>
  )
}

/** Barra de capacidad: verde hasta el 85 %, naranja hasta el 100 %, roja si se pasa. */
export function BarraCarga({ usado, total, color, className }: { usado: number; total: number | null; color?: string; className?: string }) {
  const pct = total ? Math.min(1, usado / total) : 0
  const pasa = total != null && usado > total + 1e-9
  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-superficie-2', className)}>
      <div
        className={cn('h-full rounded-full transition-[width] duration-300', pasa ? 'bg-rojo' : pct > 0.85 ? 'bg-naranja' : '')}
        style={{ width: `${(total ? pct : usado > 0 ? 1 : 0) * 100}%`, background: pasa || pct > 0.85 ? undefined : (color ?? 'var(--color-verde)') }}
      />
    </div>
  )
}

/**
 * Barra del tiempo pago: las horas pagas son la barra completa; lo productivo va en el color del
 * camión, el resto del tiempo pago en tenue y la extra en rojo, por fuera.
 */
export function BarraTiempo({ pagoMin, pagasMin, productivoMin, color }: { pagoMin: number; pagasMin: number; productivoMin: number; color: string }) {
  const extra = Math.max(0, pagoMin - pagasMin)
  const escala = pagasMin + Math.max(extra, 0)
  const ancho = (m: number) => `${(Math.max(0, m) / escala) * 100}%`
  return (
    <div className="relative flex h-2 w-full overflow-hidden rounded-full bg-superficie-2">
      <div className="h-full transition-[width] duration-300" style={{ width: ancho(Math.min(productivoMin, pagoMin)), background: color }} />
      <div className="h-full bg-tenue/35 transition-[width] duration-300" style={{ width: ancho(Math.min(pagoMin, pagasMin) - Math.min(productivoMin, pagoMin)) }} />
      {extra > 0 && <div className="ml-auto h-full bg-rojo transition-[width] duration-300" style={{ width: ancho(extra) }} />}
      {extra > 0 && <div className="absolute top-0 bottom-0 w-px bg-texto/60" style={{ left: ancho(pagasMin) }} />}
    </div>
  )
}

export function Tecla({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn('inline-flex min-w-[1.25rem] items-center justify-center rounded-md border border-borde bg-superficie-2 px-1 font-mono text-[10px] text-suave', className)}>{children}</kbd>
}

/**
 * Estado que se recuerda en este navegador (filtros, pestaña). Si no hay localStorage, anda igual.
 * `alLeer` arregla lo leído (lo que no conviene recordar de una vez para otra).
 */
export function useRecordado<T>(clave: string, inicial: T, alLeer: (v: T) => T = (v) => v): [T, (v: T | ((p: T) => T)) => void] {
  const [valor, setValor] = useState<T>(() => {
    try {
      const g = localStorage.getItem(clave)
      if (!g) return inicial
      const leido = JSON.parse(g) as T
      if (inicial && typeof inicial === 'object' && !Array.isArray(inicial)) return alLeer({ ...inicial, ...leido })
      return typeof leido === typeof inicial ? alLeer(leido) : inicial
    } catch {
      return inicial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(clave, JSON.stringify(valor))
    } catch {
      /* modo privado */
    }
  }, [clave, valor])
  return [valor, setValor]
}

/**
 * Una función estable (misma identidad en cada render) que siempre llama a la última versión de
 * `fn`. Para pasar acciones a listas memorizadas sin que se vuelvan a dibujar en cada clic.
 */
export function useEvento<A extends unknown[], R>(fn: (...a: A) => R): (...a: A) => R {
  const ref = useRef(fn)
  useLayoutEffect(() => {
    ref.current = fn
  })
  return useCallback((...a: A) => ref.current(...a), [])
}
