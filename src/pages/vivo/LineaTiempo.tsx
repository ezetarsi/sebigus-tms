/**
 * Línea de tiempo de una jornada, plan contra real: la banda de las horas pagas (y la extra en rojo),
 * los estados según el GPS (depósito, manejando, cliente, detenido, sin señal…), las paradas según el
 * plan, lo que detectó el GPS en cada una y lo que marcó el chofer con los botones, más la hora de
 * ahora (o la que se está repitiendo). Abajo, el detalle parada por parada, con las fotos de los remitos firmados
 * (miniaturas que abren el visor) y las entregas sin foto con su motivo.
 */
import { AlertTriangle } from 'lucide-react'
import { useState } from 'react'
import { cn } from '@/lib/cn'
import { contraPlan } from '@/lib/formato'
import { duracion, hhmm } from '@shared/tiempo'
import { estaCerrada, minutoDelPlan, textoMotivo, type DetalleJornada, type JornadaVivo } from '@shared/chofer'
import { TEXTO_ESTADO, type EstadoSeguimiento } from '@shared/seguimiento'
import { DetalleParada } from './DetalleParada'
import { FotosEnFila, SinFoto } from './FotosParada'

const COLOR_REAL: Record<string, string> = { entregada: 'bg-verde', parcial: 'bg-verde', no_entregada: 'bg-rojo', en_destino: 'bg-naranja' }

export const COLOR_ESTADO: Record<EstadoSeguimiento, string> = {
  sin_datos: 'bg-superficie-2',
  en_deposito: 'bg-celeste',
  manejando: 'bg-verde',
  en_cliente: 'bg-naranja',
  detenido: 'bg-amarillo',
  sin_senal: 'bg-rojo',
  gps_apagado: 'bg-rojo',
  app_cerrada: 'bg-rojo',
  terminada: 'bg-tenue',
}

