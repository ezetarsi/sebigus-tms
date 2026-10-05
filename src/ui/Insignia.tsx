import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

export type Tono = 'neutro' | 'magenta' | 'celeste' | 'verde' | 'naranja' | 'rojo' | 'amarillo'

const TONOS: Record<Tono, string> = {
  neutro: 'bg-superficie-2 text-suave border-borde',
  magenta: 'bg-magenta/15 text-magenta border-magenta/30',
  celeste: 'bg-celeste/15 text-celeste border-celeste/30',
  verde: 'bg-verde/15 text-verde border-verde/30',
  naranja: 'bg-naranja/15 text-naranja border-naranja/30',
  rojo: 'bg-rojo/15 text-rojo border-rojo/30',
  amarillo: 'bg-amarillo/15 text-amarillo border-amarillo/30',
}

export function Insignia({ tono = 'neutro', className, ...resto }: HTMLAttributes<HTMLSpanElement> & { tono?: Tono }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap', TONOS[tono], className)} {...resto} />
}
