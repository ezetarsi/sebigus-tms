/**
 * Piezas de la app del chofer: botones enormes (se usan con una mano, con guantes y al sol) y la
 * hoja que sube desde abajo.
 */
import { AnimatePresence, motion } from 'motion/react'
import { Loader2, X } from 'lucide-react'
import { forwardRef, useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

type Variante = 'primario' | 'exito' | 'peligro' | 'secundario' | 'contorno'

const VARIANTES: Record<Variante, string> = {
  primario: 'bg-magenta text-white shadow-[0_10px_28px_-12px_rgb(223_20_132/0.9)] active:bg-magenta-2',
  exito: 'boton-exito bg-verde text-white shadow-[0_10px_28px_-12px_rgb(65_171_52/0.9)]',
  peligro: 'bg-rojo text-white',
  secundario: 'bg-superficie-2 text-texto border-2 border-borde',
  contorno: 'border-2 border-texto/25 bg-superficie text-texto',
}

export const BotonGrande = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variante?: Variante; icono?: ReactNode; cargando?: boolean; chico?: boolean }
>(function BotonGrande({ variante = 'primario', icono, cargando, chico, className, children, disabled, ...resto }, ref) {
  return (
    <button
      ref={ref}
      disabled={disabled || cargando}
      className={cn(
        'flex w-full items-center justify-center gap-3 rounded-2xl font-display font-bold tracking-tight transition-transform duration-100 select-none active:scale-[0.97] disabled:opacity-45',
        chico ? 'h-14 px-4 text-lg' : 'h-[4.25rem] px-5 text-xl',
        VARIANTES[variante],
        className,
      )}
      {...resto}
    >
      {cargando ? <Loader2 className="size-6 animate-spin" /> : icono}
      {children}
    </button>
  )
})

/** Vibración corta al tocar (confirma sin mirar). */
export function vibrar(ms = 25) {
  try {
    navigator.vibrate?.(ms)
  } catch {
    /* no hay */
  }
}

/** Hoja que sube desde abajo, a casi toda la pantalla. */
export function Hoja({ abierta, alCerrar, titulo, subtitulo, children, pie }: { abierta: boolean; alCerrar: () => void; titulo: ReactNode; subtitulo?: ReactNode; children: ReactNode; pie?: ReactNode }) {
  useEffect(() => {
    if (!abierta) return
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && alCerrar()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [abierta, alCerrar])
  return (
    <AnimatePresence>
      {abierta && (
        <motion.div className="fixed inset-0 z-50 flex flex-col justify-end" initial={{ opacity: 1 }} exit={{ opacity: 1 }}>
          <motion.div className="absolute inset-0 bg-black/55" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={alCerrar} />
          <motion.section
            role="dialog"
            aria-modal="true"
            aria-label={typeof titulo === 'string' ? titulo : undefined}
            className="relative mx-auto flex max-h-[94dvh] w-full max-w-md flex-col rounded-t-[1.75rem] border-t border-borde bg-fondo shadow-flota"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 32, stiffness: 380 }}
          >
            <div className="mx-auto mt-2.5 h-1.5 w-12 rounded-full bg-texto/20" />
            <header className="flex items-start gap-3 px-5 pt-3 pb-3">
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-2xl leading-tight font-bold">{titulo}</h2>
                {subtitulo && <div className="mt-0.5 text-base text-suave">{subtitulo}</div>}
              </div>
              <button onClick={alCerrar} className="-mr-1 flex size-12 shrink-0 items-center justify-center rounded-full bg-superficie-2 text-suave active:scale-95" aria-label="Cerrar">
                <X className="size-6" />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">{children}</div>
            {pie && <footer className="border-t border-borde bg-fondo px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">{pie}</footer>}
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** Etiqueta + valor grande (en tarjetas). */
export function Dato({ icono, children, className }: { icono?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-center gap-2 text-base font-medium text-texto', className)}>
      {icono && <span className="text-suave">{icono}</span>}
      {children}
    </div>
  )
}

/** Campo de texto grande. */
export const CampoGrande = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function CampoGrande({ className, ...resto }, ref) {
  return (
    <input
      ref={ref}
      className={cn(
        'h-14 w-full rounded-2xl border-2 border-borde bg-superficie px-4 text-lg text-texto outline-none placeholder:text-tenue focus:border-celeste',
        className,
      )}
      {...resto}
    />
  )
})

export function Rotulo({ children }: { children: ReactNode }) {
  return <div className="mb-2 text-sm font-semibold tracking-wide text-suave uppercase">{children}</div>
}
