import { forwardRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

const BASE =
  'h-10 w-full rounded-xl border border-borde bg-superficie-2/70 px-3 text-sm text-texto placeholder:text-tenue outline-none transition focus:border-celeste/60 focus:ring-2 focus:ring-celeste/20 disabled:opacity-50'

export const Campo = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icono?: ReactNode }>(function Campo({ className, icono, ...resto }, ref) {
  if (!icono) return <input ref={ref} className={cn(BASE, className)} {...resto} />
  return (
    <div className="relative">
      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-tenue">{icono}</span>
      <input ref={ref} className={cn(BASE, 'pl-9', className)} {...resto} />
    </div>
  )
})

export const Selector = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Selector({ className, ...resto }, ref) {
  return <select ref={ref} className={cn(BASE, 'appearance-none pr-8', className)} {...resto} />
})

export function Etiqueta({ children, ayuda }: { children: ReactNode; ayuda?: ReactNode }) {
  return (
    <span className="mb-1.5 block text-xs font-medium text-suave">
      {children}
      {ayuda && <span className="ml-1 font-normal text-tenue">{ayuda}</span>}
    </span>
  )
}
