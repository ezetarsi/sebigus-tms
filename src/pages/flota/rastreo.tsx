/**
 * Piezas de los rastreadores GPS que usan varias pantallas: la lista (con caché corta), el estado de cada uno en palabras
 * y colores, y el selector para ponerle un rastreador a un camión (Planificar, la pantalla de los códigos, En vivo).
 */
import * as Popover from '@radix-ui/react-popover'
import { BatteryCharging, BatteryLow, BatteryMedium, Check, ChevronDown, Loader2, Satellite, SatelliteDish, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ErrorApi, get } from '@/lib/api'
import { cn } from '@/lib/cn'
import { duracion } from '@/lib/formato'
import { ahoraMs } from '@/lib/reloj'
import { confirmar } from '@/ui/Dialogo'
import type { RastreadorVista, RespuestaRastreadores } from '@shared/rastreo'

// ───────────────────────────── La lista ─────────────────────────────

let cache: { cuando: number; datos: Promise<RespuestaRastreadores> } | null = null

/** La lista de rastreadores (se vuelve a pedir si pasaron más de `frescoMs`). */
export function pedirRastreadores(frescoMs = 30_000): Promise<RespuestaRastreadores> {
  if (!cache || Date.now() - cache.cuando > frescoMs) {
    const datos = get<RespuestaRastreadores>('/api/rastreo/rastreadores')
    cache = { cuando: Date.now(), datos }
    datos.catch(() => (cache = null))
  }
  return cache.datos
}

/** Después de dar de alta, asignar o sacar: la próxima lectura va al servidor. */
export const olvidarRastreadores = () => {
  cache = null
}

/** ¿Hay rastreadores activos? (null mientras no se sabe). Para no mostrar el selector a quien todavía no tiene ninguno. */
export function useHayRastreadores(): boolean | null {
  const [hay, setHay] = useState<boolean | null>(null)
  useEffect(() => {
    let vivo = true
    pedirRastreadores()
      .then((r) => vivo && setHay(r.rastreadores.some((x) => x.activo)))
      .catch(() => vivo && setHay(false))
    return () => {
      vivo = false
    }
  }, [])
  return hay
}

// ───────────────────────────── El estado en palabras ─────────────────────────────

export type Senal = { tono: 'verde' | 'naranja' | 'rojo' | 'neutro'; texto: string }

/** "hace 12 s" / "hace 4 min" / "hace 2 h 10 min". */
export function hace(ms: number | null, ahora = ahoraMs()): string {
  if (ms == null) return 'nunca'
  const s = Math.max(0, Math.round((ahora - ms) / 1000))
  if (s < 60) return `hace ${s} s`
  const m = Math.round(s / 60)
  return m < 60 ? `hace ${m} min` : m < 48 * 60 ? `hace ${duracion(m)}` : `hace ${Math.round(m / 1440)} días`
}

/**
 * Cómo está mandando: al día (verde) o callado (naranja un rato, rojo hace mucho) si lo lleva un camión. Sin camión,
 * callado es lo normal (apagado o cargando en el depósito): no se marca como problema.
 */
export function senalDe(r: Pick<RastreadorVista, 'ultimaSenal' | 'activo'> & { jornada?: unknown; cargando?: boolean | null }, ahora = ahoraMs()): Senal {
  if (!r.activo) return { tono: 'neutro', texto: 'Dado de baja' }
  if (!r.ultimaSenal) return { tono: 'neutro', texto: 'Todavía no mandó nada' }
  const min = (ahora - Date.parse(r.ultimaSenal)) / 60_000
  if (min < 6) return { tono: 'verde', texto: 'Mandando' }
  if (!r.jornada) return { tono: 'neutro', texto: r.cargando ? 'Cargando' : 'Guardado' }
  if (min < 60) return { tono: 'naranja', texto: `Callado ${hace(Date.parse(r.ultimaSenal), ahora)}` }
  return { tono: 'rojo', texto: `Callado ${hace(Date.parse(r.ultimaSenal), ahora)}` }
}

