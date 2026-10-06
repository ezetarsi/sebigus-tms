/**
 * El detalle de una jornada (panel lateral): su día en el tiempo, lo que costó y de dónde sale cada
 * número, sus paradas en el mapa, lo que llevó (hojas de ruta de Odoo o paradas del TMS), sus gastos
 * y lo que se pagó de verdad.
 */
import * as D from '@radix-ui/react-dialog'
import type { FeatureCollection } from 'geojson'
import { Banknote, MapPin, Package, Plus, Trash2, TriangleAlert, Truck, X } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { del, patch, post } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { duracion, fechaCorta, hhmm, numero, pesos } from '@/lib/formato'
import { useDatos } from '@/lib/useDatos'
import { encuadrar, Mapa, useCapa, useFuente, useMapa } from '@/mapa/Mapa'
import { Boton } from '@/ui/Boton'
import { Campo, Etiqueta, Selector } from '@/ui/Campo'
import { Cargando } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { AREAS, type DatosCitacionOdoo, type FilaCosto } from '@shared/costos'
import { deHoraOdoo } from '@shared/tiempo'
import { horas, ListaAvisos, MarcaFuente } from './comun'
import { leerImporte } from './importe'
import { cambiosPagado, formPagado, type Cargado, type FormPagado } from './pagado'
import { EjeHoras, escalaDe, Tira } from './Tira'

type Linea = {
  id: number
  vuelta: number
  direccion: string | null
  tipo: string
  bultosDemandados: number
  bultosPickeados: number
  cancelada: boolean
  remito: string | null
  cliente: string | null
  importe: number | null
}
type Parada = {
  id: number
  vuelta: number
  orden: number
  etaLlegada: number | null
  estado: string
  llegadaReal: string | null
  bultosEntregados: number | null
  destino: { nombre: string; direccion: string; lat: number | null; lng: number | null }
  remitos: { nombre: string; bultos: number; cliente: string }[]
}
type Gasto = { id: number; tipo: string; importe: number; nota: string | null; creado: string; porChofer: boolean }
export type DetalleJornada = {
  fila: FilaCosto | null
  odoo: DatosCitacionOdoo | null
  notas: string | null
  /** Lo que cargó el analista a mano: manda sobre lo que diga Odoo. */
  manuales: string[]
  /** Lo que está guardado de lo que se pagó (de Odoo o del analista), no lo calculado. */
  cargado: Cargado
  finModo: 'ultima_entrega' | 'deposito'
  hojas: { id: number; nombre: string; ayudantes: number; observaciones: string | null; lineas: Linea[] }[]
  paradas: Parada[]
  gastos: Gasto[]
  deposito: { nombre: string; lat: number; lng: number } | null
}

/** Una hora como la guarda Odoo (15.75) como se lee (15:45). */
const horaOdoo = (h: number | null) => {
  const m = deHoraOdoo(h)
  return m != null ? hhmm(m) : '—'
}

const TIPOS_GASTO = { peaje: 'Peaje', combustible: 'Combustible', uber: 'Uber del operario', estacionamiento: 'Estacionamiento', otro: 'Otro' } as const
const TIPO_LINEA: Record<string, string> = { delivery: 'Entrega', pickup: 'Retiro', samples: 'Muestras' }
const COLOR_VUELTA = ['#df1484', '#00a8e2', '#f08a01', '#41ab34', '#8b5cf6']
const COLOR_DUDOSO = '#f08a01'

