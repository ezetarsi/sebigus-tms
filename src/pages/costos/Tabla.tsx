/**
 * Las jornadas del rango: horario, extra, lo que llevaron, lo que costaron y el plan contra lo real.
 * Se ordena por cualquier columna y se filtra (todas, con extra, con datos dudosos).
 */
import { ArrowDown, ArrowUp, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { cn } from '@/lib/cn'
import { duracion, entero, fechaCorta, hhmm, numero, pesos, pesosCorto } from '@/lib/formato'
import { Insignia } from '@/ui/Insignia'
import { Pista } from '@/ui/Pista'
import type { FilaCosto } from '@shared/costos'
import { ChipsAvisos, horas, MarcaFuente, Segmentado } from './comun'
import { escalaDe, Tira } from './Tira'

type Orden = 'fecha' | 'vehiculo' | 'fin' | 'extra' | 'bultos' | 'paradas' | 'total' | 'porBulto' | 'desvio'
export type Filtro = 'todas' | 'extra' | 'dudosas' | 'estimadas'

const VALOR: Record<Orden, (f: FilaCosto) => number | string> = {
  fecha: (f) => `${f.fecha} ${String(f.inicioMin).padStart(4, '0')}`,
  vehiculo: (f) => f.vehiculo,
  fin: (f) => f.finMin ?? -1,
  extra: (f) => f.extra,
  bultos: (f) => f.bultos,
  paradas: (f) => f.paradas,
  total: (f) => f.total,
  porBulto: (f) => (f.bultos > 0 ? f.total / f.bultos : Number.POSITIVE_INFINITY),
  desvio: (f) => f.desvio?.costo ?? 0,
}

export function TablaJornadas({
  filas: todas,
  alAbrir,
  filtro,
  alFiltrar,
  dia = null,
  alQuitarDia,
}: {
  filas: FilaCosto[]
  alAbrir: (id: number) => void
  filtro: Filtro
  alFiltrar: (f: Filtro) => void
  /** Sólo las jornadas de ese día (se elige tocando el gráfico diario). */
  dia?: string | null
  alQuitarDia?: () => void
}) {
  const [orden, setOrden] = useState<{ por: Orden; desc: boolean }>({ por: 'fecha', desc: true })
  const setFiltro = alFiltrar
  const filas = useMemo(() => (dia ? todas.filter((f) => f.fecha === dia) : todas), [todas, dia])
  const escala = useMemo(() => escalaDe(filas), [filas])
  const hayPlan = filas.some((f) => f.plan)

  const visibles = useMemo(() => {
    const fs = filas.filter((f) =>
      filtro === 'extra' ? f.extraPagaMin > 0 : filtro === 'dudosas' ? f.avisos.some((a) => a.nivel === 'dudoso') : filtro === 'estimadas' ? f.avisos.some((a) => a.nivel === 'estimado') : true,
    )
    const k = VALOR[orden.por]
    return [...fs].sort((a, b) => {
      const va = k(a)
      const vb = k(b)
      const c = typeof va === 'string' ? va.localeCompare(vb as string) : va - (vb as number)
      return orden.desc ? -c : c
    })
  }, [filas, filtro, orden])

  const cuenta = (pred: (f: FilaCosto) => boolean) => filas.filter(pred).length
  // Una función (no un componente): así el botón no se vuelve a montar al ordenar y no pierde el foco.
  const th = (por: Orden | null, children: React.ReactNode, className?: string) => (
    <th key={children as string} className={cn('sticky top-0 z-10 bg-superficie px-3 py-2.5 text-xs font-medium text-tenue first:pl-4 last:pr-4', className)}>
      {por ? (
        <button
          type="button"
          className={cn('inline-flex items-center gap-1 hover:text-texto', orden.por === por && 'text-texto')}
          onClick={() => setOrden((o) => ({ por, desc: o.por === por ? !o.desc : por !== 'vehiculo' }))}
        >
          {children}
          {orden.por === por && (orden.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
        </button>
      ) : (
        children
      )}
    </th>
  )

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 pb-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-semibold">
            Jornadas
            {dia && (
              <button
                type="button"
                onClick={alQuitarDia}
                className="inline-flex items-center gap-1 rounded-full bg-celeste/15 px-2 py-0.5 font-sans text-xs font-medium text-celeste hover:bg-celeste/25"
                aria-label="Ver todos los días"
              >
                Sólo el {fechaCorta(dia)}
                <X className="size-3" />
              </button>
            )}
          </h2>
          <p className="text-xs text-suave">Tocá una para ver sus paradas, tiempos, gastos y lo que dijo Odoo.</p>
        </div>
        <Segmentado
          etiqueta="Filtrar jornadas"
          tamano="sm"
          valor={filtro}
          alCambiar={setFiltro}
          opciones={[
            { id: 'todas', etiqueta: `Todas · ${filas.length}` },
            { id: 'extra', etiqueta: `Con extra · ${cuenta((f) => f.extraPagaMin > 0)}` },
            { id: 'dudosas', etiqueta: `Dudosas · ${cuenta((f) => f.avisos.some((a) => a.nivel === 'dudoso'))}` },
            { id: 'estimadas', etiqueta: `Estimadas · ${cuenta((f) => f.avisos.some((a) => a.nivel === 'estimado'))}` },
          ]}
        />
      </div>
      <div className="max-h-[560px] overflow-auto border-t border-borde">
        <table className="w-full min-w-[1080px] border-separate border-spacing-0 text-sm">
          <thead>
            <tr className="text-left">
              {th('fecha', 'Fecha')}
              {th('vehiculo', 'Vehículo')}
              {th('fin', 'Horario', 'w-[220px]')}
              {th('extra', 'Extra', 'text-right')}
              {th('bultos', 'Bultos', 'text-right')}
              {th('paradas', 'Destinos', 'text-right')}
              {th('total', 'Costo', 'text-right')}
              {th('porBulto', '$/bulto', 'text-right')}
              {hayPlan && th('desvio', 'Plan vs real', 'text-right')}
              {th(null, 'Datos')}
            </tr>
          </thead>
          <tbody>
            {visibles.map((f) => (
              <tr key={f.id} onClick={() => alAbrir(f.id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && alAbrir(f.id)} tabIndex={0} className="group cursor-pointer outline-none">
                <Td className="pl-4 whitespace-nowrap">
                  <div className="font-medium">{fechaCorta(f.fecha)}</div>
                  <div className="text-[11px] text-tenue">{f.citacion ?? 'TMS'}</div>
                </Td>
                <Td>
                  <div className="flex items-center gap-2">
                    <span className="size-2.5 shrink-0 rounded-full" style={{ background: f.color }} />
                    <div className="min-w-0">
                      <div className="truncate font-medium">{f.vehiculo}</div>
                      <div className="truncate text-[11px] text-tenue">
                        {f.transportista}
                        {f.area !== 'pg' && <span className="ml-1 uppercase">· {f.area}</span>}
                      </div>
                    </div>
                  </div>
                </Td>
                <Td>
                  <div className="mb-1 flex justify-between text-[11px] text-suave numeros">
                    <span>{hhmm(f.inicioMin)}</span>
                    <span>
                      {f.finMin != null ? (
                        <MarcaFuente fuente={f.finFuente}>{hhmm(f.finMin)}</MarcaFuente>
                      ) : (
                        <Pista texto="Odoo no tiene la hora real de llegada (14:00 es la de por defecto).">
                          <span className="text-tenue">sin fin</span>
                        </Pista>
                      )}
                    </span>
                  </div>
                  <Tira f={f} escala={escala} />
                </Td>
                <Td className="text-right numeros">
                  {f.extraPagaMin > 0 ? (
                    <>
                      <div className="font-medium text-naranja">
                        <MarcaFuente fuente={f.extraFuente}>{pesosCorto(f.extra)}</MarcaFuente>
                      </div>
                      <div className="text-[11px] text-tenue">
                        {horas(f.extraPagaMin, 0)} · trab. {duracion(f.extraMin)}
                      </div>
                    </>
                  ) : (
                    <span className="text-tenue">—</span>
                  )}
                </Td>
                <Td className="text-right numeros">
                  <div>{numero(f.bultos)}</div>
                  <div className="text-[11px] text-tenue">{f.remitos} rem.</div>
                </Td>
                <Td className="text-right numeros">
                  <div>{entero(f.paradas)}</div>
                  <div className="text-[11px] text-tenue">{f.vueltas > 1 ? `${f.vueltas} vueltas` : '1 vuelta'}</div>
                </Td>
                <Td className="text-right font-medium numeros">
                  <MarcaFuente fuente={f.servicioFuente === 'real' && f.extraFuente === 'estimado' ? 'estimado' : f.servicioFuente}>{pesos(f.total)}</MarcaFuente>
                </Td>
                <Td className="text-right numeros">{f.bultos > 0 ? pesos(f.total / f.bultos) : <span className="text-tenue">—</span>}</Td>
                {hayPlan && (
                  <Td className="text-right numeros">
                    {f.desvio ? (
                      <Insignia tono={Math.abs(f.desvio.costo) < 1000 ? 'verde' : f.desvio.costo > 0 ? 'rojo' : 'verde'}>
                        {f.desvio.costo > 0 ? '+' : ''}
                        {pesosCorto(f.desvio.costo)}
                        {f.desvio.finMin != null && ` · ${f.desvio.finMin > 0 ? '+' : ''}${Math.round(f.desvio.finMin)} min`}
                      </Insignia>
                    ) : f.plan ? (
                      <span className="text-[11px] text-tenue">plan {pesosCorto(f.plan.costo)}</span>
                    ) : (
                      <span className="text-tenue">—</span>
                    )}
                  </Td>
                )}
                <Td className="pr-4">
                  <ChipsAvisos avisos={f.avisos} />
                </Td>
              </tr>
            ))}
            {!visibles.length && (
              <tr>
                <td colSpan={10} className="px-4 py-10 text-center text-sm text-suave">
                  No hay jornadas con ese filtro.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Td({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={cn('border-b border-borde/60 px-3 py-2.5 align-middle transition-colors group-hover:bg-superficie-2/60 group-focus-visible:bg-superficie-2/80', className)}>{children}</td>
}
