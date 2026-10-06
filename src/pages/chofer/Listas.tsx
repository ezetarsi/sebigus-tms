/**
 * Hojas secundarias del chofer: todas las paradas, lo pendiente de enviar y el menú.
 */
import { Camera, CameraOff, Check, CheckCircle2, CircleDollarSign, CloudOff, CloudUpload, ImageOff, List, LogOut, Moon, PauseCircle, RefreshCw, Sun, TriangleAlert, XCircle } from 'lucide-react'
import { cn } from '@/lib/cn'
import { entero } from '@/lib/formato'
import { hhmm } from '@shared/tiempo'
import { textoMotivo, textoSinFoto, type MiJornada, type OpChofer, type ParadaChofer } from '@shared/chofer'
import type { ItemCola } from './almacen'
import { direccionLegible, nombreLegible } from './destino'
import { paradaActual } from './estado'
import { CLASE_ESTADO, estadoVisible } from './puntos'
import { cola, esperaConfirmacion, pausaDe, rechazadasDeVerdad, type EstadoCola } from './cola'
import { pesosExactos } from './numeros'
import { useUrlDeBlob } from './FotosRemito'
import { fmtBultos, horaDe } from './TarjetaParada'
import { BotonGrande, Hoja } from './ui'

const ESTADO: Record<string, { texto: string; clase: string }> = {
  pendiente: { texto: 'Pendiente', clase: 'bg-superficie-2 text-suave' },
  en_camino: { texto: 'Próxima', clase: 'bg-celeste/15 text-celeste' },
  en_destino: { texto: 'Estás acá', clase: 'bg-naranja/15 text-naranja' },
  entregada: { texto: 'Entregada', clase: 'bg-verde/15 text-verde' },
  parcial: { texto: 'Parcial', clase: 'bg-verde/15 text-verde' },
  no_entregada: { texto: 'No entregada', clase: 'bg-rojo/15 text-rojo' },
}