export function PanelJornada({ id, alCerrar, alCambiar }: { id: number | null; alCerrar: () => void; alCambiar: () => void }) {
  return (
    <D.Root open={id != null} onOpenChange={(v) => !v && alCerrar()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
        <D.Content className="fixed top-0 right-0 bottom-0 z-50 flex w-[min(720px,100vw)] flex-col border-l border-borde bg-fondo shadow-flota outline-none data-[state=open]:animate-[entrar_220ms_ease-out]">
          {id != null && <Contenido id={id} alCerrar={alCerrar} alCambiar={alCambiar} />}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

function Contenido({ id, alCerrar, alCambiar }: { id: number; alCerrar: () => void; alCambiar: () => void }) {
  const { datos, cargando, error, recargar } = useDatos<DetalleJornada>(`/api/costos/jornadas/${id}`)
  const cambio = () => {
    void recargar()
    alCambiar()
  }
  if (!datos?.fila) {
    return (
      <>
        <D.Title className="sr-only">Jornada</D.Title>
        <D.Description className="sr-only">Detalle de la jornada</D.Description>
        {cargando ? <Cargando className="h-full" /> : <div className="p-6 text-sm text-rojo">{error ?? 'No encontré la jornada.'}</div>}
      </>
    )
  }
  const f = datos.fila
  return (
    <>
      <div className="flex items-start justify-between gap-4 border-b border-borde p-5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl" style={{ background: `${f.color}26`, color: f.color }}>
            <Truck className="size-5" />
          </div>
          <div className="min-w-0">
            <D.Title className="truncate font-display text-lg font-semibold">
              {f.vehiculo}
              {f.patente && <span className="ml-2 text-sm font-normal text-tenue">{f.patente}</span>}
            </D.Title>
            <D.Description className="truncate text-sm text-suave">
              {fechaCorta(f.fecha)} · {f.transportista} · {AREAS[f.area]}
            </D.Description>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Insignia tono={f.origen === 'odoo' ? 'celeste' : 'magenta'}>{f.origen === 'odoo' ? `Odoo · ${f.citacion}` : 'Planificada en el TMS'}</Insignia>
          <D.Close className="rounded-lg p-1.5 text-tenue hover:bg-superficie-2 hover:text-texto" aria-label="Cerrar" onClick={alCerrar}>
            <X className="size-4" />
          </D.Close>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-auto p-5">
        <ListaAvisos avisos={f.avisos} />
        <SuDia f={f} odoo={datos.odoo} />
        <Plata f={f} />
        <MapaJornada d={datos} />
        {datos.hojas.length > 0 && <Hojas hojas={datos.hojas} />}
        {datos.paradas.length > 0 && <Paradas paradas={datos.paradas} />}
        <Gastos id={id} gastos={datos.gastos} alCambiar={cambio} />
        <LoPagado f={f} odoo={datos.odoo} notas={datos.notas} manuales={datos.manuales ?? []} cargado={datos.cargado} alCambiar={cambio} />
      </div>
    </>
  )
}

function Seccion({ titulo, icono, children, derecha }: { titulo: string; icono?: ReactNode; children: ReactNode; derecha?: ReactNode }) {
  return (
    <section className="rounded-xl2 border border-borde bg-superficie p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
          {icono}
          {titulo}
        </h3>
        {derecha}
      </div>
      {children}
    </section>
  )
}

function Dato({ etiqueta, children, tono }: { etiqueta: string; children: ReactNode; tono?: string }) {
  return (
    <div>
      <div className="text-[11px] text-tenue">{etiqueta}</div>
      <div className={cn('font-display text-base font-semibold numeros', tono)}>{children}</div>
    </div>
  )
}

function SuDia({ f, odoo }: { f: FilaCosto; odoo: DatosCitacionOdoo | null }) {
  const escala = escalaDe([f])
  return (
    <Seccion titulo="Su día">
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Dato etiqueta="Citado">{hhmm(f.inicioMin)}</Dato>
        <Dato etiqueta={f.origen === 'odoo' ? 'Llegó al depósito' : 'Se liberó'}>
          {f.finMin != null ? <MarcaFuente fuente={f.finFuente}>{hhmm(f.finMin)}</MarcaFuente> : <span className="text-tenue">sin dato</span>}
        </Dato>
        <Dato etiqueta="Tiempo pago">{f.pagoMin != null ? duracion(Math.max(f.pagoMin, f.pagasMin)) : duracion(f.pagasMin)}</Dato>
        <Dato etiqueta="Extra (trabajada → pagada)" tono={f.extraPagaMin > 0 ? 'text-naranja' : undefined}>
          {f.extraMin > 0 || f.extraPagaMin > 0 ? `${duracion(f.extraMin)} → ${horas(f.extraPagaMin, 0)}` : '—'}
        </Dato>
      </div>
      <Tira f={f} escala={escala} grande />
      <EjeHoras escala={escala} />
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-suave">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-4 rounded-full bg-[var(--g-1)]/30" /> Banda paga ({horas(f.pagasMin, 0)})
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-4 rounded-full bg-[var(--g-1)]" /> Trabajado
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-4 rounded-full bg-[var(--g-2)]" /> Extra
        </span>
        {f.regreso?.pagado && (
          <span className="inline-flex items-center gap-1.5">
            <span className="trama-regreso h-2 w-4 rounded-full" /> Regreso al depósito (pagado)
          </span>
        )}
        {f.regreso && !f.regreso.pagado && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-4 rounded-full border border-dashed border-verde" /> Regreso que ya no se paga
          </span>
        )}
      </div>
      <div className="mt-3 rounded-xl bg-superficie-2/70 px-3 py-2 text-xs text-suave">
        {f.regreso ? (
          f.regreso.pagado ? (
            <>
              Volver al depósito le llevó <b className="text-texto">≈ {duracion(f.regreso.min)}</b>
              {f.regreso.rango && f.regreso.rango[0] !== f.regreso.rango[1] && ` (entre ${duracion(f.regreso.rango[0])} y ${duracion(f.regreso.rango[1])}, según cuál fue la última parada)`}
              {f.regreso.fuente === 'estimado' && ', estimado con el mapa vial'}: se pagó ≈ <b className="text-texto">{pesos(f.ahorro.valorRegreso)}</b> del servicio sólo para volver.
              {f.ahorro.extra > 0 ? (
                <>
                  {' '}
                  Terminando en la última entrega se evitaban <b className="text-verde">{pesos(f.ahorro.extra)}</b> de extra (menos {pesos(f.ahorro.uber)} del Uber del operario).
                </>
              ) : (
                ' No le hubiera cambiado la extra.'
              )}
            </>
          ) : (
            <>
              Se libera en la última entrega: el regreso (≈ {duracion(f.regreso.min)}) ya no se paga
              {f.ahorro.extra > 0 && (
                <>
                  {' '}
                  y se evitan <b className="text-verde">{pesos(f.ahorro.extra)}</b> de extra
                </>
              )}
              . El Uber del operario cuesta {pesos(f.ahorro.uber)}.
            </>
          )
        ) : (
          <>Regreso al depósito: {f.regresoSinDato ?? 'sin dato'}</>
        )}
      </div>
      {odoo && (
        <div className="mt-3 text-[11px] text-tenue numeros">
          En Odoo: citación {horaOdoo(odoo.horaCitacion)} · llegada {horaOdoo(odoo.horaLlegada)} · horas extra {odoo.horasExtra != null ? duracion(deHoraOdoo(odoo.horasExtra)!) : '—'} · servicio{' '}
          {pesos(odoo.importeServicio)} · extra {pesos(odoo.importeExtra)} · peajes {pesos(odoo.importePeajes)}
          {odoo.observaciones && ` · "${odoo.observaciones}"`}
        </div>
      )}
    </Seccion>
  )
}

function Plata({ f }: { f: FilaCosto }) {
  const filas: [string, number, ReactNode?][] = [
    ['Servicio', f.servicio, f.servicioFuente !== 'real' ? <MarcaFuente fuente={f.servicioFuente} /> : null],
    ['Horas extra', f.extra, f.extraFuente !== 'real' ? <MarcaFuente fuente={f.extraFuente} /> : null],
    ['Peajes', f.peajes],
    ['Otros gastos', f.otros],
    ['Uber del operario', f.regresoOperario],
  ]
  return (
    <Seccion titulo="Lo que costó" icono={<Banknote className="size-4 text-magenta" />}>
      <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <table className="w-full text-sm">
          <tbody>
            {filas
              .filter(([, v], i) => i < 2 || v > 0)
              .map(([n, v, marca]) => (
                <tr key={n} className="border-b border-borde/60">
                  <td className="py-1.5 text-suave">
                    {n} {marca}
                  </td>
                  <td className="py-1.5 text-right numeros">{pesos(v)}</td>
                </tr>
              ))}
            <tr>
              <td className="pt-2 font-semibold">Total</td>
              <td className="pt-2 text-right font-display text-lg font-semibold numeros">{pesos(f.total)}</td>
            </tr>
          </tbody>
        </table>
        <div className="grid grid-cols-3 gap-3 sm:w-64 sm:grid-cols-1">
          <Dato etiqueta={`Por bulto (${numero(f.bultos)})`}>{f.bultos > 0 ? pesos(f.total / f.bultos) : '—'}</Dato>
          <Dato etiqueta={`Por destino (${f.paradas})`}>{f.paradas > 0 ? pesos(f.total / f.paradas) : '—'}</Dato>
          <Dato etiqueta={`Por remito (${f.remitos})`}>{f.remitos > 0 ? pesos(f.total / f.remitos) : '—'}</Dato>
        </div>
      </div>
      {f.plan && (
        <div className="mt-3 grid grid-cols-3 gap-3 rounded-xl bg-superficie-2/70 p-3 text-xs">
          <div>
            <div className="text-tenue">Plan</div>
            <div className="font-semibold numeros">
              {pesos(f.plan.costo)} · fin {hhmm(f.plan.finMin)}
            </div>
          </div>
          <div>
            <div className="text-tenue">Real</div>
            <div className="font-semibold numeros">
              {pesos(f.total)} · fin {f.finMin != null && f.finFuente === 'real' ? hhmm(f.finMin) : '—'}
            </div>
          </div>
          <div>
            <div className="text-tenue">Desvío</div>
            <div className={cn('font-semibold numeros', f.desvio && f.desvio.costo > 1000 ? 'text-rojo' : 'text-verde')}>
              {f.desvio ? `${f.desvio.costo > 0 ? '+' : ''}${pesos(f.desvio.costo)}${f.desvio.finMin != null ? ` · ${f.desvio.finMin > 0 ? '+' : ''}${Math.round(f.desvio.finMin)} min` : ''}` : 'todavía sin real'}
            </div>
          </div>
        </div>
      )}
      {f.importe != null && f.pctLogistico != null && (
        <div className="mt-3 text-xs text-suave">
          Facturado en sus remitos: {pesos(f.importe)} ({f.remitosConImporte} de {f.remitos}) · costo logístico <b className="text-texto">{(f.pctLogistico * 100).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %</b>
          {f.remitosConImporte < f.remitos && <span className="text-tenue"> (sobre {pesos(f.costoFacturado)}, la parte del costo de esos remitos)</span>}
        </div>
      )}
    </Seccion>
  )
}

type PuntoMapa = { lng: number; lat: number; vuelta: number; orden?: number; nombre: string; dudoso?: boolean }

function CapasMapa({ puntos, deposito }: { puntos: PuntoMapa[]; deposito: { lat: number; lng: number } | null }) {
  const { mapa } = useMapa()
  const fc = useMemo<FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: [
        ...puntos.map((p) => ({
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] },
          // Una parada que parece mal ubicada va hueca y en naranja: se ve dónde cayó, sin confundirla con las demás.
          properties: { color: p.dudoso ? COLOR_DUDOSO : COLOR_VUELTA[(p.vuelta - 1) % COLOR_VUELTA.length], nombre: p.nombre, deposito: false, dudoso: !!p.dudoso },
        })),
        ...(deposito ? [{ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [deposito.lng, deposito.lat] }, properties: { color: '#ffffff', nombre: 'Depósito', deposito: true } }] : []),
      ],
    }),
    [puntos, deposito],
  )
  useFuente('jornada-puntos', fc)
  useCapa({ id: 'jornada-halo', type: 'circle', source: 'jornada-puntos', paint: { 'circle-radius': 14, 'circle-color': ['get', 'color'], 'circle-opacity': 0.18, 'circle-blur': 0.5 } })
  useCapa({
    id: 'jornada-punto',
    type: 'circle',
    source: 'jornada-puntos',
    paint: {
      'circle-radius': ['case', ['get', 'deposito'], 8, ['get', 'dudoso'], 7, 6],
      'circle-color': ['case', ['any', ['get', 'deposito'], ['get', 'dudoso']], '#14161d', ['get', 'color']],
      'circle-stroke-color': ['case', ['get', 'deposito'], '#df1484', ['get', 'dudoso'], COLOR_DUDOSO, '#ffffff'],
      'circle-stroke-width': ['case', ['get', 'deposito'], 3, ['get', 'dudoso'], 2.5, 1.5],
    },
  })
  useEffect(() => {
    if (!mapa) return
    const coords = [...puntos.map((p) => [p.lng, p.lat] as [number, number]), ...(deposito ? [[deposito.lng, deposito.lat] as [number, number]] : [])]
    if (coords.length) encuadrar(mapa, coords, 40)
  }, [mapa, puntos, deposito])
  return null
}

