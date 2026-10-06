/**
 * Hoja de ruta (para el chofer: paradas en orden con dirección, remitos, bultos, ventana y ETA) y
 * hoja de carga (para el depósito: al revés, lo último que se entrega entra primero). Vista previa
 * en un diálogo y, al imprimir, sólo las hojas (siempre en claro, A4).
 */
import { Loader2, Printer } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { HojaJornada } from '@shared/planes/tipos'
import { duracion, entero, fechaCorta, hhmm, numero } from '@/lib/formato'
import { Boton } from '@/ui/Boton'
import { Dialogo } from '@/ui/Dialogo'
import { MensajeError } from '@/ui/Estados'
import { paradasAntesDeCadaVuelta } from './modelo'
import { Qr } from './Qr'
import { pedir } from './usePlan'

const ESTILO_IMPRESION = `
#tms-impresion { display: none; }
@media print {
  @page { size: A4; margin: 11mm 10mm; }
  /* Siempre en claro: con el tema oscuro, Chrome pinta el lienzo (y el margen de cada A4) de negro. */
  :root, :root[data-theme] { color-scheme: light !important; background: #ffffff !important; }
  html, body { background: #ffffff !important; height: auto !important; }
  body > *:not(#tms-impresion) { display: none !important; }
  #tms-impresion { display: block !important; background: #ffffff; }
  .hoja { break-after: page; }
  .hoja:last-child { break-after: auto; }
  .hoja tr { break-inside: avoid; }
  /* El pie no pasa solo a una hoja casi en blanco: se lleva el último renglón con él. */
  .hoja footer { break-inside: avoid; break-before: avoid; page-break-before: avoid; }
  .hoja > div:last-of-type tbody tr:last-child { break-after: avoid; page-break-after: avoid; }
}
`

export function linkChofer(codigo: string): string {
  return `${window.location.origin}/chofer?codigo=${codigo}`
}

