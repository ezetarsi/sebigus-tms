import * as D from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export function Dialogo({
  abierto,
  alCambiar,
  titulo,
  descripcion,
  children,
  pie,
  ancho = 'max-w-lg',
}: {
  abierto: boolean
  alCambiar: (v: boolean) => void
  titulo: ReactNode
  descripcion?: ReactNode
  children: ReactNode
  pie?: ReactNode
  ancho?: string
}) {
  return (
    <D.Root open={abierto} onOpenChange={alCambiar}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm" />
        <D.Content
          className={cn(
            'fixed top-1/2 left-1/2 z-50 max-h-[90vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-xl2 border border-borde bg-superficie p-5 shadow-flota',
            ancho,
          )}
        >
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <D.Title className="font-display text-lg font-semibold">{titulo}</D.Title>
              {descripcion ? <D.Description className="mt-1 text-sm text-suave">{descripcion}</D.Description> : <D.Description className="sr-only">{titulo}</D.Description>}
            </div>
            <D.Close className="rounded-lg p-1 text-tenue hover:bg-superficie-2 hover:text-texto" aria-label="Cerrar">
              <X className="size-4" />
            </D.Close>
          </div>
          {children}
          {pie && <div className="mt-5 flex justify-end gap-2">{pie}</div>}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}
