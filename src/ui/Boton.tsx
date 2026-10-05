import { Loader2 } from 'lucide-react'
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

type Variante = 'primario' | 'secundario' | 'fantasma' | 'peligro' | 'exito'
type Tamano = 'sm' | 'md' | 'lg' | 'icono'

const VARIANTES: Record<Variante, string> = {
  primario: 'bg-magenta text-white hover:bg-magenta-2 shadow-[0_8px_24px_-10px_rgb(223_20_132/0.8)]',
  secundario: 'bg-superficie-2 text-texto hover:bg-borde border border-borde',
  fantasma: 'text-suave hover:text-texto hover:bg-superficie-2',
  peligro: 'bg-rojo/90 text-white hover:bg-rojo',
  exito: 'bg-verde text-white hover:brightness-110',
}

const TAMANOS: Record<Tamano, string> = {
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-lg',
  md: 'h-10 px-4 text-sm gap-2 rounded-xl',
  lg: 'h-12 px-5 text-base gap-2.5 rounded-xl',
  icono: 'h-9 w-9 rounded-xl justify-center',
}

export type BotonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variante?: Variante
  tamano?: Tamano
  cargando?: boolean
  icono?: ReactNode
}

export const Boton = forwardRef<HTMLButtonElement, BotonProps>(function Boton(
  { variante = 'secundario', tamano = 'md', cargando, icono, className, children, disabled, ...resto },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || cargando}
      className={cn(
        'inline-flex shrink-0 items-center font-medium whitespace-nowrap transition-all duration-150 select-none active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45',
        VARIANTES[variante],
        TAMANOS[tamano],
        className,
      )}
      {...resto}
    >
      {cargando ? <Loader2 className="size-4 animate-spin" /> : icono}
      {children}
    </button>
  )
})