export function Hojas({ fecha, jornadaIds, tipo, alCerrar }: { fecha: string; jornadaIds: number[]; tipo: 'ruta' | 'carga'; alCerrar: () => void }) {
  const [hojas, setHojas] = useState<HojaJornada[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [contenedor] = useState(() => {
    const div = document.createElement('div')
    div.id = 'tms-impresion'
    return div
  })

  useEffect(() => {
    document.body.appendChild(contenedor)
    return () => contenedor.remove()
  }, [contenedor])

  const ids = jornadaIds.join(',')
  useEffect(() => {
    let vivo = true
    Promise.all(ids.split(',').map((id) => pedir<HojaJornada>(`/api/planes/${fecha}/jornadas/${id}/hoja?tipo=${tipo}`)))
      .then((h) => vivo && setHojas(h.filter((x) => x.vueltas.length)))
      .catch((e) => vivo && setError((e as Error).message))
    return () => {
      vivo = false
    }
  }, [fecha, ids, tipo])

  const titulo = tipo === 'ruta' ? 'Hoja de ruta' : 'Hoja de carga'
  return (
    <>
      <style>{ESTILO_IMPRESION}</style>
      <Dialogo
        abierto
        alCambiar={(v) => !v && alCerrar()}
        ancho="max-w-5xl"
        titulo={`${hojas && hojas.length > 1 ? `${tipo === 'ruta' ? 'Hojas de ruta' : 'Hojas de carga'} (${hojas.length})` : titulo} · ${fechaCorta(fecha)}`}
        descripcion={tipo === 'carga' ? 'Por vuelta, en el orden en que se carga: lo último que se entrega entra primero.' : 'Por vuelta, en el orden de entrega, con la hora estimada de llegada.'}
        pie={
          <>
            <Boton variante="fantasma" onClick={alCerrar}>
              Cerrar
            </Boton>
            <Boton variante="primario" icono={<Printer className="size-4" />} disabled={!hojas?.length} onClick={() => window.print()}>
              Imprimir
            </Boton>
          </>
        }
      >
        {error && <MensajeError>{error}</MensajeError>}
        {!hojas && !error && (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-suave">
            <Loader2 className="size-4 animate-spin text-magenta" /> Armando las hojas…
          </div>
        )}
        {hojas && hojas.length === 0 && <div className="py-8 text-center text-sm text-tenue">No hay paradas para imprimir.</div>}
        {hojas && hojas.length > 0 && (
          <div className="max-h-[65vh] space-y-4 overflow-y-auto rounded-xl bg-[#e9e6e1] p-4">
            {hojas.map((h) => (
              <div key={h.jornada.id} className="mx-auto max-w-[210mm] rounded bg-white shadow-lg">
                <Hoja h={h} />
              </div>
            ))}
          </div>
        )}
      </Dialogo>
      {hojas && createPortal(hojas.map((h) => <Hoja key={h.jornada.id} h={h} />), contenedor)}
    </>
  )
}

function Hoja({ h }: { h: HojaJornada }) {
  const carga = h.tipo === 'carga'
  const totalBultos = h.vueltas.reduce((s, v) => s + v.bultos, 0)
  const paradas = h.vueltas.reduce((s, v) => s + v.paradas.length, 0)
  // Los números siguen la cuenta de una vuelta a la otra, como en el mapa y en la app del chofer.
  const antes = paradasAntesDeCadaVuelta(h.vueltas)
  return (
    <section className="hoja bg-white p-[9mm] font-sans text-[11px] leading-snug text-[#1d1a22]" style={{ colorScheme: 'light' }}>
      <header className="flex items-start gap-4 border-b-2 pb-3" style={{ borderColor: h.jornada.color }}>
        <img src="/icono.svg" alt="" className="size-10 rounded-lg" />
        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-semibold tracking-[0.14em] text-[#8a8193] uppercase">Sebigus · {carga ? 'Hoja de carga' : 'Hoja de ruta'}</div>
          <h1 className="font-display text-xl font-bold">
            {h.jornada.vehiculo}
            {h.jornada.patente ? <span className="ml-2 text-sm font-medium text-[#5d5466]">{h.jornada.patente}</span> : null}
          </h1>
          <div className="mt-0.5 text-[11px] text-[#5d5466]">
            {fechaCorta(h.fecha)} · {h.jornada.transportista ?? 'Sin transportista'}
            {h.jornada.chofer ? ` · Chofer: ${h.jornada.chofer}` : ''} · Citación {hhmm(h.jornada.inicioMin)}
            {h.jornada.finMin != null ? ` · ${h.jornada.finModo === 'ultima_entrega' ? 'termina' : 'vuelve'} ${hhmm(h.jornada.finMin)}` : ''}
          </div>
          <div className="mt-1 text-[11px] text-[#5d5466]">
            {paradas} paradas · {entero(totalBultos)} bultos · {h.vueltas.length} vuelta{h.vueltas.length > 1 ? 's' : ''} · Sale de {h.deposito.nombre}
            {h.plan.estado === 'borrador' && <b className="ml-2 text-[#df1484]">BORRADOR</b>}
          </div>
          {/* El rastreador GPS se entrega al cargar y vuelve al final del día: si todavía no se eligió, se anota a mano. */}
          {(h.jornada.rastreador || h.conRastreadores) && (
            <div className="mt-1.5 inline-flex items-center gap-1.5 rounded border border-[#d8d2ca] px-1.5 py-0.5 text-[11px]">
              <span className="text-[9px] font-semibold tracking-wide text-[#8a8193] uppercase">Rastreador GPS</span>
              {h.jornada.rastreador ? <b>{h.jornada.rastreador}</b> : <span className="inline-block w-24 border-b border-[#8a8193]" />}
              {!carga && <span className="text-[#5d5466]">· devolverlo al terminar</span>}
            </div>
          )}
        </div>
        {!carga && h.jornada.codigo && (
          <div className="flex shrink-0 items-center gap-2">
            <div className="text-right">
              <div className="text-[9px] tracking-wide text-[#8a8193] uppercase">Código del chofer</div>
              <div className="font-mono text-xl font-bold tracking-[0.18em]">{h.jornada.codigo}</div>
            </div>
            <Qr texto={linkChofer(h.jornada.codigo)} tamano={64} />
          </div>
        )}
      </header>

      {h.vueltas.map((v, vi) => (
        <div key={v.numero} className="mt-4">
          <div className="mb-1.5 flex items-baseline gap-3">
            <h2 className="font-display text-sm font-bold">Vuelta {v.numero}</h2>
            <span className="text-[10px] text-[#5d5466]">
              {v.salida != null ? `sale ${hhmm(v.salida)}` : ''}
              {v.regreso != null ? ` · vuelve ${hhmm(v.regreso)}` : ''} · {numero(v.bultos)} bultos
              {carga ? ' · cargar en este orden ↓' : ''}
            </span>
          </div>
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-y border-[#d8d2ca] bg-[#f6f2ec] text-left text-[9px] tracking-wide text-[#5d5466] uppercase">
                {carga ? (
                  <>
                    <th className="w-10 px-1.5 py-1">Carga</th>
                    <th className="w-12 px-1.5 py-1">Entrega</th>
                  </>
                ) : (
                  <th className="w-7 px-1.5 py-1">#</th>
                )}
                <th className="px-1.5 py-1">Destino</th>
                <th className="px-1.5 py-1">Remitos</th>
                <th className="w-12 px-1.5 py-1 text-right">Bultos</th>
                {!carga && <th className="w-16 px-1.5 py-1">Recibe</th>}
                {!carga && <th className="w-12 px-1.5 py-1 text-right">Llega</th>}
                <th className={carga ? 'w-10 px-1.5 py-1 text-center' : 'w-28 px-1.5 py-1'}>{carga ? '✓' : 'Firma / aclaración'}</th>
              </tr>
            </thead>
            <tbody>
              {v.paradas.map((p, i) => (
                <tr key={p.destino.id} className="border-b border-[#e6e0d8] align-top">
                  {carga ? (
                    <>
                      <td className="px-1.5 py-1.5 font-mono text-sm font-bold">{i + 1}</td>
                      <td className="px-1.5 py-1.5 text-[#5d5466]">#{antes[vi] + p.orden}</td>
                    </>
                  ) : (
                    <td className="px-1.5 py-1.5">
                      <span className="inline-flex size-5 items-center justify-center rounded-full text-[10px] font-bold text-white" style={{ background: h.jornada.color }}>
                        {antes[vi] + p.orden}
                      </span>
                    </td>
                  )}
                  <td className="px-1.5 py-1.5">
                    <div className="font-semibold">{p.destino.nombre}</div>
                    <div className="text-[10px] text-[#5d5466]">
                      {p.destino.direccion}
                      {p.destino.telefono ? ` · Tel. ${p.destino.telefono}` : ''}
                    </div>
                    {p.destino.notas && <div className="text-[10px] text-[#a0306a]">{p.destino.notas}</div>}
                  </td>
                  <td className="px-1.5 py-1.5 text-[10px]">
                    {p.remitos.map((r) => (
                      <div key={r.id}>
                        <b>{r.nombre}</b>
                        {carga && r.codigoWms ? ` · ${r.codigoWms}` : ''} · {numero(r.bultos)} b.
                        {r.cliente && r.cliente !== p.destino.nombre ? <span className="text-[#5d5466]"> · {r.cliente}</span> : null}
                      </div>
                    ))}
                  </td>
                  <td className="px-1.5 py-1.5 text-right font-mono text-sm font-bold">{numero(p.bultos)}</td>
                  {!carga && <td className="px-1.5 py-1.5 text-[10px]">{p.ventanas.length ? p.ventanas.map((w) => `${hhmm(w.desde)}–${hhmm(w.hasta)}`).join(' / ') : 'cualquier hora'}</td>}
                  {!carga && (
                    <td className="px-1.5 py-1.5 text-right font-mono font-semibold">
                      {p.eta != null ? hhmm(p.eta) : '—'}
                      {p.eta != null && p.etaSalida != null && <div className="text-[9px] font-normal text-[#8a8193]">{duracion(p.etaSalida - p.eta)}</div>}
                    </td>
                  )}
                  <td className="px-1.5 py-1.5">{carga ? <span className="mx-auto block size-4 rounded border border-[#8a8193]" /> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <footer className="mt-5 flex justify-between border-t border-[#e6e0d8] pt-2 text-[9px] text-[#8a8193]">
        <span>TMS Sebigus · {h.jornada.finModo === 'ultima_entrega' ? 'El operario se libera en la última entrega.' : 'Termina en el depósito.'}</span>
        <span>Impreso {new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}</span>
      </footer>
    </section>
  )
}
