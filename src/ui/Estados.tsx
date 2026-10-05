import { Loader2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export function Cargando({ texto = 'Cargando…', className }: { texto?: string; className?: string }) {
  return (
    <div className={cn('flex items-center justify-center gap-2 p-8 text-sm text-suave', className)}>
      <Loader2 className="size-4 animate-spin text-magenta" />
      {texto}
    </div>
  )
}

export function Vacio({ icono, titulo, children, className }: { icono?: ReactNode; titulo: string; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 p-8 text-center', className)}>
      {icono && <div className="mb-1 text-tenue">{icono}</div>}
      <div className="font-display text-sm font-semibold">{titulo}</div>
      {children && <div className="max-w-sm text-xs text-suave">{children}</div>}
    </div>
  )
}

export function MensajeError({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-rojo/30 bg-rojo/10 px-3 py-2 text-sm text-rojo">{children}</div>
}