function MapaJornada({ d }: { d: DetalleJornada }) {
  const puntos = useMemo<PuntoMapa[]>(() => {
    if (d.paradas.length)
      return d.paradas.filter((p) => p.destino.lat != null).map((p) => ({ lat: p.destino.lat!, lng: p.destino.lng!, vuelta: p.vuelta, orden: p.orden, nombre: p.destino.nombre }))
    return (d.odoo?.regreso?.paradas ?? []).map((p) => ({ ...p, nombre: p.direccion }))
  }, [d])
  const vueltas = [...new Set(puntos.map((p) => p.vuelta))].sort()
  const dudosas = puntos.filter((p) => p.dudoso)
  const total = d.paradas.length || new Set(d.hojas.flatMap((h) => h.lineas.map((l) => `${l.vuelta}|${(l.direccion ?? '').toLowerCase()}`))).size
  return (
    <Seccion
      titulo="Dónde fue"
      icono={<MapPin className="size-4 text-celeste" />}
      derecha={
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-suave">
          {vueltas.map((v) => (
            <span key={v} className="inline-flex items-center gap-1">
              <span className="size-2 rounded-full" style={{ background: COLOR_VUELTA[(v - 1) % COLOR_VUELTA.length] }} /> Vuelta {v}
            </span>
          ))}
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full border-2 border-magenta" /> Depósito
          </span>
          {dudosas.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-full border-2 border-naranja" /> Ubicación dudosa
            </span>
          )}
        </div>
      }
    >
      {puntos.length ? (
        <div className="h-64 overflow-hidden rounded-xl border border-borde">
          <Mapa zoom={11}>
            <CapasMapa puntos={puntos} deposito={d.deposito} />
          </Mapa>
        </div>
      ) : (
        <div className="rounded-xl bg-superficie-2/70 px-3 py-6 text-center text-xs text-suave">Todavía no están ubicadas en el mapa las paradas de esta jornada.</div>
      )}
      {puntos.length > 0 && puntos.length < total && <p className="mt-2 text-[11px] text-tenue">Ubicadas {puntos.length} de {total} paradas.</p>}
      {dudosas.length > 0 && (
        <div className="mt-2 flex items-start gap-2 rounded-xl border border-naranja/30 bg-naranja/10 px-3 py-2 text-[11px] text-suave">
          <TriangleAlert className="mt-px size-3.5 shrink-0 text-naranja" />
          {dudosas.length === 1 ? (
            <span>
              Parece mal ubicada <b className="text-texto">{dudosas[0].nombre}</b>: el mapa dudó al ubicarla (hay más de una calle con ese nombre, por ejemplo) y el punto que
              eligió queda muy lejos del recorrido de su vuelta. No cuenta para el regreso estimado. Si la corregís (o la confirmás) a mano en Destinos, se recalcula.
            </span>
          ) : (
            <span>
              Parecen mal ubicadas <b className="text-texto">{dudosas.map((p) => p.nombre).join(', ')}</b>: el mapa dudó al ubicarlas (hay más de una calle con ese nombre, por
              ejemplo) y los puntos que eligió quedan muy lejos del recorrido de su vuelta. No cuentan para el regreso estimado. Si las corregís (o las confirmás) a mano en
              Destinos, se recalcula.
            </span>
          )}
        </div>
      )}
    </Seccion>
  )
}

