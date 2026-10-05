import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

/** Panel de vidrio (sobre el mapa) o sólido. */
export function Panel({ className, solido, ...resto }: HTMLAttributes<HTMLDivElement> & { solido?: boolean }) {
  return <div className={cn('rounded-xl2 shadow-flota', solido ? 'border border-borde bg-superficie' : 'vidrio', className)} {...resto} />
}
