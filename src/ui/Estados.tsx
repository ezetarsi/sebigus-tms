import { Loader2, RefreshCw } from 'lucide-react'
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

/** Un error. Con `alReintentar`, un botón para volver a pedir (si no, una carga que falló no tiene salida). */
export function MensajeError({ children, alReintentar }: { children: ReactNode; alReintentar?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-rojo/30 bg-rojo/10 px-3 py-2 text-sm text-rojo">
      <span>{children}</span>
      {alReintentar && (
        <button type="button" onClick={alReintentar} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium hover:bg-rojo/15">
          <RefreshCw className="size-3.5" /> Reintentar
        </button>
      )}
    </div>
  )
}
