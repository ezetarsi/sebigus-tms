/**
 * La tarjeta de la parada que toca: a dónde, qué lleva, cuándo, cómo llegar y los botones de lo
 * que pasó (Llegué → Entregué / No pude).
 */
import { CheckCircle2, ChevronDown, Clock, FileText, MapPin, Navigation, Package, Phone, Store, TriangleAlert, Warehouse, XCircle } from 'lucide-react'
import { useState } from 'react'
import { cn } from '@/lib/cn'
import { hhmm } from '@shared/tiempo'
import { minutoDelPlan, type MiJornada, type ParadaChofer } from '@shared/chofer'
import { BotonGrande, Dato } from './ui'

export const fmtBultos = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1).replace('.', ',')} ${n === 1 ? 'bulto' : 'bultos'}`

export function ventanasTexto(p: ParadaChofer): string | null {
  if (!p.ventanas.length) return null
  return 'Recibe ' + p.ventanas.map((v) => `${hhmm(v.desde)} a ${hhmm(v.hasta)}`).join(' y ')
}

export function enlacesNavegar(lat: number | null, lng: number | null, direccion: string) {
  const conPunto = lat != null && lng != null
  return {
    google: conPunto
      ? `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`
      : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(direccion)}&travelmode=driving`,
    waze: conPunto ? `https://waze.com/ul?ll=${lat},${lng}&navigate=yes` : `https://waze.com/ul?q=${encodeURIComponent(direccion)}&navigate=yes`,
  }
}

export function BotonesNavegar({ lat, lng, direccion, telefono }: { lat: number | null; lng: number | null; direccion: string; telefono?: string | null }) {
  const e = enlacesNavegar(lat, lng, direccion)
  const clase = 'flex h-14 flex-1 items-center justify-center gap-2 rounded-2xl border-2 border-borde bg-superficie text-lg font-bold active:scale-[0.97]'
  return (
    <div className="flex gap-2">
      <a href={e.google} target="_blank" rel="noopener noreferrer" className={clase}>
        <Navigation className="size-5 text-celeste" /> Maps
      </a>
      <a href={e.waze} target="_blank" rel="noopener noreferrer" className={clase}>
        <Navigation className="size-5 text-celeste" /> Waze
      </a>
      {telefono && (
        <a href={`tel:${telefono.replace(/[^\d+]/g, '')}`} className="flex size-14 shrink-0 items-center justify-center rounded-2xl border-2 border-borde bg-superficie active:scale-[0.97]" aria-label="Llamar">
          <Phone className="size-5 text-verde" />
        </a>
      )}
    </div>
  )
}

