/**
 * Las fotos de una parada para logística (el detalle del camión en En vivo y el de la parada en Planificar): las del
 * remito firmado (miniaturas que abren el visor a pantalla completa), la del lugar si no se pudo entregar, las que
 * todavía están llegando (el teléfono se quedó sin señal) y "Entregado sin foto del remito: <motivo>".
 */
import { CameraOff, CloudUpload } from 'lucide-react'
import { useState } from 'react'
import { cn } from '@/lib/cn'
import { Insignia } from '@/ui/Insignia'
import { Miniaturas, VisorFotos, type FotoVisor } from '@/ui/VisorFotos'
import { fotosQueFaltan, textoSinFoto, type FotoParada, type ParadaDetalle } from '@shared/chofer'
import { horaCorta } from './ChipCamion'

type ParadaConFotos = Pick<ParadaDetalle, 'estado' | 'fotos' | 'fotosEsperadas' | 'sinFoto'>

/** Las fotos como las muestra el visor: de qué son, de dónde y a qué hora. */
export function paraElVisor(fotos: FotoParada[], nombre: string): FotoVisor[] {
  const remitos = fotos.filter((f) => f.tipo === 'entrega').length
  let n = 0
  return fotos.map((f) => {
    const titulo = f.tipo === 'entrega' ? (remitos > 1 ? `Remito firmado ${++n} de ${remitos}` : 'Remito firmado') : 'Foto del lugar (no se pudo entregar)'
    return { url: f.url, mini: f.mini, titulo, detalle: `${nombre} · ${horaCorta(Date.parse(f.ts))}`, descargar: `${f.url}?descargar=1` }
  })
}

/** ¿Se entregó sin la foto del remito? (Sólo cuenta si se entregó.) */
export const entregadaSinFoto = (p: Pick<ParadaDetalle, 'estado' | 'sinFoto'>) => !!p.sinFoto && (p.estado === 'entregada' || p.estado === 'parcial')

/** "sin foto del remito", con el motivo al pasar el mouse (o escrito, si `conMotivo`). */
export function SinFoto({ p, conMotivo = false }: { p: Pick<ParadaDetalle, 'estado' | 'sinFoto'>; conMotivo?: boolean }) {
  if (!entregadaSinFoto(p)) return null
  return (
    <Insignia tono="naranja" title={`Entregado sin foto del remito: ${textoSinFoto(p.sinFoto)}`} className={cn(conMotivo && 'whitespace-normal')}>
      <CameraOff className="size-3 shrink-0" />
      {conMotivo ? `Entregado sin foto del remito: ${textoSinFoto(p.sinFoto)}` : 'sin foto del remito'}
    </Insignia>
  )
}

/** En una fila de una tabla: unas pocas miniaturas, las que faltan llegar y el "sin foto". */
export function FotosEnFila({ p, nombre }: { p: ParadaConFotos; nombre: string }) {
  const [viendo, setViendo] = useState<number | null>(null)
  const fotos = paraElVisor(p.fotos, nombre)
  const faltan = fotosQueFaltan(p)
  if (!fotos.length && !faltan) return <SinFoto p={p} />
  return (
    <span className="inline-flex items-center gap-1.5">
      {fotos.length > 0 && <Miniaturas fotos={fotos} alAbrir={setViendo} />}
      {faltan > 0 && (
        <span className="inline-flex items-center gap-0.5 text-[10px] text-celeste" title="El teléfono las está subiendo (o se quedó sin señal)">
          <CloudUpload className="size-3" /> {faltan} llegando
        </span>
      )}
      <VisorFotos fotos={fotos} indice={viendo} alCambiar={setViendo} />
    </span>
  )
}

/** En el detalle de una parada: las fotos grandes, por tipo, con lo que falta y el "sin foto". */
export function FotosDeLaParada({ p, nombre }: { p: ParadaConFotos; nombre: string }) {
  const [viendo, setViendo] = useState<number | null>(null)
  const fotos = paraElVisor(p.fotos, nombre)
  const remitos = p.fotos.flatMap((f, i) => (f.tipo === 'entrega' ? [i] : []))
  const lugar = p.fotos.flatMap((f, i) => (f.tipo === 'no_entrega' ? [i] : []))
  const faltan = fotosQueFaltan(p)
  const grilla = (indices: number[]) => (
    <div className="grid grid-cols-4 gap-2">
      {indices.map((i) => (
        <button key={fotos[i].url} onClick={() => setViendo(i)} className="group relative aspect-[3/4] overflow-hidden rounded-xl bg-superficie-2 ring-1 ring-borde transition hover:ring-2 hover:ring-celeste" aria-label={`Ver ${fotos[i].titulo}`}>
          <img src={fotos[i].mini ?? fotos[i].url} alt="" loading="lazy" className="size-full object-cover transition group-hover:scale-105" />
        </button>
      ))}
    </div>
  )
  const entregada = p.estado === 'entregada' || p.estado === 'parcial'
  return (
    <div className="space-y-3" data-fotos-parada>
      {(entregada || remitos.length > 0) && (
        <div>
          <div className="mb-1.5 flex items-center gap-2 text-[11px] font-medium tracking-wide text-tenue uppercase">
            Fotos del remito firmado <span className="numeros text-suave normal-case">({remitos.length}{faltan ? ` de ${remitos.length + faltan}` : ''})</span>
          </div>
          {remitos.length > 0 && grilla(remitos)}
          {faltan > 0 && (
            <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-celeste/10 px-2.5 py-1.5 text-xs text-celeste">
              <CloudUpload className="size-3.5 shrink-0" /> {faltan === 1 ? 'Falta llegar 1 foto' : `Faltan llegar ${faltan} fotos`}: el teléfono las sube cuando tiene señal.
            </div>
          )}
          {entregadaSinFoto(p) && (
            <div className="flex items-start gap-2 rounded-lg bg-naranja/10 px-3 py-2 text-xs font-medium text-naranja">
              <CameraOff className="mt-px size-4 shrink-0" />
              <span>
                Entregado sin foto del remito: <b>{textoSinFoto(p.sinFoto)}</b>
              </span>
            </div>
          )}
          {entregada && !remitos.length && !faltan && !entregadaSinFoto(p) && <div className="text-xs text-suave">Sin fotos.</div>}
        </div>
      )}
      {lugar.length > 0 && (
        <div>
          <div className="mb-1.5 text-[11px] font-medium tracking-wide text-tenue uppercase">Foto del lugar</div>
          {grilla(lugar)}
        </div>
      )}
      <VisorFotos fotos={fotos} indice={viendo} alCambiar={setViendo} />
    </div>
  )
}
