/**
 * Cómo quedó una parada, en un diálogo (En vivo: el detalle del camión → la parada; Planificar: la ruta de un camión
 * que ya salió → la parada): lo que marcó el operario (entregada, parcial o no, a qué hora, quién recibió, los bultos
 * y los remitos) y las fotos de los remitos firmados, con el visor a pantalla completa. Si se entregó sin la foto del
 * remito, se nota con su motivo.
 */
import { CheckCircle2, CircleSlash, Clock, Package, User } from 'lucide-react'
import { cn } from '@/lib/cn'
import { numero } from '@/lib/formato'
import { Dialogo } from '@/ui/Dialogo'
import { textoMotivo, type EntregaParada } from '@shared/chofer'
import { horaCorta } from './ChipCamion'
import { FotosDeLaParada } from './FotosParada'

/** Lo que hace falta de la parada (el detalle de En vivo y las entregas de Planificar lo tienen). */
export type ParadaVista = Omit<EntregaParada, 'destinoId'>

export const ESTADO_PARADA: Record<string, { texto: string; clase: string }> = {
  entregada: { texto: 'Entregada', clase: 'text-verde' },
  parcial: { texto: 'Entrega parcial', clase: 'text-verde' },
  no_entregada: { texto: 'No se entregó', clase: 'text-rojo' },
  en_destino: { texto: 'Está en el lugar', clase: 'text-naranja' },
  en_camino: { texto: 'Va para ahí', clase: 'text-celeste' },
  pendiente: { texto: 'Pendiente', clase: 'text-tenue' },
}

export function DetalleParada({ e, numero: n, alCerrar }: { e: ParadaVista | null; numero: number | null; alCerrar: () => void }) {
  const est = e ? (ESTADO_PARADA[e.estado] ?? ESTADO_PARADA.pendiente) : null
  return (
    <Dialogo abierto={!!e} alCambiar={(v) => !v && alCerrar()} titulo={e ? `${n != null ? `${n}. ` : ''}${e.nombre}` : ''} descripcion={e?.direccion} ancho="max-w-xl">
      {e && est && (
        <div className="space-y-4 text-sm" data-detalle-parada={e.id}>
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
              <span className="numeros">{e.bultosEntregados != null && e.estado !== 'no_entregada' ? `${numero(e.bultosEntregados)} de ${numero(e.bultos)}` : numero(e.bultos)}</span>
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
