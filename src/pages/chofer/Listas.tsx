/**
 * Hojas secundarias del chofer: todas las paradas, lo pendiente de enviar y el menú.
 */
import { CheckCircle2, CircleDollarSign, CloudOff, CloudUpload, List, LogOut, Moon, RefreshCw, Sun, TriangleAlert, XCircle } from 'lucide-react'
import { cn } from '@/lib/cn'
import { hhmm } from '@shared/tiempo'
import { textoMotivo, type MiJornada, type OpChofer, type ParadaChofer } from '@shared/chofer'
import type { ItemCola } from './almacen'
import { cola, type EstadoCola } from './cola'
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
                    <button onClick={() => alElegir(p)} className={cn('flex w-full items-start gap-3 rounded-2xl border-2 border-borde bg-superficie p-3 text-left active:scale-[0.99]', cerrada && 'opacity-75')}>
                      <span
                        className={cn(
                          'flex size-10 shrink-0 items-center justify-center rounded-full font-display text-lg font-bold text-white',
                          p.estado === 'entregada' || p.estado === 'parcial' ? 'bg-verde' : p.estado === 'no_entregada' ? 'bg-rojo' : '',
                        )}
                        style={cerrada ? undefined : { background: j.color }}
                      >
                        {n}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-lg leading-tight font-bold">{p.destino.nombre}</span>
                        <span className="block truncate text-base text-suave">{p.destino.direccion}</span>
                        <span className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                          <span className={cn('rounded-full px-2 py-0.5 font-bold', e.clase)}>{e.texto}</span>
                          <span className="numeros text-suave">{fmtBultos(p.bultos)}</span>
                          {p.salidaReal && cerrada ? (
                            <span className="numeros text-suave">· {horaDe(p.salidaReal)}</span>
                          ) : p.etaLlegada != null ? (
                            <span className="numeros text-suave">· llegada {hhmm(p.etaLlegada)}</span>
                          ) : null}
                          {p.estado === 'no_entregada' && p.motivo && <span className="text-rojo">· {textoMotivo(p.motivo)}</span>}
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

const NOMBRE_OP: Record<OpChofer['tipo'], string> = {
  iniciar: 'Inicio de la jornada',
  llegue: 'Llegada',
  entregada: 'Entrega',
  no_entregada: 'No entregada',
  gasto: 'Gasto',
  terminar: 'Fin de la jornada',
  posiciones: 'Recorrido del GPS',
}

function describir(it: ItemCola, j: MiJornada | null): string {
  const op = it.op
  const parada = 'paradaId' in op && j ? j.vueltas.flatMap((v) => v.paradas).find((p) => p.id === op.paradaId) : null
  if (op.tipo === 'posiciones') return `${NOMBRE_OP.posiciones} (${op.posiciones.length} puntos)`
  return `${NOMBRE_OP[op.tipo]}${parada ? ` · ${parada.destino.nombre}` : ''}${it.foto ? ' · con foto' : ''}`
}

/** Chip de la cabecera: al día / enviando / sin señal. */
export function ChipEnvio({ c, alTocar }: { c: EstadoCola; alTocar: () => void }) {
  const n = c.items.length
  const base = 'flex h-10 items-center gap-1.5 rounded-full px-3 text-sm font-bold active:scale-95'
  if (c.sinSesion)
    return (
      <button onClick={alTocar} className={cn(base, 'bg-rojo/15 text-rojo')}>
        <TriangleAlert className="size-4" /> Código vencido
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
  return (
    <Hoja
      abierta={abierta}
      alCerrar={alCerrar}
      titulo={c.items.length ? `${c.items.length} sin enviar` : 'Todo enviado'}
      subtitulo={
        c.items.length
          ? c.sinConexion
            ? 'No hay señal. Queda guardado en el teléfono y se manda solo cuando vuelva.'
            : 'Mandando lo que hiciste…'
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
        {c.items.map((it, i) => (
          <li key={it.seq} className="flex items-start gap-3 rounded-2xl border-2 border-borde bg-superficie p-3">
            <CloudUpload className={cn('mt-0.5 size-5 shrink-0', i === 0 && c.enviando ? 'animate-pulse text-celeste' : 'text-tenue')} />
            <div className="min-w-0 flex-1">
              <div className="text-base font-semibold">{describir(it, j)}</div>
              <div className="text-sm text-suave">
                {horaDe(new Date(it.op.ts).toISOString())}
                {it.intentos > 0 && ` · ${it.intentos} ${it.intentos === 1 ? 'intento' : 'intentos'}`}
              </div>
            </div>
          </li>
        ))}
        {c.rechazadas.map((it) => (
          <li key={`r${it.seq}`} className="flex items-start gap-3 rounded-2xl border-2 border-rojo/40 bg-rojo/8 p-3">
            <XCircle className="mt-0.5 size-5 shrink-0 text-rojo" />
            <div className="min-w-0 flex-1">
              <div className="text-base font-semibold">{describir(it, j)}</div>
              <div className="text-sm text-rojo">No se pudo guardar: {it.error}. Avisale a logística.</div>
            </div>
          </li>
        ))}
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
