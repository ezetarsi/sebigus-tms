/**
 * Cómo quedó una parada de una ruta que ya salió (Planificar, panel de la ruta): lo que marcó el operario (entregada,
 * parcial o no, a qué hora, quién recibió, los bultos y los remitos) y las fotos de los remitos firmados, con el visor
 * a pantalla completa. Si se entregó sin la foto del remito, se nota con su motivo.
 *
 * Los datos son livianos (GET /api/vivo/jornadas/:id/entregas) y se vuelven a pedir cuando En vivo avisa que algo
 * cambió en esa jornada (una entrega, una foto que llegó).
 */
import { Camera, CameraOff, CheckCircle2, CircleSlash, Clock, Package, User } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { cn } from '@/lib/cn'
import { useDatos } from '@/lib/useDatos'
import { useVivo } from '@/lib/vivo'
import { numero } from '@/lib/formato'
import { Dialogo } from '@/ui/Dialogo'
import { estaCerrada, fotosDelRemito, fotosQueFaltan, textoMotivo, type EntregaParada } from '@shared/chofer'
import { horaCorta } from '../vivo/ChipCamion'
import { FotosDeLaParada, entregadaSinFoto } from '../vivo/FotosParada'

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

const ESTADO: Record<string, { texto: string; clase: string }> = {
  entregada: { texto: 'Entregada', clase: 'text-verde' },
  parcial: { texto: 'Entrega parcial', clase: 'text-verde' },
  no_entregada: { texto: 'No se entregó', clase: 'text-rojo' },
  en_destino: { texto: 'Está en el lugar', clase: 'text-naranja' },
  en_camino: { texto: 'Va para ahí', clase: 'text-celeste' },
  pendiente: { texto: 'Pendiente', clase: 'text-tenue' },
}

/** La línea chiquita de la fila de la ruta: cómo quedó y sus fotos (tocarla abre el detalle). */
export function LineaEntrega({ e, alAbrir }: { e: EntregaParada; alAbrir: () => void }) {
  if (!estaCerrada(e.estado) && !e.fotos.length) return null
  const est = ESTADO[e.estado] ?? ESTADO.pendiente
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

/** El detalle de la parada, en un diálogo. */
export function DetalleParada({ e, numero: n, alCerrar }: { e: EntregaParada | null; numero: number | null; alCerrar: () => void }) {
  const est = e ? (ESTADO[e.estado] ?? ESTADO.pendiente) : null
  return (
    <Dialogo
      abierto={!!e}
      alCambiar={(v) => !v && alCerrar()}
      titulo={e ? `${n != null ? `${n}. ` : ''}${e.nombre}` : ''}
      descripcion={e?.direccion}
      ancho="max-w-xl"
    >
      {e && est && (
        <div className="space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-superficie-2/60 p-3">
            <Dato icono={e.estado === 'no_entregada' ? <CircleSlash className="size-3.5" /> : <CheckCircle2 className="size-3.5" />} etiqueta="Qué pasó">
              <span className={cn('font-semibold', est.clase)}>{est.texto}</span>
              {e.estado === 'no_entregada' && e.motivo && <span className="text-suave"> · {textoMotivo(e.motivo)}</span>}
            </Dato>
            <Dato icono={<Clock className="size-3.5" />} etiqueta="Hora">
              <span className="numeros">
                {e.llegadaReal ? `llegó ${horaCorta(Date.parse(e.llegadaReal))}` : '—'}
                {e.salidaReal ? ` · cerró ${horaCorta(Date.parse(e.salidaReal))}` : ''}
              </span>
            </Dato>
            <Dato icono={<User className="size-3.5" />} etiqueta="Recibió">
              {e.receptor ?? <span className="text-tenue">—</span>}
            </Dato>
            <Dato icono={<Package className="size-3.5" />} etiqueta="Bultos">
              <span className="numeros">
                {e.bultosEntregados != null && e.estado !== 'no_entregada' ? `${numero(e.bultosEntregados)} de ${numero(e.bultos)}` : numero(e.bultos)}
              </span>
            </Dato>
          </div>
          {e.remitos.length > 0 && (
            <div>
              <div className="mb-1 text-[11px] font-medium tracking-wide text-tenue uppercase">Remitos</div>
              <ul className="flex flex-wrap gap-1.5">
                {e.remitos.map((r) => (
                  <li
                    key={r.id}
                    className={cn('numeros rounded-md border px-2 py-0.5 font-mono text-xs', r.estado === 'no_entregado' ? 'border-rojo/30 bg-rojo/10 text-rojo' : r.estado === 'entregado' ? 'border-verde/30 bg-verde/10' : 'border-borde text-suave')}
                    title={r.estado === 'no_entregado' ? 'No se entregó' : r.estado === 'entregado' ? 'Entregado' : r.estado}
                  >
                    {r.nombre} · {numero(r.bultos)} b.
                  </li>
                ))}
              </ul>
            </div>
          )}
          {e.nota && <div className="rounded-lg border border-borde px-3 py-2 text-xs text-suave">“{e.nota}”</div>}
          <FotosDeLaParada p={e} nombre={e.nombre} />
        </div>
      )}
    </Dialogo>
  )
}

function Dato({ icono, etiqueta, children }: { icono: React.ReactNode; etiqueta: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1 text-[10px] font-medium tracking-wide text-tenue uppercase">
        {icono} {etiqueta}
      </div>
      <div className="mt-0.5 truncate">{children}</div>
    </div>
  )
}
