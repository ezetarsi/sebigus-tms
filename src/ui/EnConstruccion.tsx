import { Construction } from 'lucide-react'
import { Vacio } from './Estados'

/** Lugar reservado para una sección que todavía no está. */
export function EnConstruccion({ titulo, children }: { titulo: string; children?: string }) {
  return (
    <div className="flex h-full items-center justify-center">
      <Vacio icono={<Construction className="size-8" />} titulo={titulo}>
        {children ?? 'Esta sección se está construyendo.'}
      </Vacio>
    </div>
  )
}