function Hojas({ hojas }: { hojas: DetalleJornada['hojas'] }) {
  const lineas = hojas.flatMap((h) => h.lineas.map((l) => ({ ...l, hoja: h.nombre })))
  const vueltas = [...new Set(lineas.map((l) => l.vuelta))].sort()
  return (
    <Seccion
      titulo="Lo que llevó (hoja de ruta de Odoo)"
      icono={<Package className="size-4 text-verde" />}
      derecha={
        <span className="text-[11px] text-tenue">
          {hojas.map((h) => h.nombre).join(', ')}
          {hojas[0]?.ayudantes ? ` · ${hojas[0].ayudantes} ayudante${hojas[0].ayudantes > 1 ? 's' : ''}` : ''}
        </span>
      }
    >
      <div className="space-y-4">
        {vueltas.map((v) => {
          const ls = lineas.filter((l) => l.vuelta === v)
          return (
            <div key={v}>
              <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold">
                <span className="size-2 rounded-full" style={{ background: COLOR_VUELTA[(v - 1) % COLOR_VUELTA.length] }} />
                Vuelta {v}
                <span className="font-normal text-tenue numeros">
                  · {numero(ls.filter((l) => l.tipo !== 'pickup' && !l.cancelada).reduce((s, l) => s + l.bultosPickeados, 0))} bultos
                </span>
              </div>
              <table className="w-full text-xs">
                <tbody>
                  {ls.map((l) => (
                    <tr key={l.id} className={cn('border-b border-borde/50', l.cancelada && 'text-tenue line-through')}>
                      <td className="py-1.5 pr-2">
                        <div className="text-texto">{l.direccion ?? '—'}</div>
                        <div className="text-tenue">{[l.cliente, l.remito].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td className="py-1.5 pr-2 whitespace-nowrap">
                        {l.tipo !== 'delivery' && <Insignia tono={l.tipo === 'pickup' ? 'naranja' : 'neutro'}>{TIPO_LINEA[l.tipo] ?? l.tipo}</Insignia>}
                      </td>
                      <td className="py-1.5 text-right whitespace-nowrap numeros" title="pickeados / demandados">
                        {numero(l.bultosPickeados)} <span className="text-tenue">/ {numero(l.bultosDemandados)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        })}
      </div>
    </Seccion>
  )
}

function Paradas({ paradas }: { paradas: Parada[] }) {
  return (
    <Seccion titulo="Paradas" icono={<MapPin className="size-4 text-magenta" />}>
      <ol className="space-y-1.5 text-xs">
        {paradas.map((p) => (
          <li key={p.id} className="flex items-start gap-3 rounded-lg px-2 py-1.5 hover:bg-superficie-2/60">
            <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white" style={{ background: COLOR_VUELTA[(p.vuelta - 1) % COLOR_VUELTA.length] }}>
              {p.orden}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{p.destino.nombre}</div>
              <div className="truncate text-tenue">{p.remitos.map((r) => r.nombre).join(', ') || p.destino.direccion}</div>
            </div>
            <div className="text-right whitespace-nowrap numeros">
              <div>ETA {p.etaLlegada != null ? hhmm(p.etaLlegada) : '—'}</div>
              <div className="text-tenue">{p.llegadaReal ? `llegó ${new Date(p.llegadaReal).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}` : p.estado}</div>
            </div>
          </li>
        ))}
      </ol>
    </Seccion>
  )
}

function Gastos({ id, gastos, alCambiar }: { id: number; gastos: Gasto[]; alCambiar: () => void }) {
  const { puedeEditar } = useSesion()
  const [tipo, setTipo] = useState<keyof typeof TIPOS_GASTO>('peaje')
  const [importe, setImporte] = useState('')
  const [nota, setNota] = useState('')
  const [enviando, setEnviando] = useState(false)
  const agregar = async () => {
    const n = leerImporte(importe)
    if (n == null || !(n > 0)) return toast.error('Poné un importe (por ejemplo 3.400).')
    setEnviando(true)
    try {
      await post(`/api/costos/jornadas/${id}/gastos`, { tipo, importe: n, nota: nota || undefined })
      setImporte('')
      setNota('')
      alCambiar()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setEnviando(false)
    }
  }
  const borrar = async (g: Gasto) => {
    try {
      await del(`/api/costos/gastos/${g.id}`)
      alCambiar()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  return (
    <Seccion titulo="Gastos de la jornada" icono={<Banknote className="size-4 text-naranja" />}>
      {gastos.length ? (
        <ul className="mb-3 space-y-1 text-sm">
          {gastos.map((g) => (
            <li key={g.id} className="flex items-center gap-3 rounded-lg px-2 py-1 hover:bg-superficie-2/60">
              <span className="flex-1">
                {TIPOS_GASTO[g.tipo as keyof typeof TIPOS_GASTO] ?? g.tipo}
                {g.nota && <span className="text-tenue"> · {g.nota}</span>}
                {g.porChofer && <Insignia className="ml-2">chofer</Insignia>}
              </span>
              <span className="numeros">{pesos(g.importe)}</span>
              {puedeEditar && (
                <button className="rounded p-1 text-tenue hover:text-rojo" onClick={() => void borrar(g)} aria-label="Borrar gasto">
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-xs text-suave">Sin gastos cargados (peajes, combustible, estacionamiento, el Uber del operario…).</p>
      )}
      {puedeEditar && (
        <div className="grid grid-cols-[150px_120px_1fr_auto] gap-2">
          <Selector value={tipo} onChange={(e) => setTipo(e.target.value as keyof typeof TIPOS_GASTO)} aria-label="Tipo de gasto">
            {Object.entries(TIPOS_GASTO).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Selector>
          <Campo inputMode="decimal" placeholder="$ importe" value={importe} onChange={(e) => setImporte(e.target.value)} aria-label="Importe" />
          <Campo placeholder="Nota (opcional)" value={nota} onChange={(e) => setNota(e.target.value)} aria-label="Nota" />
          <Boton icono={<Plus className="size-4" />} onClick={() => void agregar()} cargando={enviando}>
            Sumar
          </Boton>
        </div>
      )}
    </Seccion>
  )
}

function LoPagado({ f, odoo, notas, manuales, cargado, alCambiar }: { f: FilaCosto; odoo: DatosCitacionOdoo | null; notas: string | null; manuales: string[]; cargado: Cargado; alCambiar: () => void }) {
  const { puedeEditar } = useSesion()
  // Arranca con lo guardado, no con lo calculado (una extra que da $0 va de pista, no como valor): al
  // guardar se manda sólo lo que el analista tocó.
  const inicial = formPagado(cargado, notas)
  const [form, setForm] = useState(inicial)
  const campo = (k: keyof FormPagado) => (e: { target: { value: string } }) => setForm((v) => ({ ...v, [k]: e.target.value }))
  const [guardando, setGuardando] = useState(false)
  if (!puedeEditar) return null
  // Lo que Odoo tiene se corrige en Odoo (se vuelve a leer sola). Lo que cargó el analista a mano es
  // suyo aunque Odoo lo cargue después: lo puede cambiar o vaciar (y vuelve a mandar Odoo).
  const suyo = (k: string) => manuales.includes(k)
  const enOdoo = {
    servicio: odoo?.importeServicio != null && !suyo('costoRealServicio'),
    extra: odoo?.importeExtra != null && !suyo('costoRealExtra'),
    fin: cargado.finDeOdoo,
  }
  const pisaServicio = suyo('costoRealServicio') && odoo?.importeServicio != null
  const pisaExtra = suyo('costoRealExtra') && odoo?.importeExtra != null
  const pisaOdoo =
    pisaServicio && pisaExtra
      ? 'el servicio y la extra los cargaste a mano y mandan sobre lo que dice Odoo; vacialos para volver a lo de Odoo.'
      : pisaServicio
        ? 'el servicio lo cargaste a mano y manda sobre lo que dice Odoo; vacialo para volver a lo de Odoo.'
        : pisaExtra
          ? 'la extra la cargaste a mano y manda sobre lo que dice Odoo; vaciala para volver a lo de Odoo.'
          : null
  const guardar = async () => {
    // Un importe que no se entiende no se manda: llegaría vacío y borraría lo que ya estaba.
    const r = cambiosPagado(inicial, form, enOdoo)
    if ('error' in r) return toast.error(r.error)
    if (!Object.keys(r.cambios).length) return toast.info('No cambiaste nada.')
    setGuardando(true)
    try {
      await patch(`/api/costos/jornadas/${f.id}`, r.cambios)
      toast.success('Guardado')
      alCambiar()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }
  return (
    <Seccion titulo="Lo que se pagó de verdad">
      <p className="mb-3 text-xs text-suave">
        {odoo
          ? 'Completá lo que Odoo no tiene (con la factura del transportista). Lo que ya está en la citación se corrige en Odoo: se vuelve a leer sola.'
          : 'Con la factura del transportista: lo que cargues acá manda sobre lo estimado y lo planificado.'}
        {pisaOdoo && <> Ojo: {pisaOdoo}</>}
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <label>
          <Etiqueta>Servicio</Etiqueta>
          <Campo inputMode="decimal" placeholder={pesos(f.servicio)} value={form.servicio} disabled={enOdoo.servicio} title={enOdoo.servicio ? 'Viene de Odoo' : undefined} onChange={campo('servicio')} />
        </label>
        <label>
          <Etiqueta>Horas extra ($)</Etiqueta>
          <Campo inputMode="decimal" placeholder={pesos(f.extra)} value={form.extra} disabled={enOdoo.extra} title={enOdoo.extra ? 'Viene de Odoo' : undefined} onChange={campo('extra')} />
        </label>
        <label>
          <Etiqueta>Hora de fin</Etiqueta>
          <Campo placeholder="17:45" value={form.fin} disabled={enOdoo.fin} title={enOdoo.fin ? 'Viene de Odoo' : undefined} onChange={campo('fin')} />
        </label>
        <label className="col-span-2 sm:col-span-1">
          <Etiqueta>Nota</Etiqueta>
          <Campo value={form.nota} onChange={campo('nota')} />
        </label>
      </div>
      <motion.div className="mt-3 flex justify-end" initial={false}>
        <Boton variante="primario" onClick={() => void guardar()} cargando={guardando}>
          Guardar
        </Boton>
      </motion.div>
    </Seccion>
  )
}
