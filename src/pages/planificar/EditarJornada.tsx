/**
 * Editar un camión del plan: hora de citación, cómo termina, capacidad, vueltas, extra máxima,
 * horas pagas, carga, costos y chofer.
 */
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { deHhmm, hhmm } from '@shared/tiempo'
import type { JornadaDia, PlanDia } from '@shared/planes/tipos'
import { pesos } from '@/lib/formato'
import { Boton } from '@/ui/Boton'
import { Campo, Etiqueta } from '@/ui/Campo'
import { Dialogo } from '@/ui/Dialogo'
import { Segmentado } from './piezas'
import { pedir } from './usePlan'

function Grupo({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 text-[11px] font-semibold tracking-wide text-tenue uppercase">{titulo}</legend>
      {children}
    </fieldset>
  )
}

export function EditarJornada({
  jornada,
  fecha,
  editable,
  alCerrar,
  alGuardar,
}: {
  jornada: JornadaDia
  fecha: string
  editable: boolean
  alCerrar: () => void
  alGuardar: (d: PlanDia) => void
}) {
  const [f, setF] = useState({
    inicio: hhmm(jornada.inicioMin),
    finModo: jornada.finModo,
    capacidadBultos: jornada.capacidadBultos?.toString() ?? '',
    vueltasMax: String(jornada.vueltasMax),
    extraMaxMin: String(jornada.extraMaxMin),
    pagasHoras: String(jornada.pagasMin / 60),
    cargaMin: String(jornada.cargaMin),
    costoServicio: String(Math.round(jornada.costoServicio)),
    costoHoraExtra: String(Math.round(jornada.costoHoraExtra)),
    costoRegresoOperario: String(Math.round(jornada.costoRegresoOperario)),
    choferNombre: jornada.choferNombre ?? '',
    choferTelefono: jornada.choferTelefono ?? '',
    notas: jornada.notas ?? '',
  })
  const [guardando, setGuardando] = useState(false)
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }))
  const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(',', '.')))

  const guardar = async () => {
    const inicio = deHhmm(f.inicio)
    if (inicio == null) return toast.error('La hora de citación tiene que ser HH:MM.')
    const cuerpo = editable
      ? {
          inicioMin: inicio,
          finModo: f.finModo,
          capacidadBultos: num(f.capacidadBultos),
          vueltasMax: num(f.vueltasMax) ?? 1,
          extraMaxMin: num(f.extraMaxMin) ?? 0,
          pagasMin: Math.round((num(f.pagasHoras) ?? 8) * 60),
          cargaMin: num(f.cargaMin) ?? 0,
          costoServicio: num(f.costoServicio) ?? 0,
          costoHoraExtra: num(f.costoHoraExtra) ?? 0,
          costoRegresoOperario: num(f.costoRegresoOperario) ?? 0,
          choferNombre: f.choferNombre.trim() || null,
          choferTelefono: f.choferTelefono.trim() || null,
          notas: f.notas.trim() || null,
        }
      : { choferNombre: f.choferNombre.trim() || null, choferTelefono: f.choferTelefono.trim() || null, notas: f.notas.trim() || null }
    setGuardando(true)
    try {
      alGuardar(await pedir<PlanDia>(`/api/planes/${fecha}/jornadas/${jornada.id}`, 'PATCH', cuerpo))
      alCerrar()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  const servicio = num(f.costoServicio) ?? 0
  const pctExtra = servicio > 0 ? Math.round(((num(f.costoHoraExtra) ?? 0) / servicio) * 1000) / 10 : 0

  return (
    <Dialogo
      abierto
      alCambiar={(v) => !v && alCerrar()}
      ancho="max-w-2xl"
      titulo={
        <span className="flex items-center gap-2">
          <span className="size-3 rounded-full" style={{ background: jornada.color }} />
          {jornada.vehiculo.nombre}
        </span>
      }
      descripcion={[jornada.transportista?.nombre, jornada.vehiculo.patente, jornada.odooCitacionId ? 'citación de Odoo' : null].filter(Boolean).join(' · ')}
      pie={
        <>
          <Boton variante="fantasma" onClick={alCerrar}>
            Cancelar
          </Boton>
          <Boton variante="primario" cargando={guardando} onClick={() => void guardar()}>
            Guardar
          </Boton>
        </>
      }
    >
      <div className="grid gap-6 sm:grid-cols-2">
        <Grupo titulo="El día">
          <label className="block">
            <Etiqueta>Hora de citación</Etiqueta>
            <Campo type="time" value={f.inicio} onChange={set('inicio')} disabled={!editable} />
          </label>
          <div>
            <Etiqueta>Termina</Etiqueta>
            <Segmentado
              valor={f.finModo}
              alCambiar={(v) => editable && setF((x) => ({ ...x, finModo: v }))}
              opciones={[
                { valor: 'ultima_entrega', texto: 'En la última entrega' },
                { valor: 'deposito', texto: 'Volviendo al depósito' },
              ]}
            />
            <p className="mt-1 text-[11px] text-tenue">En la última entrega: el regreso no se paga (se suma el Uber del operario).</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <Etiqueta>Horas pagas</Etiqueta>
              <Campo inputMode="decimal" value={f.pagasHoras} onChange={set('pagasHoras')} disabled={!editable} />
            </label>
            <label className="block">
              <Etiqueta ayuda="(sugerido)">Extra máxima, min</Etiqueta>
              <Campo inputMode="numeric" value={f.extraMaxMin} onChange={set('extraMaxMin')} disabled={!editable} />
            </label>
          </div>
        </Grupo>
        <Grupo titulo="La carga">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <Etiqueta>Bultos por vuelta</Etiqueta>
              <Campo inputMode="numeric" placeholder="sin límite" value={f.capacidadBultos} onChange={set('capacidadBultos')} disabled={!editable} />
            </label>
            <label className="block">
              <Etiqueta>Vueltas máximas</Etiqueta>
              <Campo inputMode="numeric" value={f.vueltasMax} onChange={set('vueltasMax')} disabled={!editable} />
            </label>
          </div>
          <label className="block">
            <Etiqueta>Minutos de carga en el depósito (por vuelta)</Etiqueta>
            <Campo inputMode="numeric" value={f.cargaMin} onChange={set('cargaMin')} disabled={!editable} />
          </label>
        </Grupo>
        <Grupo titulo="Costos">
          <label className="block">
            <Etiqueta ayuda={servicio ? `(${pesos(servicio)})` : undefined}>Servicio por el día</Etiqueta>
            <Campo inputMode="numeric" value={f.costoServicio} onChange={set('costoServicio')} disabled={!editable} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <Etiqueta ayuda={`(${pctExtra} %)`}>Hora extra</Etiqueta>
              <Campo inputMode="numeric" value={f.costoHoraExtra} onChange={set('costoHoraExtra')} disabled={!editable} />
            </label>
            <label className="block">
              <Etiqueta>Uber del operario</Etiqueta>
              <Campo inputMode="numeric" value={f.costoRegresoOperario} onChange={set('costoRegresoOperario')} disabled={!editable} />
            </label>
          </div>
        </Grupo>
        <Grupo titulo="Chofer">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <Etiqueta>Nombre</Etiqueta>
              <Campo value={f.choferNombre} onChange={set('choferNombre')} />
            </label>
            <label className="block">
              <Etiqueta>Teléfono</Etiqueta>
              <Campo inputMode="tel" value={f.choferTelefono} onChange={set('choferTelefono')} />
            </label>
          </div>
          <label className="block">
            <Etiqueta>Notas</Etiqueta>
            <textarea
              value={f.notas}
              onChange={set('notas')}
              rows={2}
              className="w-full rounded-xl border border-borde bg-superficie-2/70 px-3 py-2 text-sm outline-none focus:border-celeste/60 focus:ring-2 focus:ring-celeste/20"
            />
          </label>
        </Grupo>
      </div>
      {!editable && <p className="mt-4 text-xs text-tenue">El plan está confirmado: sólo se pueden cambiar el chofer y las notas.</p>}
    </Dialogo>
  )
}
