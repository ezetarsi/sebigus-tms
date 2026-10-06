import * as D from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useSyncExternalStore, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Boton } from './Boton'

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
  children?: ReactNode
  pie?: ReactNode
  ancho?: string
}) {
  return (
    <D.Root open={abierto} onOpenChange={alCambiar}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm" />
        <D.Content
          // El Escape que cierra el diálogo no sigue de largo a la pantalla de abajo (en Planificar cerraba el camión).
          onEscapeKeyDown={(e) => e.stopPropagation()}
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

// ── Confirmar: el reemplazo de window.confirm, con el diálogo de la app ─────────────────────────────

export type PedidoConfirmar = {
  titulo: ReactNode
  descripcion?: ReactNode
  /** El texto del botón que hace la acción ("Sacar", "Volver a borrador"…). */
  aceptar?: string
  cancelar?: string
  /** Botón rojo: la acción saca, borra o corta algo. */
  peligro?: boolean
}

type Pendiente = PedidoConfirmar & { resolver: (si: boolean) => void }
let cola: Pendiente[] = []
const oyentes = new Set<() => void>()
const avisarCola = () => oyentes.forEach((o) => o())

/**
 * Pregunta antes de hacer algo, con el diálogo de la app (no el gris del navegador):
 *   if (!(await confirmar({ titulo: '¿Sacar el camión del plan?', aceptar: 'Sacar', peligro: true }))) return
 * true si la persona aceptó; false si canceló, apretó Escape o cerró el diálogo. Necesita <Confirmaciones /> montado
 * una vez (main.tsx). Si se piden varias a la vez, se hacen de a una.
 */
export function confirmar(pedido: PedidoConfirmar): Promise<boolean> {
  return new Promise((resolver) => {
    cola = [...cola, { ...pedido, resolver }]
    avisarCola()
  })
}

function responder(si: boolean) {
  const [primera, ...resto] = cola
  if (!primera) return
  cola = resto
  avisarCola()
  primera.resolver(si)
}

/** Para los tests: lo que se está preguntando ahora y cómo contestarlo. */
export const _confirmaciones = { actual: () => cola[0] ?? null, responder }

/** Dónde se dibujan las preguntas de confirmar(): una vez, en la raíz de la app. */
export function Confirmaciones() {
  const actual = useSyncExternalStore(
    (o) => {
      oyentes.add(o)
      return () => void oyentes.delete(o)
    },
    () => cola[0] ?? null,
    () => null,
  )
  return (
    <Dialogo
      abierto={!!actual}
      alCambiar={(v) => !v && responder(false)}
      titulo={actual?.titulo ?? ''}
      descripcion={actual?.descripcion}
      ancho="max-w-md"
      pie={
        actual && (
          <>
            {/* El foco arranca en la acción (Enter confirma, Escape cancela); si saca o borra algo, en Cancelar. */}
            <Boton autoFocus={actual.peligro} onClick={() => responder(false)}>
              {actual.cancelar ?? 'Cancelar'}
            </Boton>
            <Boton variante={actual.peligro ? 'peligro' : 'primario'} autoFocus={!actual.peligro} onClick={() => responder(true)}>
              {actual.aceptar ?? 'Sí'}
            </Boton>
          </>
        )
      }
    />
  )
}
