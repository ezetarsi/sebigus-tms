/**
 * Línea de tiempo de una jornada, plan contra real: la banda de las horas pagas (y la extra en
 * rojo), las paradas según el plan (ETA) y lo que pasó de verdad (llegada → salida), con la hora de
 * ahora. Abajo, el detalle parada por parada.
 */
import { Camera, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import { duracion, hhmm } from '@shared/tiempo'
import { estaCerrada, minutoDelPlan, textoMotivo, type DetalleJornada, type JornadaVivo } from '@shared/chofer'

const COLOR_REAL: Record<string, string> = { entregada: 'bg-verde', parcial: 'bg-verde', no_entregada: 'bg-rojo', en_destino: 'bg-naranja' }

export function LineaTiempo({ d, j, ahora, alCerrar }: { d: DetalleJornada; j: JornadaVivo; ahora: number; alCerrar: () => void }) {
  const m = (iso: string | null) => (iso ? minutoDelPlan(d.fecha, iso) : null)
  const ahoraMin = minutoDelPlan(d.fecha, ahora)
  const finPagas = d.inicioMin + d.pagasMin
  const reales = d.paradas.flatMap((p) => [m(p.llegadaReal), m(p.salidaReal)]).filter((x): x is number => x != null)
  const desde = Math.min(d.inicioMin, m(d.inicioReal) ?? d.inicioMin, ...reales) - 15
  const hasta = Math.max(d.plan?.fin ?? 0, j.finProyectado ?? 0, finPagas, m(d.finReal) ?? 0, ...reales, d.estado === 'en_curso' ? ahoraMin : 0) + 20
  const x = (min: number) => `${((min - desde) / (hasta - desde)) * 100}%`
  const ancho = (a: number, b: number) => `${(Math.max(b - a, 1.2) / (hasta - desde)) * 100}%`
  const marcas: number[] = []
  for (let h = Math.ceil(desde / 60) * 60; h <= hasta; h += 60) marcas.push(h)
  const enCurso = d.estado === 'en_curso' && ahoraMin > desde && ahoraMin < hasta

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-borde px-4 py-2.5">
        <span className="size-3 rounded-full" style={{ background: j.color }} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-display text-sm font-semibold">
            {j.vehiculo}
            <span className="ml-2 font-sans font-normal text-suave">{j.chofer ?? 'sin nombre'} · plan contra real</span>
          </div>
        </div>
        <Leyenda />
        <button onClick={alCerrar} className="rounded-lg p-1 text-tenue hover:bg-superficie-2 hover:text-texto" aria-label="Cerrar">
          <X className="size-4" />
        </button>
      </div>

      <div className="px-4 pt-3">
        <div className="relative ml-14 h-5 text-[10px] text-tenue">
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
        <Fila nombre="Real">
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
          {d.finReal && <Marca min={m(d.finReal)!} x={x} clase="bg-verde" titulo={`Terminó ${hhmm(m(d.finReal)!)}`} />}
          {!d.finReal && j.finProyectado != null && <Marca min={j.finProyectado} x={x} clase="bg-naranja" titulo={`Fin proyectado ${hhmm(j.finProyectado)}`} punteada />}
        </Fila>
        {enCurso && (
          <div className="pointer-events-none absolute inset-y-0 right-0 left-14">
            <div className="absolute inset-y-0 w-0.5 bg-celeste" style={{ left: x(ahoraMin) }}>
              <span className="numeros absolute -top-1 left-1 rounded bg-celeste px-1 text-[9px] font-bold text-white">{hhmm(ahoraMin)}</span>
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
              <th className="py-1.5 pr-2 text-right font-medium">ETA</th>
              <th className="py-1.5 pr-2 text-right font-medium">Llegó</th>
              <th className="py-1.5 pr-2 text-right font-medium">Δ</th>
              <th className="py-1.5 pr-2 text-right font-medium">Atención</th>
              <th className="py-1.5 pr-2 font-medium">Qué pasó</th>
              <th className="py-1.5 font-medium" />
            </tr>
          </thead>
          <tbody className="numeros divide-y divide-borde">
            {d.paradas.map((p, i) => {
              const a = m(p.llegadaReal)
              const b = m(p.salidaReal)
              const delta = a != null && p.etaLlegada != null ? Math.round(a - p.etaLlegada) : null
              return (
                <tr key={p.id}>
                  <td className="py-1.5 pr-2 text-tenue">{i + 1}</td>
                  <td className="max-w-56 truncate py-1.5 pr-2 font-medium" title={p.direccion}>
                    {p.nombre}
                  </td>
                  <td className="py-1.5 pr-2 text-right text-suave">{p.etaLlegada != null ? hhmm(p.etaLlegada) : '—'}</td>
                  <td className="py-1.5 pr-2 text-right">{a != null ? hhmm(a) : '—'}</td>
                  <td className={cn('py-1.5 pr-2 text-right font-semibold', delta == null ? 'text-tenue' : delta > 20 ? 'text-rojo' : delta > 5 ? 'text-naranja' : 'text-verde')}>
                    {delta == null ? '' : `${delta > 0 ? '+' : ''}${delta}`}
                  </td>
                  <td className="py-1.5 pr-2 text-right text-suave">{a != null && b != null ? `${Math.round(b - a)} min` : ''}</td>
                  <td className="py-1.5 pr-2">
                    <EstadoParada estado={p.estado} />
                    {p.estado === 'no_entregada' && p.motivo && <span className="ml-1.5 text-rojo">{textoMotivo(p.motivo)}</span>}
                    {p.receptor && <span className="ml-1.5 text-suave">· {p.receptor}</span>}
                    {p.estado === 'parcial' && p.bultosEntregados != null && <span className="ml-1.5 text-suave">· {Math.round(p.bultosEntregados)} de {Math.round(p.bultos)} bultos</span>}
                  </td>
                  <td className="py-1.5 text-right">
                    {p.foto && (
                      <a href={p.foto} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-celeste hover:underline">
                        <Camera className="size-3.5" /> foto
                      </a>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Fila({ nombre, children }: { nombre: string; children: React.ReactNode }) {
  return (
    <div className="flex h-9 items-center">
      <div className="w-14 shrink-0 text-[11px] font-medium text-suave">{nombre}</div>
      <div className="relative h-full flex-1 border-b border-borde/60">{children}</div>
    </div>
  )
}

function Marca({ min, x, clase, titulo, punteada }: { min: number; x: (m: number) => string; clase: string; titulo: string; punteada?: boolean }) {
  return <div title={titulo} className={cn('absolute -inset-y-0.5 w-[3px] rounded-full', clase, punteada && 'opacity-80')} style={{ left: x(min) }} />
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

function Leyenda() {
  const i = (c: string, t: string) => (
    <span className="flex items-center gap-1">
      <span className={cn('size-2.5 rounded-sm', c)} />
      {t}
    </span>
  )
  return (
    <div className="hidden items-center gap-3 text-[10px] text-suave lg:flex">
      {i('bg-verde', 'entregada')}
      {i('bg-rojo', 'no entregada')}
      {i('bg-naranja', 'en el lugar')}
      {i('bg-celeste', 'ahora')}
    </div>
  )
}
