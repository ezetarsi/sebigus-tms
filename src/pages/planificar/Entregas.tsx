/**
 * Cómo quedó cada parada de una ruta que ya salió (Planificar, panel de la ruta): la línea chiquita de cada fila
 * (entregada a qué hora, sus fotos, "sin foto") que abre el detalle de la parada (DetalleParada, el mismo de En vivo).
 *
 * Los datos son livianos (GET /api/vivo/jornadas/:id/entregas) y se vuelven a pedir cuando En vivo avisa que algo
 * cambió en esa jornada (una entrega, una foto que llegó).
 */
import { Camera, CameraOff, CheckCircle2, CircleSlash } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { cn } from '@/lib/cn'
import { useDatos } from '@/lib/useDatos'
import { useVivo } from '@/lib/vivo'
import { estaCerrada, fotosDelRemito, fotosQueFaltan, type EntregaParada } from '@shared/chofer'
import { horaCorta } from '../vivo/ChipCamion'
import { ESTADO_PARADA } from '../vivo/DetalleParada'
import { entregadaSinFoto } from '../vivo/FotosParada'

/** Las entregas de una jornada que ya salió, por destino (null mientras no salió: en borrador no hay nada que ver). */
export function useEntregas(jornadaId: number, activa: boolean): Map<number, EntregaParada> {
  const { datos, recargar } = useDatos<{ paradas: EntregaParada[] }>(activa ? `/api/vivo/jornadas/${jornadaId}/entregas` : null)
  const espera = useRef<ReturnType<typeof setTimeout> | null>(null)
  useVivo(activa ? ['vivo'] : [], (e) => {
    if ((e.tipo !== 'parada' && e.tipo !== 'jornada') || (e.datos as { jornadaId?: number }).jornadaId !== jornadaId) return
    if (espera.current) clearTimeout(espera.current)
    espera.current = setTimeout(() => void recargar(), 600)
  })
  useEffect(() => () => void (espera.current && clearTimeout(espera.current)), [])
  return useMemo(() => new Map((activa ? (datos?.paradas ?? []) : []).map((p) => [p.destinoId, p])), [datos, activa])
}

/** La línea chiquita de la fila de la ruta: cómo quedó y sus fotos (tocarla abre el detalle). */
export function LineaEntrega({ e, alAbrir }: { e: EntregaParada; alAbrir: () => void }) {
  if (!estaCerrada(e.estado) && !e.fotos.length) return null
  const est = ESTADO_PARADA[e.estado] ?? ESTADO_PARADA.pendiente
  const fotos = fotosDelRemito(e.fotos).length
  const faltan = fotosQueFaltan(e)
  return (
    <button
      onClick={(ev) => {
        // La fila centra el mapa en el destino al tocarla: esto abre el detalle, nada más.
        ev.stopPropagation()
        alAbrir()
      }}
      className="mt-0.5 flex max-w-full items-center gap-1.5 rounded-md text-[10.5px] hover:underline"
      title="Ver cómo quedó y las fotos"
      data-linea-entrega={e.id}
    >
      {e.estado === 'no_entregada' ? <CircleSlash className="size-3 shrink-0 text-rojo" /> : <CheckCircle2 className="size-3 shrink-0 text-verde" />}
      <span className={cn('truncate font-medium', est.clase)}>
        {est.texto}
        {e.salidaReal ? ` ${horaCorta(Date.parse(e.salidaReal))}` : ''}
      </span>
      {entregadaSinFoto(e) ? (
        <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-naranja">
          <CameraOff className="size-3" /> sin foto
        </span>
      ) : fotos || faltan ? (
        <span className={cn('numeros inline-flex shrink-0 items-center gap-0.5', faltan ? 'text-celeste' : 'text-suave')}>
          <Camera className="size-3" /> {faltan ? `${fotos}/${fotos + faltan}` : fotos}
        </span>
      ) : null}
    </button>
  )
}
