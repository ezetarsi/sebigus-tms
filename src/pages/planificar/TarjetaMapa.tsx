/**
 * Tarjeta flotante sobre el mapa con el detalle del destino que está bajo el mouse (o resaltado en
 * una lista): remitos, bultos, ventana y, si está asignado, su camión, número y hora estimada.
 */
import { Clock, Lock, MapPin, Package, Truck } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { JornadaPlan } from '@shared/optimizador/tipos'
import type { DestinoPlan, JornadaDia, PedidoPlan } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { duracion, fechaCorta, hhmm, numero } from '@/lib/formato'
import { useMapa } from '@/mapa/Mapa'
import type { Ubicacion } from './modelo'

export function TarjetaMapa({
  destino,
  ubicacion,
  jornadas,
  planes,
  remitos,
  pista,
  margen,
}: {
  destino: DestinoPlan | undefined
  ubicacion: Ubicacion | undefined
  jornadas: JornadaDia[]
  planes: Map<number, JornadaPlan>
  remitos: PedidoPlan[]
  /** Qué pasa si hace clic ("Clic: sumar a …"). */
  pista: string | null
  /** Lo que tapan los paneles (para no quedar debajo de ellos). */
  margen: { left: number; right: number; top: number; bottom: number }
}) {
  const { mapa } = useMapa()
  const [pos, setPos] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const caja = useRef<HTMLDivElement>(null)
  const [alto, setAlto] = useState(160)
  useLayoutEffect(() => {
    if (caja.current) setAlto(caja.current.offsetHeight)
  })

  useEffect(() => {
    if (!mapa || !destino || destino.lat == null || destino.lng == null) {
      setPos(null)
      return
    }
    const ubicar = () => {
      const p = mapa.project([destino.lng!, destino.lat!])
      const c = mapa.getContainer()
      setPos({ x: p.x, y: p.y, w: c.clientWidth, h: c.clientHeight })
    }
    ubicar()
    mapa.on('move', ubicar)
    return () => {
      mapa.off('move', ubicar)
    }
  }, [mapa, destino])

  if (!destino || !pos || pos.x < 0 || pos.y < 0 || pos.x > pos.w || pos.y > pos.h) return null
  const j = ubicacion ? jornadas.find((x) => x.id === ubicacion.jornadaId) : undefined
  const pp = j
    ? planes
        .get(j.id)
        ?.vueltas.flatMap((v) => v.paradas)
        .find((p) => Number(p.id) === destino.id)
    : undefined
  // Al costado del punto (a la derecha si entra), centrada en alto y dentro de lo que se ve del mapa.
  const ANCHO = 288
  const derecha = pos.x + 18 + ANCHO <= pos.w - margen.right
  const left = derecha ? pos.x + 18 : Math.max(margen.left, pos.x - 18 - ANCHO)
  const top = Math.min(Math.max(margen.top, pos.y - alto / 2), pos.h - margen.bottom - alto)
  return (
    <div
      ref={caja}
      className="pointer-events-none absolute z-[5] w-72 rounded-xl border border-borde bg-superficie/95 p-3 text-xs shadow-flota backdrop-blur"
      style={{ left, top }}
    >
      <div className="flex items-start gap-2">
        {destino.esExpreso ? <Truck className="mt-0.5 size-3.5 shrink-0 text-celeste" /> : <MapPin className="mt-0.5 size-3.5 shrink-0 text-magenta" />}
        <div className="min-w-0">
          <div className="text-[13px] leading-tight font-semibold">{destino.nombre}</div>
          <div className="text-[11px] text-tenue">{destino.direccion}</div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-suave numeros">
        <span className="inline-flex items-center gap-1">
          <Package className="size-3" /> {numero(destino.bultos)} bultos · {destino.remitos} remito{destino.remitos === 1 ? '' : 's'}
        </span>
        <span className="inline-flex items-center gap-1">
          <Clock className="size-3" /> atención {duracion(destino.atencionMin)}
        </span>
        {destino.ventanas.length > 0 && <span className="text-celeste">recibe {destino.ventanas.map((v) => `${hhmm(v.desde)}–${hhmm(v.hasta)}`).join(' / ')}</span>}
      </div>
      {remitos.length > 0 && (
        <div className="mt-1.5 space-y-0.5 text-[11px] text-tenue">
          {remitos.slice(0, 4).map((r) => (
            <div key={r.id} className="truncate">
              <b className="font-medium text-suave">{r.nombre}</b> · {r.clienteNombre} · {numero(r.bultos)} b.
              {r.noEntregado && (
                <span className="text-rojo">
                  {' '}
                  · no se entregó{r.noEntregado.fecha ? ` el ${fechaCorta(r.noEntregado.fecha)}` : ''}
                  {r.noEntregado.motivo ? ` (${r.noEntregado.motivo.replace(/_/g, ' ')})` : ''}
                </span>
              )}
            </div>
          ))}
          {remitos.length > 4 && <div>y {remitos.length - 4} más…</div>}
        </div>
      )}
      {j && ubicacion && (
        <div className="mt-2 flex items-center gap-2 rounded-lg px-2 py-1.5" style={{ background: `${j.color}1f` }}>
          <span className="flex size-5 items-center justify-center rounded-full text-[10px] font-bold text-white" style={{ background: j.color }}>
            {ubicacion.numero}
          </span>
          <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{j.vehiculo.nombre}</span>
          {ubicacion.item.fija && <Lock className="size-3 text-tenue" />}
          {pp && (
            <span className={cn('text-[11px] font-semibold numeros', pp.fueraDeVentana && 'text-rojo')}>
              {hhmm(pp.inicio)}
              {pp.esperaMin > 0.5 && <span className="font-normal text-amarillo"> (espera {duracion(pp.esperaMin)})</span>}
            </span>
          )}
        </div>
      )}
      {pista && <div className="mt-2 text-[10px] text-tenue">{pista}</div>}
    </div>
  )
}
