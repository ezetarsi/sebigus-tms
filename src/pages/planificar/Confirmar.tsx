/**
 * Confirmar el plan: el resumen por camión con los errores (no deja confirmar) y los avisos (lo que
 * se pasa de horas), y después el código de 6 dígitos y el QR de cada chofer con las hojas de ruta y
 * de carga.
 */
import { AlertTriangle, CheckCircle2, CircleAlert, ClipboardList, Copy, FileText, Info, Loader2, Printer } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { JornadaPlan } from '@shared/optimizador/tipos'
import type { PlanDia, ResultadoConfirmar, Validacion } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { duracion, entero, fechaCorta, hhmm, pesos } from '@/lib/formato'
import { Boton } from '@/ui/Boton'
import { Campo } from '@/ui/Campo'
import { Dialogo } from '@/ui/Dialogo'
import { linkChofer } from './Hojas'
import { ElegirRastreador, type CambioRastreador } from '../flota/rastreo'
import { Qr } from './Qr'
import type { Mutar } from './sincro'
import { pedir } from './usePlan'

export function Confirmar({
  dia,
  planes,
  fase: faseInicial,
  resultado: resultadoInicial,
  puedeEditar,
  antesDeConfirmar,
  confirmarPlan,
  alConfirmado,
  mutar,
  rastreadores = false,
  cambiarRastreador,
  alHojas,
  alCerrar,
}: {
  dia: PlanDia
  planes: Map<number, JornadaPlan>
  fase: 'revisar' | 'listo'
  resultado?: ResultadoConfirmar | null
  puedeEditar: boolean
  antesDeConfirmar: () => Promise<void>
  /** Confirma con la versión que dejó la última escritura (después del chofer que se acaba de escribir). */
  confirmarPlan: () => Promise<ResultadoConfirmar>
  alConfirmado: (r: ResultadoConfirmar) => Promise<void>
  mutar: Mutar
  /** Se eligen acá los rastreadores GPS (el día de la jornada, al cargar: es cuando se entregan con el código). */
  rastreadores?: boolean
  cambiarRastreador?: (jornadaId: number, c: CambioRastreador) => Promise<unknown>
  alHojas: (jornadaIds: number[], tipo: 'ruta' | 'carga') => void
  alCerrar: () => void
}) {
  const [fase, setFase] = useState(faseInicial)
  const [validacion, setValidacion] = useState<Validacion | null>(null)
  const [confirmando, setConfirmando] = useState(false)
  const [resultado, setResultado] = useState<ResultadoConfirmar | null>(resultadoInicial ?? null)
  const fecha = dia.plan.fecha

  useEffect(() => {
    if (fase !== 'revisar') return
    let vivo = true
    void (async () => {
      try {
        await antesDeConfirmar()
        const v = await pedir<Validacion>(`/api/planes/${fecha}/validar`)
        if (vivo) setValidacion(v)
      } catch (e) {
        if (vivo) setValidacion({ errores: [(e as Error).message], avisos: [] })
      }
    })()
    return () => {
      vivo = false
    }
  }, [fase, fecha, antesDeConfirmar])

  const confirmar = async () => {
    setConfirmando(true)
    try {
      const r = await confirmarPlan()
      setResultado(r)
      await alConfirmado(r)
      setFase('listo')
      toast.success('Plan confirmado')
    } catch (e) {
      toast.error((e as Error).message)
      const det = (e as { detalle?: Validacion }).detalle
      if (det?.errores) setValidacion(det)
    } finally {
      setConfirmando(false)
    }
  }

  const usadas = dia.jornadas.filter((j) => planes.get(j.id)?.paradas)
  const total = usadas.reduce((s, j) => s + (planes.get(j.id)?.costo.total ?? 0), 0)

  if (fase === 'listo') {
    return (
      <Dialogo
        abierto
        alCambiar={(v) => !v && alCerrar()}
        ancho="max-w-4xl"
        titulo={
          <span className="flex items-center gap-2">
            <CheckCircle2 className="size-5 text-verde" /> Plan del {fechaCorta(fecha)} confirmado
          </span>
        }
        descripcion={
          dia.plan.confirmadoPor
            ? `Por ${dia.plan.confirmadoPor}${dia.plan.confirmado ? ` a las ${new Date(dia.plan.confirmado).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })}` : ''}. Pasale a cada chofer su código o que escanee el QR${rastreadores ? ', y elegí el rastreador GPS que lleva cada camión' : ''}.`
            : `Pasale a cada chofer su código o que escanee el QR${rastreadores ? ', y elegí el rastreador GPS que lleva cada camión' : ''}.`
        }
        pie={
          <>
            <Boton variante="secundario" icono={<Printer className="size-4" />} onClick={() => alHojas(usadas.map((j) => j.id), 'ruta')}>
              Todas las hojas de ruta
            </Boton>
            <Boton variante="secundario" icono={<ClipboardList className="size-4" />} onClick={() => alHojas(usadas.map((j) => j.id), 'carga')}>
              Todas las hojas de carga
            </Boton>
            <Boton variante="primario" onClick={alCerrar}>
              Listo
            </Boton>
          </>
        }
      >
        {resultado && (
          <div className={cn('mb-4 flex items-start gap-2 rounded-xl px-3 py-2 text-xs', resultado.odoo.escrito ? 'bg-verde/10 text-verde' : 'bg-superficie-2 text-suave')}>
            <Info className="mt-px size-3.5 shrink-0" />
            {resultado.odoo.escrito ? 'Odoo: citaciones y hojas de ruta creadas.' : `Odoo: ${resultado.odoo.motivo ?? 'no se escribió'}`}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {usadas.map((j) => {
            const codigo = resultado?.jornadas.find((x) => x.id === j.id)?.codigo ?? j.codigo
            const p = planes.get(j.id)
            return (
              <div key={j.id} className="flex gap-3 rounded-xl border border-borde bg-superficie-2/40 p-3">
                <div className="rounded-lg bg-white p-1.5">{codigo ? <Qr texto={linkChofer(codigo)} tamano={112} /> : <div className="size-28" />}</div>
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full" style={{ background: j.color }} />
                    <span className="truncate text-sm font-semibold">{j.vehiculo.nombre}</span>
                  </div>
                  <div className="truncate text-[11px] text-tenue">{[j.transportista?.nombre, j.choferNombre].filter(Boolean).join(' · ')}</div>
                  <div className="mt-1.5 font-mono text-[26px] leading-none font-bold tracking-[0.2em]">{codigo ?? '——'}</div>
                  <div className="mt-1 text-[11px] text-suave numeros">
                    {p ? `${p.paradas} paradas · ${entero(p.bultos)} bultos · ${hhmm(j.inicioMin)}–${hhmm(p.fin)}` : ''}
                  </div>
                  {cambiarRastreador && (rastreadores || j.rastreador) && (
                    <div className="mt-1.5">
                      <ElegirRastreador actual={j.rastreador ?? null} vehiculo={j.vehiculo.nombre} deshabilitado={!puedeEditar || !rastreadores} cambiar={(c) => cambiarRastreador(j.id, c)} />
                    </div>
                  )}
                  <div className="mt-auto flex flex-wrap gap-1 pt-2">
                    {codigo && (
                      <Boton
                        tamano="sm"
                        variante="fantasma"
                        icono={<Copy className="size-3.5" />}
                        onClick={() => {
                          void navigator.clipboard?.writeText(linkChofer(codigo)).then(
                            () => toast.success('Link copiado'),
                            () => toast.error('No pude copiar'),
                          )
                        }}
                      >
                        Link
                      </Boton>
                    )}
                    <Boton tamano="sm" variante="fantasma" icono={<FileText className="size-3.5" />} onClick={() => alHojas([j.id], 'ruta')}>
                      Ruta
                    </Boton>
                    <Boton tamano="sm" variante="fantasma" icono={<ClipboardList className="size-3.5" />} onClick={() => alHojas([j.id], 'carga')}>
                      Carga
                    </Boton>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </Dialogo>
    )
  }

  return (
    <Dialogo
      abierto
      alCambiar={(v) => !v && alCerrar()}
      ancho="max-w-4xl"
      titulo={`Confirmar el plan del ${fechaCorta(fecha)}`}
      descripcion="Al confirmar, cada camión recibe el código para la app del chofer y el plan se manda a Odoo (citación y hojas de ruta)."
      pie={
        <>
          <Boton variante="fantasma" onClick={alCerrar}>
            Seguir editando
          </Boton>
          <Boton variante="primario" cargando={confirmando} disabled={!validacion || validacion.errores.length > 0 || !puedeEditar} onClick={() => void confirmar()}>
            Confirmar plan
          </Boton>
        </>
      }
    >
      {!validacion ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-suave">
          <Loader2 className="size-4 animate-spin text-magenta" /> Revisando el plan…
        </div>
      ) : (
        <div className="space-y-3">
          {validacion.errores.length > 0 && (
            <div className="rounded-xl border border-rojo/30 bg-rojo/10 px-3 py-2.5 text-sm text-rojo">
              <div className="mb-1 flex items-center gap-1.5 font-semibold">
                <CircleAlert className="size-4" /> Antes de confirmar hay que arreglar:
              </div>
              <ul className="ml-5 list-disc space-y-0.5 text-xs">
                {validacion.errores.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}
          {validacion.avisos.length > 0 && (
            <div className="rounded-xl border border-naranja/30 bg-naranja/10 px-3 py-2.5 text-naranja">
              <div className="mb-1 flex items-center gap-1.5 text-sm font-semibold">
                <AlertTriangle className="size-4" /> Para que lo sepas
              </div>
              <ul className="ml-5 list-disc space-y-0.5 text-xs">
                {validacion.avisos.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}
          <table className="w-full text-xs numeros">
            <thead>
              <tr className="text-left text-[10px] tracking-wide text-tenue uppercase">
                <th className="py-1.5 font-medium">Camión</th>
                <th className="py-1.5 font-medium">Chofer</th>
                <th className="py-1.5 text-right font-medium">Paradas</th>
                <th className="py-1.5 text-right font-medium">Bultos</th>
                <th className="py-1.5 text-right font-medium">Horario</th>
                <th className="py-1.5 text-right font-medium">Extra</th>
                <th className="py-1.5 text-right font-medium">Costo</th>
              </tr>
            </thead>
            <tbody>
              {dia.jornadas.map((j) => {
                const p = planes.get(j.id)
                return (
                  <tr key={j.id} className="border-t border-borde">
                    <td className="py-1.5">
                      <span className="flex items-center gap-1.5">
                        <span className="size-2.5 rounded-full" style={{ background: j.color }} />
                        <span className="font-medium">{j.vehiculo.nombre}</span>
                      </span>
                    </td>
                    <td className="py-1 pr-2">
                      <Chofer fecha={fecha} jornadaId={j.id} inicial={j.choferNombre ?? ''} mutar={mutar} deshabilitado={!puedeEditar} />
                    </td>
                    <td className="py-1.5 text-right">{p?.paradas ?? 0}</td>
                    <td className="py-1.5 text-right">{entero(p?.bultos ?? 0)}</td>
                    <td className="py-1.5 text-right">{p?.paradas ? `${hhmm(j.inicioMin)}–${hhmm(p.fin)}` : '—'}</td>
                    <td className={cn('py-1.5 text-right', p && p.extraMin > 0.5 && 'font-semibold text-rojo')}>{p && p.extraMin > 0.5 ? `+${duracion(p.extraMin)}` : '—'}</td>
                    <td className="py-1.5 text-right font-medium">{p?.paradas ? pesos(p.costo.total) : '—'}</td>
                  </tr>
                )
              })}
              <tr className="border-t-2 border-borde font-semibold">
                <td className="py-1.5" colSpan={6}>
                  Total del día
                </td>
                <td className="py-1.5 text-right">{pesos(total)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </Dialogo>
  )
}

function Chofer({ fecha, jornadaId, inicial, mutar, deshabilitado }: { fecha: string; jornadaId: number; inicial: string; mutar: Mutar; deshabilitado: boolean }) {
  const [v, setV] = useState(inicial)
  const guardar = () => {
    if (v.trim() === inicial.trim()) return
    // Por la cola del plan: si enseguida se toca «Confirmar plan», sale después de esto y con la versión nueva.
    mutar(() => pedir<PlanDia>(`/api/planes/${fecha}/jornadas/${jornadaId}`, 'PATCH', { choferNombre: v.trim() || null })).catch((e: Error) => toast.error(e.message))
  }
  return <Campo value={v} onChange={(e) => setV(e.target.value)} onBlur={guardar} placeholder="Nombre (opcional)" className="h-8 text-xs" disabled={deshabilitado} />
}