export function TarjetaParada({
  j,
  p,
  numero,
  total,
  ahora,
  alLlegar,
  alEntregar,
  alNoPude,
  cerca = false,
}: {
  j: MiJornada
  p: ParadaChofer
  numero: number
  total: number
  ahora: number
  alLlegar: () => void
  alEntregar: () => void
  alNoPude: () => void
  /** El GPS dice que está en el cliente (dentro de ~120 m): no hace falta tocar Llegué. */
  cerca?: boolean
}) {
  const [verRemitos, setVerRemitos] = useState(false)
  const enDestino = p.estado === 'en_destino' || cerca
  const atraso = p.etaLlegada != null && !enDestino ? Math.round(minutoDelPlan(j.fecha, ahora) - p.etaLlegada) : 0
  const ventana = ventanasTexto(p)
  const variasVueltas = j.vueltas.length > 1

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-texto px-3 py-1 font-display text-sm font-bold tracking-wide text-fondo">
          PARADA {numero} DE {total}
        </span>
        {variasVueltas && <span className="rounded-full border-2 border-borde px-2.5 py-0.5 text-sm font-semibold text-suave">Vuelta {p.vuelta}</span>}
        {enDestino ? (
          <span className="rounded-full bg-naranja/15 px-3 py-1 text-sm font-bold text-naranja">{p.llegadaReal ? `Estás acá desde las ${horaDe(p.llegadaReal)}` : 'Llegaste'}</span>
        ) : (
          <span className="rounded-full bg-celeste/15 px-3 py-1 text-sm font-bold text-celeste">En camino</span>
        )}
      </div>

      <div>
        <h2 className="font-display text-[1.65rem] leading-tight font-bold">
          {p.destino.esExpreso && <Store className="mr-1.5 mb-1 inline size-6 text-naranja" />}
          {p.destino.nombre}
        </h2>
        <div className="mt-1 flex items-start gap-1.5 text-lg leading-snug text-suave">
          <MapPin className="mt-1 size-5 shrink-0" />
          <span>
            {p.destino.direccion}
            {p.destino.localidad && !p.destino.direccion.toLowerCase().includes(p.destino.localidad.toLowerCase()) ? ` · ${p.destino.localidad}` : ''}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        <Dato icono={<Package className="size-5" />}>
          <b className="numeros text-lg">{fmtBultos(p.bultos)}</b>
        </Dato>
        <Dato icono={<FileText className="size-5" />}>
          {p.remitos.length} {p.remitos.length === 1 ? 'remito' : 'remitos'}
        </Dato>
        {p.etaLlegada != null && (
          <Dato icono={<Clock className="size-5" />}>
            <span className="numeros">
              Llegada {hhmm(p.etaLlegada)}
              {atraso > 10 && <b className="ml-1 text-naranja">(+{atraso} min)</b>}
            </span>
          </Dato>
        )}
      </div>
      {ventana && <div className="rounded-xl bg-amarillo/15 px-3 py-2 text-base font-semibold text-texto">⏰ {ventana}</div>}
      {p.destino.notas && (
        <div className="flex gap-2 rounded-xl bg-naranja/12 px-3 py-2 text-base text-texto">
          <TriangleAlert className="mt-0.5 size-5 shrink-0 text-naranja" />
          {p.destino.notas}
        </div>
      )}

      {p.remitos.length > 0 && (
        <div>
          <button onClick={() => setVerRemitos((v) => !v)} className="flex items-center gap-1 py-1 text-base font-semibold text-celeste">
            <ChevronDown className={cn('size-5 transition-transform', verRemitos && 'rotate-180')} /> {verRemitos ? 'Ocultar remitos' : 'Ver remitos'}
          </button>
          {verRemitos && (
            <ul className="mt-1 divide-y divide-borde rounded-xl border border-borde bg-superficie">
              {p.remitos.map((r) => (
                <li key={r.id} className="flex items-center gap-2 px-3 py-2 text-base">
                  <span className="font-mono font-semibold">{r.nombre}</span>
                  <span className="min-w-0 flex-1 truncate text-suave">{r.cliente}</span>
                  <span className="numeros font-semibold">{fmtBultos(r.bultos)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!enDestino && <BotonesNavegar lat={p.destino.lat} lng={p.destino.lng} direccion={p.destino.direccion} telefono={p.destino.telefono} />}

      <div className="space-y-2 pt-1">
        {enDestino ? (
          <>
            <BotonGrande variante="exito" icono={<CheckCircle2 className="size-7" />} onClick={alEntregar}>
              Entregué
            </BotonGrande>
            <BotonGrande variante="contorno" chico icono={<XCircle className="size-6 text-rojo" />} onClick={alNoPude}>
              No pude entregar
            </BotonGrande>
            {p.destino.telefono && (
              <a href={`tel:${p.destino.telefono.replace(/[^\d+]/g, '')}`} className="flex items-center justify-center gap-2 py-1 text-base font-semibold text-celeste">
                <Phone className="size-4" /> Llamar al cliente
              </a>
            )}
          </>
        ) : (
          <>
            <BotonGrande icono={<MapPin className="size-7" />} onClick={alLlegar}>
              Llegué
            </BotonGrande>
            <button onClick={alNoPude} className="w-full py-2 text-base font-semibold text-suave underline-offset-4 active:underline">
              No puedo llegar / no pude entregar
            </button>
          </>
        )}
      </div>
    </div>
  )
}

/** Tarjeta entre vueltas: hay que volver al depósito a cargar. */
export function TarjetaDeposito({ j, vuelta }: { j: MiJornada; vuelta: number }) {
  return (
    <div className="mb-4 space-y-3 rounded-2xl border-2 border-celeste/40 bg-celeste/10 p-4">
      <div className="flex items-center gap-2 font-display text-xl font-bold">
        <Warehouse className="size-6 text-celeste" /> Volvé al depósito a cargar la vuelta {vuelta}
      </div>
      <div className="text-base text-suave">{j.deposito.nombre}. Cuando salgas cargado, seguí con la próxima parada.</div>
      <BotonesNavegar lat={j.deposito.lat} lng={j.deposito.lng} direccion={j.deposito.direccion} />
    </div>
  )
}

export function horaDe(iso: string): string {
  return new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
}
