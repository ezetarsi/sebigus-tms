import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

/** Número grande con su etiqueta (tarjetas de indicadores). */
export function Kpi({
  etiqueta,
  valor,
  detalle,
  tono,
  icono,
  className,
}: {
  etiqueta: ReactNode
  valor: ReactNode
  detalle?: ReactNode
  tono?: 'bueno' | 'malo' | 'alerta'
  icono?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <div className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-tenue uppercase">
        {icono}
        {etiqueta}
      </div>
      <div className={cn('font-display numeros mt-0.5 truncate text-xl font-semibold', tono === 'bueno' && 'text-verde', tono === 'malo' && 'text-rojo', tono === 'alerta' && 'text-naranja')}>
        {valor}
      </div>
      {detalle && <div className="truncate text-xs text-suave">{detalle}</div>}
    </div>
  )
}