export const COLOR_TONO: Record<Senal['tono'], string> = { verde: '#41ab34', naranja: '#f08a01', rojo: '#ef4444', neutro: '#8a8193' }

/** La batería con su ícono (roja si queda poca). */
export function Bateria({ pct, cargando, className }: { pct: number | null; cargando?: boolean | null; className?: string }) {
  if (pct == null) return <span className={cn('text-tenue', className)}>batería ?</span>
  const baja = pct <= 20 && !cargando
  return (
    <span className={cn('inline-flex items-center gap-1 numeros', baja && 'font-semibold text-rojo', className)} title={cargando ? 'Cargando' : undefined}>
      {cargando ? <BatteryCharging className="size-3.5 text-verde" /> : baja ? <BatteryLow className="size-3.5" /> : <BatteryMedium className="size-3.5" />}
      {Math.round(pct)} %
    </span>
  )
}

// ───────────────────────────── El selector ─────────────────────────────

export type CambioRastreador = { rastreadorId: number | null; mover?: boolean }

/**
 * Qué rastreador lleva un camión. Muestra los que hay, libres primero, con dónde están y su batería; si el elegido está
 * en otro camión, pregunta antes de pasarlo. `cambiar` hace el pedido (en Planificar, por la cola del plan).
 */
export function ElegirRastreador({
  actual,
  vehiculo,
  cambiar,
  deshabilitado = false,
  className,
}: {
  actual: { id: number; nombre: string } | null
  vehiculo: string
  cambiar: (c: CambioRastreador) => Promise<unknown>
  deshabilitado?: boolean
  className?: string
}) {
  const [abierto, setAbierto] = useState(false)
  const [lista, setLista] = useState<RespuestaRastreadores | null>(null)
  const [ocupado, setOcupado] = useState<number | 'sacar' | null>(null)

  useEffect(() => {
    if (!abierto) return
    let vivo = true
    pedirRastreadores(5_000)
      .then((r) => vivo && setLista(r))
      .catch((e: Error) => vivo && toast.error(e.message))
    return () => {
      vivo = false
    }
  }, [abierto])

  const hacer = async (c: CambioRastreador, cual: number | 'sacar') => {
    setOcupado(cual)
    try {
      await cambiar(c)
      olvidarRastreadores()
      setAbierto(false)
      toast.success(c.rastreadorId == null ? `${vehiculo} quedó sin rastreador` : `${vehiculo} lleva ${lista?.rastreadores.find((r) => r.id === c.rastreadorId)?.nombre ?? 'el rastreador'}`)
    } catch (e) {
      const d = e instanceof ErrorApi ? (e.detalle as { ocupadoEn?: { vehiculo: string } } | undefined) : undefined
      if (e instanceof ErrorApi && e.status === 409 && d?.ocupadoEn && c.rastreadorId != null && !c.mover) {
        setOcupado(null)
        const nombre = lista?.rastreadores.find((r) => r.id === c.rastreadorId)?.nombre ?? 'Ese rastreador'
        const si = await confirmar({
          titulo: `¿Pasás ${nombre} al ${vehiculo}?`,
          descripcion: `Hoy lo tiene el ${d.ocupadoEn.vehiculo}: ese camión queda sin rastreador (lo que ya mandó le queda).`,
          aceptar: 'Pasarlo',
        })
        if (si) await hacer({ ...c, mover: true }, cual)
        return
      }
      toast.error((e as Error).message)
    } finally {
      setOcupado(null)
    }
  }

  const ahora = ahoraMs()
  const activos = (lista?.rastreadores ?? []).filter((r) => r.activo)
  // Los libres primero, después los que están en otro camión; por nombre.
  const ordenados = [...activos].sort((a, b) => Number(!!a.jornada && a.id !== actual?.id) - Number(!!b.jornada && b.id !== actual?.id) || a.nombre.localeCompare(b.nombre, 'es', { numeric: true }))

  return (
    <Popover.Root open={abierto} onOpenChange={setAbierto}>
      <Popover.Trigger asChild disabled={deshabilitado}>
        <button
          type="button"
          className={cn(
            'inline-flex h-7 min-w-0 items-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition disabled:cursor-default disabled:opacity-70',
            actual ? 'border-celeste/40 bg-celeste/10 text-celeste hover:bg-celeste/15' : 'border-dashed border-borde text-suave hover:border-celeste/50 hover:text-texto',
            className,
          )}
          aria-label={actual ? `Rastreador ${actual.nombre}: cambiarlo` : 'Elegir el rastreador GPS'}
        >
          <Satellite className="size-3.5 shrink-0" />
          <span className="truncate">{actual ? actual.nombre : 'Elegir rastreador'}</span>
          {!deshabilitado && <ChevronDown className="size-3 shrink-0 opacity-70" />}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} align="start" className="z-50 max-h-[60vh] w-80 overflow-y-auto rounded-xl border border-borde bg-superficie p-1.5 shadow-flota">
          <div className="px-2 pt-1 pb-1.5 text-[11px] font-semibold tracking-wide text-tenue uppercase">Rastreador del {vehiculo}</div>
          {!lista && (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-suave">
              <Loader2 className="size-3.5 animate-spin text-magenta" /> Buscando los rastreadores…
            </div>
          )}
          {lista && !activos.length && (
            <div className="flex items-start gap-2 px-2 py-3 text-xs text-suave">
              <SatelliteDish className="mt-0.5 size-4 shrink-0 text-tenue" />
              Todavía no hay rastreadores: se dan de alta en Flota › Rastreadores GPS.
            </div>
          )}
          {ordenados.map((r) => {
            const enOtro = r.jornada && r.id !== actual?.id ? r.jornada : null
            const s = senalDe(r, ahora)
            return (
              <button
                key={r.id}
                type="button"
                disabled={ocupado != null}
                onClick={() => (r.id === actual?.id ? setAbierto(false) : void hacer({ rastreadorId: r.id }, r.id))}
                className={cn('flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-superficie-2 disabled:opacity-60', r.id === actual?.id && 'bg-celeste/10')}
              >
                <span className="relative flex size-7 shrink-0 items-center justify-center rounded-lg bg-superficie-2">
                  {ocupado === r.id ? <Loader2 className="size-3.5 animate-spin text-magenta" /> : <Satellite className="size-3.5 text-suave" />}
                  <span className={cn('absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-superficie', s.tono === 'verde' && 'latido')} style={{ background: COLOR_TONO[s.tono] }} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {r.nombre}
                    {r.id === actual?.id && <Check className="size-3.5 text-celeste" />}
                  </span>
                  <span className="block truncate text-[11px] text-tenue">
                    {enOtro ? (
                      <span className="text-naranja">En el {enOtro.vehiculo}</span>
                    ) : (
                      <>{s.tono === 'verde' ? `Libre · mandó ${hace(r.ultimaSenal ? Date.parse(r.ultimaSenal) : null, ahora)}` : r.ultimaSenal && r.activo ? `Libre · ${s.texto.toLowerCase()}` : s.texto}</>
                    )}
                  </span>
                </span>
                <Bateria pct={r.bateria} cargando={r.cargando} className="shrink-0 text-[11px] text-suave" />
              </button>
            )
          })}
          {actual && (
            <button
              type="button"
              disabled={ocupado != null}
              onClick={() => void hacer({ rastreadorId: null }, 'sacar')}
              className="mt-1 flex w-full items-center gap-2 rounded-lg border-t border-borde px-2 py-2 text-left text-xs text-suave hover:bg-superficie-2 hover:text-texto disabled:opacity-60"
            >
              {ocupado === 'sacar' ? <Loader2 className="size-3.5 animate-spin" /> : <X className="size-3.5" />}
              Sacarle el rastreador (vuelve al depósito)
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