export function HojaParadas({ j, abierta, alCerrar, alElegir }: { j: MiJornada; abierta: boolean; alCerrar: () => void; alElegir: (p: ParadaChofer) => void }) {
  let n = 0
  const actualId = paradaActual(j)?.id ?? null
  return (
    <Hoja abierta={abierta} alCerrar={alCerrar} titulo="Ruta del día" subtitulo={`${j.vueltas.reduce((s, v) => s + v.paradas.length, 0)} paradas`}>
      <div className="space-y-5">
        {j.vueltas.map((v) => (
          <section key={v.numero}>
            {j.vueltas.length > 1 && (
              <div className="mb-2 text-sm font-semibold tracking-wide text-suave uppercase">
                Vuelta {v.numero}
                {v.salida != null && ` · sale ${hhmm(v.salida)}`}
              </div>
            )}
            <ol className="space-y-2">
              {v.paradas.map((p) => {
                n++
                const e = ESTADO[p.estado] ?? ESTADO.pendiente
                const cerrada = ['entregada', 'parcial', 'no_entregada'].includes(p.estado)
                return (
                  <li key={p.id}>
                    <button onClick={() => alElegir(p)} className={cn('flex w-full items-start gap-3 rounded-2xl border-2 border-borde p-3 text-left active:scale-[0.99]', cerrada ? 'bg-transparent' : 'bg-superficie')}>
                      {/* El color dice el estado (como en el mapa), nunca el color de la jornada. */}
                      <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-full font-display text-lg font-bold', CLASE_ESTADO[estadoVisible(p, actualId)])}>
                        {n}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-lg leading-tight font-bold">{nombreLegible(p.destino.nombre, p.destino.direccion)}</span>
                        <span className="block truncate text-base text-suave">{direccionLegible(p.destino.direccion, p.destino.localidad)}</span>
                        <span className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                          <span className={cn('rounded-full px-2 py-0.5 font-bold', e.clase)}>{e.texto}</span>
                          <span className="numeros text-suave">{fmtBultos(p.bultos)}</span>
                          {p.salidaReal && cerrada ? (
                            <span className="numeros text-suave">· {horaDe(p.salidaReal)}</span>
                          ) : p.etaLlegada != null ? (
                            <span className="numeros text-suave">· llegada {hhmm(p.etaLlegada)}</span>
                          ) : null}
                          {p.estado === 'no_entregada' && p.motivo && <span className="text-rojo">· {textoMotivo(p.motivo)}</span>}
                          <FotosDeLaLista p={p} />
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ol>
          </section>
        ))}
      </div>
    </Hoja>
  )
}

/** En la lista de paradas: cuántas fotos del remito tiene una entrega, o que se entregó sin foto. */
function FotosDeLaLista({ p }: { p: ParadaChofer }) {
  if (p.estado !== 'entregada' && p.estado !== 'parcial') return null
  if (p.sinFoto)
    return (
      <span className="inline-flex items-center gap-1 font-semibold text-naranja" title={textoSinFoto(p.sinFoto)}>
        · <CameraOff className="size-4" /> sin foto
      </span>
    )
  const n = Math.max(p.fotosEsperadas, p.fotos.filter((f) => f.tipo === 'entrega').length)
  if (!n) return null
  return (
    <span className="numeros inline-flex items-center gap-1 text-suave">
      · <Camera className="size-4" /> {n}
    </span>
  )
}

const sinPunto = (t: string) => t.replace(/[.s]+$/, '')

const NOMBRE_OP: Record<OpChofer['tipo'], string> = {
  iniciar: 'Inicio de la jornada',
  llegue: 'Llegada',
  entregada: 'Entrega',
  no_entregada: 'No entregada',
  gasto: 'Gasto',
  terminar: 'Fin de la jornada',
  posiciones: 'Recorrido del GPS',
  foto: 'Foto',
}

function describir(it: ItemCola, j: MiJornada | null): string {
  const op = it.op
  const parada = 'paradaId' in op && j ? j.vueltas.flatMap((v) => v.paradas).find((p) => p.id === op.paradaId) : null
  const otra = j && it.jornadaId !== j.id ? ' · de otra jornada' : ''
  const donde = parada ? ` · ${nombreLegible(parada.destino.nombre, parada.destino.direccion)}` : ''
  if (op.tipo === 'posiciones') return `${NOMBRE_OP.posiciones} (${entero(op.posiciones.length)} ${op.posiciones.length === 1 ? 'punto' : 'puntos'})${otra}`
  if (op.tipo === 'foto') return `${op.de === 'entregada' ? 'Foto del remito' : 'Foto del lugar'}${op.total > 1 ? ` ${op.orden + 1} de ${op.total}` : ''}${donde}${otra}`
  const fotos = (op.tipo === 'entregada' || op.tipo === 'no_entregada') && op.fotos ? ` · ${op.fotos === 1 ? '1 foto' : `${op.fotos} fotos`}` : it.foto ? ' · con foto' : ''
  const sinFoto = op.tipo === 'entregada' && op.sinFoto ? ' · sin foto' : ''
  return `${NOMBRE_OP[op.tipo]}${donde}${op.tipo === 'gasto' ? ` · ${pesosExactos(op.importe)}` : ''}${fotos}${sinFoto}${otra}`
}

/** La miniatura de una foto que todavía está en el teléfono (en la lista de lo que falta enviar). */
function MiniaturaPendiente({ it }: { it: ItemCola }) {
  const url = useUrlDeBlob(it.miniatura ?? it.foto)
  return url ? <img src={url} alt="" className="size-12 shrink-0 rounded-lg object-cover" /> : <Camera className="mt-0.5 size-5 shrink-0 text-tenue" />
}

/** Chip de la cabecera: lo que no se guardó / en espera / al día / enviando / sin señal. */
export function ChipEnvio({ c, token, jornadaId, alTocar }: { c: EstadoCola; token: string; jornadaId: number; alTocar: () => void }) {
  const n = c.items.length
  const noGuardadas = rechazadasDeVerdad(c).length
  // "En espera" si logística está cambiando esta jornada, o si todo lo que falta es de otra que está en espera.
  const enEspera = !!pausaDe(c, jornadaId) || (n > 0 && c.items.every((it) => esperaConfirmacion(c, it)))
  // 48 px de alto: se toca con guantes.
  const base = 'flex h-12 items-center gap-1.5 rounded-full px-3.5 text-sm font-bold active:scale-95'
  if (c.tokenVencido === token)
    return (
      <button onClick={alTocar} className={cn(base, 'bg-rojo/15 text-rojo')}>
        <TriangleAlert className="size-4" /> Código vencido
      </button>
    )
  if (noGuardadas)
    return (
      <button onClick={alTocar} className={cn(base, 'bg-rojo/15 text-rojo')}>
        <TriangleAlert className="size-4" /> {noGuardadas} sin guardar
      </button>
    )
  if (n && enEspera)
    return (
      <button onClick={alTocar} className={cn(base, 'bg-naranja/15 text-naranja')}>
        <PauseCircle className="size-4" /> En espera · {n}
      </button>
    )
  if (!n)
    return (
      <button onClick={alTocar} className={cn(base, 'bg-verde/15 text-verde')}>
        <CheckCircle2 className="size-4" /> Al día
      </button>
    )
  if (c.sinConexion)
    return (
      <button onClick={alTocar} className={cn(base, 'bg-naranja/15 text-naranja')}>
        <CloudOff className="size-4" /> Sin señal · {n}
      </button>
    )
  return (
    <button onClick={alTocar} className={cn(base, 'bg-celeste/15 text-celeste')}>
      <CloudUpload className={cn('size-4', c.enviando && 'animate-pulse')} /> Enviando {n}
    </button>
  )
}

export function HojaPendientes({ c, j, abierta, alCerrar }: { c: EstadoCola; j: MiJornada | null; abierta: boolean; alCerrar: () => void }) {
  const noGuardadas = rechazadasDeVerdad(c).length
  // Lo que dice arriba es de la jornada abierta; lo de otra jornada en espera se marca en su renglón.
  const pausa = pausaDe(c, j?.id)
  const todoEnEspera = c.items.length > 0 && c.items.every((it) => esperaConfirmacion(c, it))
  return (
    <Hoja
      abierta={abierta}
      alCerrar={alCerrar}
      titulo={c.items.length ? `${c.items.length} sin enviar` : noGuardadas ? (noGuardadas === 1 ? '1 cosa no se guardó' : `${noGuardadas} cosas no se guardaron`) : 'Todo enviado'}
      subtitulo={
        c.items.length
          ? pausa
            ? pausa.estado === 'cancelada'
              ? 'Logística sacó este camión del plan. Queda guardado en el teléfono: hablá con logística.'
              : 'Logística está cambiando tu ruta. Queda guardado en el teléfono y se manda solo cuando la confirmen.'
            : c.sinConexion
              ? 'No hay señal. Queda guardado en el teléfono y se manda solo cuando vuelva.'
              : todoEnEspera
                ? 'Lo de otra jornada espera a que logística la confirme. Queda guardado en el teléfono y se manda solo.'
                : 'Mandando lo que hiciste…'
          : noGuardadas
            ? 'Logística no lo recibió. Mirá el motivo, avisale a logística y probá de nuevo.'
            : c.ultimoOk
              ? `Última vez que habló con logística: ${horaDe(new Date(c.ultimoOk).toISOString())}`
              : 'No hay nada pendiente.'
      }
      pie={
        c.items.length ? (
          <BotonGrande chico variante="secundario" icono={<RefreshCw className={cn('size-5', c.enviando && 'animate-spin')} />} onClick={() => cola.ahora()}>
            Reintentar ahora
          </BotonGrande>
        ) : undefined
      }
    >
      <ul className="space-y-2">
        {c.items.map((it, i) => {
          const espera = esperaConfirmacion(c, it)
          const deOtra = !j || it.jornadaId !== j.id
          return (
            <li key={it.seq} className="flex items-start gap-3 rounded-2xl border-2 border-borde bg-superficie p-3">
              {it.op.tipo === 'foto' ? (
                <MiniaturaPendiente it={it} />
              ) : espera ? (
                <PauseCircle className="mt-0.5 size-5 shrink-0 text-naranja" />
              ) : (
                <CloudUpload className={cn('mt-0.5 size-5 shrink-0', c.enviando && (c.enVuelo === it.seq || (c.enVuelo == null && i === 0)) ? 'animate-pulse text-celeste' : 'text-tenue')} />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-base font-semibold">{describir(it, j)}</div>
                <div className="text-sm text-suave">
                  {horaDe(new Date(it.op.ts).toISOString())}
                  {it.intentos > 0 && ` · ${it.intentos} ${it.intentos === 1 ? 'intento' : 'intentos'}`}
                </div>
                {espera && deOtra && <div className="mt-0.5 text-sm font-semibold text-naranja">En espera: logística está cambiando esa jornada.</div>}
              </div>
            </li>
          )
        })}
        {c.rechazadas.map((it) => {
          const sinFoto = it.rechazo?.tipo === 'sin_foto'
          return (
            <li key={`r${it.seq}`} className={cn('rounded-2xl border-2 p-3', sinFoto ? 'border-naranja/40 bg-naranja/8' : 'border-rojo/40 bg-rojo/8')}>
              <div className="flex items-start gap-3">
                {sinFoto ? <ImageOff className="mt-0.5 size-5 shrink-0 text-naranja" /> : <XCircle className="mt-0.5 size-5 shrink-0 text-rojo" />}
                <div className="min-w-0 flex-1">
                  <div className="text-base font-semibold">{describir(it, j)}</div>
                  <div className="text-sm text-suave">{horaDe(new Date(it.op.ts).toISOString())}</div>
                  <div className={cn('mt-1 text-sm font-semibold', sinFoto ? 'text-naranja' : 'text-rojo')}>
                    {sinFoto
                      ? it.op.tipo === 'foto'
                        ? `Esta foto no se pudo subir (${sinPunto(it.rechazo!.error)}). La entrega sí llegó.`
                        : `Se guardó, pero sin la foto (${sinPunto(it.rechazo!.error)}).`
                      : `Logística no lo recibió: ${sinPunto(it.rechazo?.error ?? it.error ?? 'error')}. Avisale a logística.`}
                  </div>
                </div>
              </div>
              <div className="mt-2 flex gap-2">
                {!sinFoto && (
                  <button onClick={() => void cola.reintentar(it.seq!)} className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-xl bg-superficie-2 font-semibold active:scale-95">
                    <RefreshCw className="size-4" /> Reintentar
                  </button>
                )}
                <button
                  onClick={() => {
                    if (!sinFoto && !window.confirm('¿Ya le avisaste a logística? Esto se borra del teléfono.')) return
                    void cola.olvidar(it.seq!)
                  }}
                  className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-xl border-2 border-borde font-semibold active:scale-95"
                >
                  <Check className="size-4" /> Entendido
                </button>
              </div>
            </li>
          )
        })}
      </ul>
    </Hoja>
  )
}

export function HojaMenu({
  abierta,
  alCerrar,
  oscuro,
  alTema,
  alParadas,
  alGastos,
  alTerminar,
  alSalir,
  puedeTerminar,
}: {
  abierta: boolean
  alCerrar: () => void
  oscuro: boolean
  alTema: () => void
  alParadas: () => void
  alGastos: () => void
  alTerminar: () => void
  alSalir: () => void
  puedeTerminar: boolean
}) {
  const fila = 'flex h-16 w-full items-center gap-4 rounded-2xl px-4 text-left text-lg font-semibold active:bg-superficie-2'
  return (
    <Hoja abierta={abierta} alCerrar={alCerrar} titulo="Menú">
      <div className="space-y-1 pb-2">
        <button className={fila} onClick={alParadas}>
          <List className="size-6 text-suave" /> Todas las paradas
        </button>
        <button className={fila} onClick={alGastos}>
          <CircleDollarSign className="size-6 text-suave" /> Gastos (peajes, estacionamiento)
        </button>
        <button className={fila} onClick={alTema}>
          {oscuro ? <Sun className="size-6 text-suave" /> : <Moon className="size-6 text-suave" />} {oscuro ? 'Pantalla de día (clara)' : 'Pantalla de noche (oscura)'}
        </button>
        {puedeTerminar && (
          <button className={cn(fila, 'text-rojo')} onClick={alTerminar}>
            <XCircle className="size-6" /> Terminar la jornada ahora
          </button>
        )}
        <button className={cn(fila, 'text-suave')} onClick={alSalir}>
          <LogOut className="size-6" /> Salir de esta jornada
        </button>
      </div>
    </Hoja>
  )
}
