/**
 * El temporizador flotante pegado a cada camión en el mapa: cuánto le falta (segundo a segundo) para
 * llegar a su próximo destino, la velocidad y el atraso. En rojo si va a llegar tarde a la ventana del
 * cliente o al horario del plan. En el cliente, cuánto lleva ahí; sin señal, desde cuándo.
 */
import { MapPin, Timer, WifiOff } from 'lucide-react'
import { cn } from '@/lib/cn'
import { contraPlan } from '@/lib/formato'
import type { DetalleJornada, JornadaVivo } from '@shared/chofer'
import { TEXTO_ESTADO } from '@shared/seguimiento'
import { useAhora } from './datos'
import { colorGrupo, grupoDe } from './filtros'
import { fotoEn } from './repetir'
import { fuenteDe, IconoFuente } from './fuente'

/** 754 s → "12:34"; 3725 s → "1:02:05". */
export function reloj(seg: number): string {
  const s = Math.max(0, Math.round(seg))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const x = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`
}

export const horaCorta = (ms: number) => new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms))
const horaSeg = (ms: number) => new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(ms))

export function nombreCorto(s: string, n = 22) {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s
}

export function ChipCamion({
  j,
  elegido,
  atenuado,
  repetir,
  detalle,
  alTocar,
}: {
  j: JornadaVivo
  elegido: boolean
  atenuado: boolean
  repetir: number | null
  detalle?: DetalleJornada
  alTocar: () => void
}) {
  const ahora = useAhora(1000)
  // Repitiendo el día: cómo estaba a esa hora (después de su último tramo, si ya había terminado, "Terminó").
  const f = repetir != null ? fotoEn(j, detalle, repetir) : null
  const g = f ? f.grupo : grupoDe(j)
  const s = j.seguimiento
  const vel = s?.velocidadKmh ?? (j.ultimaPosicion?.velocidad != null ? Math.round(j.ultimaPosicion.velocidad * 3.6) : null)
  const atraso = j.atrasoMin
  const tarde = (j.proximaVivo?.atrasoMin ?? 0) > 10 || j.proximaVivo?.fueraDeVentana
  const fuente = fuenteDe(j)

  let linea: React.ReactNode
  let rojo = false
  if (f && repetir != null) {
    linea = (
      <span className="numeros">
        {horaSeg(repetir)} · {f.termino != null ? `Terminó ${horaCorta(f.termino)}` : f.estado}
      </span>
    )
  } else if (g === 'termino') {
    linea = <span>Terminó {j.finReal ? horaCorta(Date.parse(j.finReal)) : ''}</span>
  } else if (g === 'sin_senal') {
    rojo = true
    linea = (
      <span className="flex items-center gap-1">
        <WifiOff className="size-3" /> {s ? TEXTO_ESTADO[s.estado] : 'Sin señal'} hace {reloj((ahora - (s?.estadoDesde ?? ahora)) / 1000)}
      </span>
    )
  } else if (g === 'en_cliente' && j.actual) {
    const desde = s?.estadoDesde ?? ahora
    linea = (
      <span className="flex min-w-0 items-center gap-1">
        <MapPin className="size-3 shrink-0" />
        <span className="numeros">{reloj((ahora - desde) / 1000)}</span>
        <span className="truncate">en {nombreCorto(j.actual.nombre)}</span>
      </span>
    )
  } else if (j.proximaVivo?.etaVivo) {
    const falta = (j.proximaVivo.etaVivo - ahora) / 1000
    rojo = !!tarde
    linea = (
      <span className="flex min-w-0 items-center gap-1">
        <Timer className="size-3 shrink-0" />
        <span className="numeros font-bold">{falta > 0 ? reloj(falta) : 'llegando'}</span>
        <span className="opacity-70">→</span>
        <span className="truncate">{nombreCorto(j.proximaVivo.nombre)}</span>
      </span>
    )
  } else if (g === 'cargando') {
    linea = <span>En el depósito{s?.vueltas.at(-1)?.cargaMin != null ? ` · ${Math.round(s.vueltas.at(-1)!.cargaMin!)} min` : ''}</span>
  } else {
    linea = <span>{s ? TEXTO_ESTADO[s.estado] : 'En ruta'}</span>
  }

  return (
    <button
      onClick={(e) => {
        e.stopPropagation()
        alTocar()
      }}
      className={cn(
        'pointer-events-auto relative flex max-w-[15rem] flex-col items-stretch rounded-xl border px-2.5 py-1.5 text-left shadow-flota backdrop-blur-md transition-[opacity,transform] duration-200',
        'border-white/10 bg-[#14161d]/85 text-white',
        rojo && 'border-rojo bg-rojo/90',
        elegido && 'scale-110 ring-2 ring-magenta',
        atenuado && 'opacity-40',
      )}
      style={{ transformOrigin: 'bottom center' }}
    >
      <span className="flex items-center gap-1.5 text-[11px] leading-tight font-semibold">
        <span className="size-2 shrink-0 rounded-full" style={{ background: colorGrupo(g) }} />
        <span className="truncate">{nombreCorto(j.vehiculo, 16)}</span>
        {/* De dónde sale la posición: el rastreador GPS o el teléfono del operario. */}
        {fuente && g !== 'termino' && repetir == null && (
          <span className={cn('shrink-0', fuente === 'rastreador' ? 'text-celeste' : 'opacity-70')} title={fuente === 'rastreador' ? `Posición del rastreador ${j.rastreador?.nombre ?? ''}` : 'Posición del teléfono'}>
            <IconoFuente fuente={fuente} />
          </span>
        )}
        {/* Sin señal o con el GPS apagado, la última velocidad ya no es la de ahora. */}
        {vel != null && g !== 'termino' && g !== 'sin_senal' && repetir == null && <span className="numeros shrink-0 font-normal opacity-80">{vel} km/h</span>}
        {atraso != null && Math.abs(atraso) > 5 && g !== 'termino' && repetir == null && (
          // "106′ antes" / "12′ tarde": el signo solo no decía si era antes o después de lo planeado.
          <span
            className={cn('numeros shrink-0 rounded px-1 text-[10px] font-bold whitespace-nowrap', atraso > 20 ? 'bg-rojo text-white' : atraso > 0 ? 'bg-naranja text-white' : 'bg-celeste/80 text-white')}
            title={contraPlan(atraso, 'lo planeado')}
          >
            <span aria-hidden>
              {Math.abs(atraso)}′ {atraso > 0 ? 'tarde' : 'antes'}
            </span>
            <span className="sr-only">{contraPlan(atraso, 'lo planeado')}</span>
          </span>
        )}
      </span>
      <span className="mt-0.5 text-[11px] leading-tight text-white/90">{linea}</span>
      {/* La flecha apunta al camión (abajo, o arriba si el chip quedó debajo; corrida si el chip se corrió
          de costado) y, si quedó escalonado para no pisar a otro, un palito hasta el camión. */}
      <span
        className={cn(
          'absolute -bottom-1.5 size-3 -translate-x-1/2 rotate-45 border-r border-b in-data-[lado=abajo]:-top-1.5 in-data-[lado=abajo]:bottom-auto in-data-[lado=abajo]:border-t in-data-[lado=abajo]:border-r-0 in-data-[lado=abajo]:border-b-0 in-data-[lado=abajo]:border-l',
          rojo ? 'border-rojo bg-rojo/90' : 'border-white/10 bg-[#14161d]/85',
        )}
        style={{ left: 'calc(50% + var(--flecha-x, 0px))' }}
      />
      <span className="pointer-events-none absolute top-full w-0.5 -translate-x-1/2 rounded-full bg-white/45 in-data-[lado=abajo]:top-auto in-data-[lado=abajo]:bottom-full" style={{ left: 'calc(50% + var(--flecha-x, 0px))', height: 'var(--tallo, 0px)' }} />
    </button>
  )
}