/** `ahora`: la hora de ahora o, con `repitiendo`, la que se está repitiendo (la marca sigue a la reproducción). */
export function LineaTiempo({ d, j, ahora, repitiendo = false }: { d: DetalleJornada; j: JornadaVivo; ahora: number; repitiendo?: boolean }) {
  const m = (iso: string | null) => (iso ? minutoDelPlan(d.fecha, iso) : null)
  const mm = (ms: number) => minutoDelPlan(d.fecha, ms)
  const ahoraMin = mm(ahora)
  const finPagas = d.inicioMin + d.pagasMin
  const reales = d.paradas.flatMap((p) => [m(p.llegadaReal), m(p.salidaReal), m(p.llegadaAuto), m(p.salidaAuto)]).filter((x): x is number => x != null)
  const segs = d.segmentos.map((s) => ({ ...s, a: mm(s.desde), b: mm(s.hasta) }))
  const desde = Math.min(d.inicioMin, m(d.inicioReal) ?? d.inicioMin, ...reales, ...segs.map((s) => s.a)) - 15
  const hasta = Math.max(d.plan?.fin ?? 0, j.finProyectado ?? 0, finPagas, m(d.finReal) ?? 0, ...reales, ...segs.map((s) => s.b), d.estado === 'en_curso' ? ahoraMin : 0) + 20
  const x = (min: number) => `${((min - desde) / (hasta - desde)) * 100}%`
  const ancho = (a: number, b: number) => `${(Math.max(b - a, 0.8) / (hasta - desde)) * 100}%`
  const marcas: number[] = []
  const pasoH = hasta - desde > 900 ? 120 : 60
  for (let h = Math.ceil(desde / pasoH) * pasoH; h <= hasta; h += pasoH) marcas.push(h)
  const mostrarAhora = ahoraMin > desde && ahoraMin < hasta && (repitiendo || d.estado === 'en_curso' || d.estado === 'confirmada')
  // La parada abierta en el diálogo (lo que marcó el operario y las fotos de los remitos, en grande).
  const [abierta, setAbierta] = useState<number | null>(null)
  const iAbierta = d.paradas.findIndex((p) => p.id === abierta)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="px-4 pt-2">
        <div className="relative ml-16 h-5 text-[10px] text-tenue">
          {marcas.map((h) => (
            <span key={h} className="numeros absolute -translate-x-1/2" style={{ left: x(h) }}>
              {hhmm(h)}
            </span>
          ))}
        </div>
        <div className="relative">
          <Fila nombre="Pagas">
            <div className="absolute inset-y-1 rounded-md bg-verde/15 ring-1 ring-verde/30 ring-inset" style={{ left: x(d.inicioMin), width: ancho(d.inicioMin, finPagas) }} />
            <div className="absolute inset-y-1 rounded-r-md bg-rojo/15" style={{ left: x(finPagas), width: ancho(finPagas, hasta) }} />
            <span className="absolute top-1/2 -translate-y-1/2 pl-1.5 text-[10px] font-semibold text-verde" style={{ left: x(d.inicioMin) }}>
              {duracion(d.pagasMin)} pagas
            </span>
            <span className="absolute top-1/2 -translate-y-1/2 pl-1.5 text-[10px] font-semibold text-rojo" style={{ left: x(finPagas) }}>
              extra
            </span>
            {j.finProyectado != null && !d.finReal && <Marca min={j.finProyectado} x={x} clase="bg-naranja" titulo={`Fin proyectado ${hhmm(j.finProyectado)}`} />}
            {d.finReal && <Marca min={m(d.finReal)!} x={x} clase="bg-verde" titulo={`Terminó ${hhmm(m(d.finReal)!)}`} />}
          </Fila>
          <Fila nombre="Estados">
            {segs.map((s, i) => (
              <div
                key={i}
                title={`${TEXTO_ESTADO[s.estado]}: ${hhmm(s.a)}–${hhmm(s.b)} (${duracion(s.b - s.a)})`}
                className={cn('absolute inset-y-1.5', COLOR_ESTADO[s.estado], s.estado === 'manejando' && 'opacity-70')}
                style={{ left: x(s.a), width: ancho(s.a, s.b) }}
              />
            ))}
          </Fila>
          <Fila nombre="Plan">
            {d.plan?.vueltas.map((v) => (
              <div key={v.numero} title={`Carga vuelta ${v.numero}`} className="absolute inset-y-2 rounded bg-texto/15" style={{ left: x(v.salida - d.cargaMin), width: ancho(v.salida - d.cargaMin, v.salida) }} />
            ))}
            {d.paradas.map((p, i) =>
              p.etaLlegada != null && p.etaSalida != null ? (
                <div
                  key={p.id}
                  title={`${i + 1}. ${p.nombre}: ${hhmm(p.etaLlegada)}–${hhmm(p.etaSalida)}`}
                  className="absolute inset-y-1 flex items-center justify-center overflow-hidden rounded text-[9px] font-bold text-white/90"
                  style={{ left: x(p.etaLlegada), width: ancho(p.etaLlegada, p.etaSalida), background: j.color, opacity: 0.55 }}
                >
                  {i + 1}
                </div>
              ) : null,
            )}
            {d.plan && <Marca min={d.plan.fin} x={x} clase="bg-texto/60" titulo={`Fin según el plan ${hhmm(d.plan.fin)}`} />}
          </Fila>
          <Fila nombre="GPS">
            {d.paradas.map((p, i) => {
              const a = m(p.llegadaAuto)
              if (a == null) return null
              const b = m(p.salidaAuto) ?? ahoraMin
              return (
                <div
                  key={p.id}
                  title={`${i + 1}. ${p.nombre} (GPS): ${hhmm(a)}–${hhmm(b)} · ${Math.round(b - a)} min`}
                  className={cn('absolute inset-y-1 flex items-center justify-center overflow-hidden rounded border text-[9px] font-bold', p.discrepancias.length ? 'border-naranja bg-naranja/25 text-naranja' : 'border-celeste/60 bg-celeste/25 text-celeste')}
                  style={{ left: x(a), width: ancho(a, b) }}
                >
                  {i + 1}
                </div>
              )
            })}
          </Fila>
          <Fila nombre="Botones">
            {d.inicioReal && <Marca min={m(d.inicioReal)!} x={x} clase="bg-celeste" titulo={`Inició ${hhmm(m(d.inicioReal)!)}`} />}
            {d.paradas.map((p, i) => {
              const a = m(p.llegadaReal)
              if (a == null) return null
              const b = m(p.salidaReal) ?? (p.estado === 'en_destino' ? ahoraMin : a)
              return (
                <div
                  key={p.id}
                  title={`${i + 1}. ${p.nombre}: ${hhmm(a)}–${hhmm(b)} (${Math.round(b - a)} min)`}
                  className={cn('absolute inset-y-1 flex items-center justify-center overflow-hidden rounded text-[9px] font-bold text-white', COLOR_REAL[p.estado] ?? 'bg-superficie-2')}
                  style={{ left: x(a), width: ancho(a, b) }}
                >
                  {i + 1}
                </div>
              )
            })}
          </Fila>
          {mostrarAhora && (
            <div className="pointer-events-none absolute inset-y-0 right-0 left-16">
              <div className={cn('absolute inset-y-0 w-0.5', repitiendo ? 'bg-magenta' : 'bg-celeste')} style={{ left: x(ahoraMin) }} data-marca={repitiendo ? 'repetir' : 'ahora'}>
                <span className={cn('numeros absolute -top-1 left-1 rounded px-1 text-[9px] font-bold text-white', repitiendo ? 'bg-magenta' : 'bg-celeste')}>{hhmm(ahoraMin)}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="mt-2 min-h-0 flex-1 overflow-auto px-4 pb-3">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-superficie text-[10px] tracking-wide text-tenue uppercase">
            <tr className="text-left">
              <th className="py-1.5 pr-2 font-medium">#</th>
              <th className="py-1.5 pr-2 font-medium">Destino</th>
              <th className="py-1.5 pr-2 text-right font-medium">ETA plan</th>
              <th className="py-1.5 pr-2 text-right font-medium">Llegó (GPS)</th>
              <th className="py-1.5 pr-2 text-right font-medium">Contra el plan</th>
              <th className="py-1.5 pr-2 text-right font-medium">En el cliente</th>
              <th className="min-w-56 py-1.5 pr-2 font-medium">Qué pasó</th>
            </tr>
          </thead>
          <tbody className="numeros divide-y divide-borde">
            {d.paradas.map((p, i) => {
              const a = m(p.llegadaAuto) ?? m(p.llegadaReal)
              const b = m(p.salidaAuto) ?? m(p.salidaReal)
              const delta = a != null && p.etaLlegada != null ? Math.round(a - p.etaLlegada) : null
              return (
                <tr key={p.id} className={cn(j.seguimiento?.fueraDeSecuencia.includes(p.id) && 'bg-celeste/5')}>
                  <td className="py-1.5 pr-2 text-tenue">{i + 1}</td>
                  <td className="max-w-56 truncate py-1.5 pr-2 font-medium" title={p.direccion}>
                    <button onClick={() => setAbierta(p.id)} className="max-w-full truncate text-left hover:text-celeste hover:underline" title={`${p.direccion} · ver lo que marcó y las fotos`}>
                      {p.nombre}
                    </button>
                    {j.seguimiento?.fueraDeSecuencia.includes(p.id) && <span className="ml-1 text-[10px] text-celeste">fuera de secuencia</span>}
                  </td>
                  <td className="py-1.5 pr-2 text-right text-suave">{p.etaLlegada != null ? hhmm(p.etaLlegada) : '—'}</td>
                  <td className="py-1.5 pr-2 text-right">
                    {a != null ? hhmm(a) : '—'}
                    {p.llegadaAuto == null && p.llegadaReal && <span className="ml-0.5 text-[9px] text-tenue">(botón)</span>}
                  </td>
                  <td className={cn('py-1.5 pr-2 text-right font-semibold whitespace-nowrap', delta == null ? 'text-tenue' : delta > 20 ? 'text-rojo' : delta > 5 ? 'text-naranja' : 'text-verde')}>{delta == null ? '' : contraPlan(delta)}</td>
                  <td className="py-1.5 pr-2 text-right text-suave">{a != null && b != null ? `${Math.round(b - a)} min` : a != null ? 'ahí' : ''}</td>
                  <td className="py-1.5 pr-2">
                    <EstadoParada estado={p.estado} />
                    {p.estado === 'no_entregada' && p.motivo && <span className="ml-1.5 text-rojo">{textoMotivo(p.motivo)}</span>}
                    {p.receptor && <span className="ml-1.5 text-suave">· {p.receptor}</span>}
                    {/* Las fotos del remito (y la del lugar), al lado de lo que pasó: tocarlas abre el visor. */}
                    <FotosEnFila p={p} nombre={p.nombre} className="ml-1.5 align-middle" />
                    <SinFoto p={p} conMotivo />
                    {p.discrepancias.map((x) => (
                      <span key={x} className="ml-1.5 inline-flex items-center gap-0.5 text-naranja" title={x}>
                        <AlertTriangle className="size-3" /> {x}
                      </span>
                    ))}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <DetalleParada e={iAbierta >= 0 ? d.paradas[iAbierta] : null} numero={iAbierta >= 0 ? iAbierta + 1 : null} alCerrar={() => setAbierta(null)} />
    </div>
  )
}

function Fila({ nombre, children }: { nombre: string; children: React.ReactNode }) {
  return (
    <div className="flex h-8 items-center">
      <div className="w-16 shrink-0 text-[11px] font-medium text-suave">{nombre}</div>
      <div className="relative h-full flex-1 border-b border-borde/60">{children}</div>
    </div>
  )
}

function Marca({ min, x, clase, titulo }: { min: number; x: (m: number) => string; clase: string; titulo: string }) {
  return <div title={titulo} className={cn('absolute -inset-y-0.5 z-10 w-[3px] rounded-full', clase)} style={{ left: x(min) }} />
}

export function EstadoParada({ estado }: { estado: string }) {
  const e: Record<string, [string, string]> = {
    pendiente: ['Pendiente', 'text-tenue'],
    en_camino: ['En camino', 'text-celeste'],
    en_destino: ['En el lugar', 'text-naranja'],
    entregada: ['Entregada', 'text-verde'],
    parcial: ['Parcial', 'text-verde'],
    no_entregada: ['No entregada', 'text-rojo'],
  }
  const [t, c] = e[estado] ?? [estado, 'text-suave']
  return <span className={cn('font-semibold', c, estaCerrada(estado) && 'font-bold')}>{t}</span>
}
