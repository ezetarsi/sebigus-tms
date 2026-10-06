/**
 * Si una sección no carga (versión nueva del TMS) o se rompe al dibujarse, en vez de la pantalla en
 * blanco queda un aviso con un botón para recargar. Lo de la versión nueva se recarga solo una vez
 * antes de llegar acá (lib/recarga).
 */
import { RefreshCw, TriangleAlert } from 'lucide-react'
import { Component, type ReactNode } from 'react'
import { Boton } from '@/ui/Boton'

type Props = { children: ReactNode }
type Estado = { error: Error | null }

export class AtajaErrores extends Component<Props, Estado> {
  state: Estado = { error: null }

  static getDerivedStateFromError(error: unknown): Estado {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidCatch(error: unknown) {
    console.error('La pantalla se cortó:', error)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="vidrio max-w-md rounded-xl2 p-6 text-center shadow-flota">
          <TriangleAlert className="mx-auto mb-3 size-8 text-naranja" />
          <div className="font-display text-lg font-semibold">Esta pantalla no se pudo cargar</div>
          <p className="mt-1.5 text-sm text-suave">
            Puede ser que haya una versión nueva del TMS o que se haya cortado la conexión un momento. Recargá la página: lo que ya estaba guardado no se pierde.
          </p>
          <Boton variante="primario" className="mt-4" icono={<RefreshCw className="size-4" />} onClick={() => location.reload()}>
            Recargar
          </Boton>
        </div>
      </div>
    )
  }
}
