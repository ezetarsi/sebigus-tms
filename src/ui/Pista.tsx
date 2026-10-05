import * as T from '@radix-ui/react-tooltip'
import type { ReactNode } from 'react'

/** Tooltip. La app ya está envuelta en <T.Provider> (main.tsx). */
export function Pista({ texto, children, lado = 'top' }: { texto: ReactNode; children: ReactNode; lado?: 'top' | 'right' | 'bottom' | 'left' }) {
  return (
    <T.Root delayDuration={250}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content side={lado} sideOffset={6} className="z-50 max-w-xs rounded-lg border border-borde bg-superficie px-2.5 py-1.5 text-xs text-texto shadow-flota">
          {texto}
        </T.Content>
      </T.Portal>
    </T.Root>
  )
}
