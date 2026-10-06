/**
 * Paneles de En vivo: la barra de filtros, la tarjeta de cada camión en la lista, el panel del
 * camión elegido (todo lo que se sabe de él ahora), el feed de alertas, las capas del mapa y la barra
 * para repetir el día.
 */
import * as Popover from '@radix-ui/react-popover'
import {
  AlertTriangle,
  BatteryLow,
  BatteryMedium,
  BellRing,
  Camera,
  Check,
  CircleCheck,
  Crosshair,
  Flag,
  Gauge,
  History,
  Info,
  Layers,
  MapPin,
  Navigation,
  Pause,
  Phone,
  Play,
  Radio,
  Receipt,
  Route,
  Satellite,
  Search,
  Signal,
  SignalZero,
  Siren,
  Smartphone,
  Timer,
  Truck,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { put } from '@/lib/api'
import { cn } from '@/lib/cn'
import { ElegirRastreador } from '../flota/rastreo'
import { bateriaTelefono, COLOR_ESTADO_RASTREADOR, estadoRastreador, fuenteDe, IconoFuente, rastreadorVigente } from './fuente'
import { contraPlan, duracion, hhmm, minutos, pesosCorto, plural } from '@/lib/formato'
import { pesosExactos } from '../chofer/numeros'
import { Insignia } from '@/ui/Insignia'
import { TIPOS_GASTO, type AlertaVivo, type DetalleJornada, type JornadaVivo } from '@shared/chofer'
import { TEXTO_ESTADO, type EstadoSeguimiento } from '@shared/seguimiento'
import { horaCorta, nombreCorto, reloj } from './ChipCamion'
import { useAhora, type Aviso } from './datos'
import { soloAlertas as soloLasAlertas } from './feed'
import { CAPAS, colorGrupo, GRUPOS, grupoDe, hayFiltros, type Capas, type Filtros, type GrupoEstado } from './filtros'
import type { FotoRepeticion } from './repetir'
import { LineaTiempo } from './LineaTiempo'

// ───────────────────────────── Filtros ─────────────────────────────

export function BarraFiltros({
  jornadas,
  filtros,
  cambiar,
  limpiar,
  visibles,
  grupo = grupoDe,
  repitiendo = null,
}: {
  jornadas: JornadaVivo[]
  filtros: Filtros
  cambiar: (f: Partial<Filtros>) => void
  limpiar: () => void
  visibles: number
  /** El estado de cada camión que cuentan (y filtran) los chips: el de ahora o, repitiendo el día, el de esa hora. */
  grupo?: (j: JornadaVivo) => GrupoEstado
  /** La hora que se está repitiendo, si se repite el día. */
  repitiendo?: number | null
}) {
  const transportistas = useMemo(() => [...new Set(jornadas.map((j) => j.transportista ?? '—'))].sort(), [jornadas])
  const zonas = useMemo(() => [...new Set(jornadas.map((j) => j.zona).filter((z): z is string => !!z))].sort(), [jornadas])
  const cuenta = (g: GrupoEstado) => jornadas.filter((j) => grupo(j) === g).length
  const alternar = <T,>(lista: T[], x: T) => (lista.includes(x) ? lista.filter((y) => y !== x) : [...lista, x])
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-tenue" />
        <input
          value={filtros.texto}
          onChange={(e) => cambiar({ texto: e.target.value })}
          placeholder="Buscar camión, chofer, patente, cliente…"
          className="h-8 w-full rounded-lg border border-borde bg-superficie-2/60 pr-7 pl-8 text-xs outline-none placeholder:text-tenue focus:border-celeste/60"
        />
        {filtros.texto && (
          <button onClick={() => cambiar({ texto: '' })} className="absolute top-1/2 right-2 -translate-y-1/2 text-tenue hover:text-texto" aria-label="Borrar búsqueda">
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {repitiendo != null && (
          <span className="flex h-6 items-center gap-1 rounded-full bg-magenta/15 px-2 text-[11px] font-semibold text-magenta" title="Repitiendo el día: los estados (y a quiénes muestra tocar uno) son los de esa hora">
            <History className="size-3" />
            <span className="numeros">{horaCorta(repitiendo)}</span>
          </span>
        )}
        {GRUPOS.map((g) => {
          const n = cuenta(g.id)
          const activo = filtros.estados.includes(g.id)
          if (!n && !activo) return null
          return (
            <button
              key={g.id}
              onClick={() => cambiar({ estados: alternar(filtros.estados, g.id) })}
              className={cn('flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition', activo ? 'border-transparent bg-texto text-fondo' : 'border-borde text-suave hover:text-texto')}
            >
              <span className="size-1.5 rounded-full" style={{ background: g.color }} />
              {g.texto}
              <span className="numeros opacity-70">{n}</span>
            </button>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Desplegable
          texto={filtros.transportistas.length ? `${filtros.transportistas.length} transportista${filtros.transportistas.length > 1 ? 's' : ''}` : 'Transportista'}
          activo={!!filtros.transportistas.length}
          opciones={transportistas.map((t) => ({ id: t, texto: t, elegido: filtros.transportistas.includes(t) }))}
          alElegir={(t) => cambiar({ transportistas: alternar(filtros.transportistas, t) })}
          vacio="Este día no hay camiones: no hay transportistas para elegir."
        />
        {zonas.length > 0 && (
          <Desplegable
            texto={filtros.zona ?? 'Zona'}
            activo={!!filtros.zona}
            opciones={zonas.map((z) => ({ id: z, texto: z, elegido: filtros.zona === z }))}
            alElegir={(z) => cambiar({ zona: filtros.zona === z ? null : z })}
            vacio="Este día no hay zonas para elegir."
          />
        )}
        <Desplegable
          texto={filtros.jornadas.length ? `${filtros.jornadas.length} jornada${filtros.jornadas.length > 1 ? 's' : ''}` : 'Jornadas'}
          activo={!!filtros.jornadas.length}
          opciones={jornadas.map((j) => ({ id: String(j.id), texto: j.vehiculo, elegido: filtros.jornadas.includes(j.id), color: j.color }))}
          alElegir={(id) => cambiar({ jornadas: alternar(filtros.jornadas, Number(id)) })}
          vacio="Este día no hay jornadas confirmadas."
        />
        <Conmutador activo={filtros.conAlertas} alCambiar={(v) => cambiar({ conAlertas: v })}>
          Con alertas
        </Conmutador>
        <Conmutador activo={filtros.atrasados} alCambiar={(v) => cambiar({ atrasados: v })}>
          Atrasados
        </Conmutador>
        {hayFiltros(filtros) && (
          <button onClick={limpiar} className="ml-auto h-6 rounded-full px-2 text-[11px] text-magenta hover:bg-magenta/10">
            Limpiar · {visibles} de {jornadas.length}
          </button>
        )}
      </div>
    </div>
  )
}

function Conmutador({ activo, alCambiar, children }: { activo: boolean; alCambiar: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <button onClick={() => alCambiar(!activo)} className={cn('h-6 rounded-full border px-2 text-[11px] font-medium transition', activo ? 'border-magenta/50 bg-magenta/15 text-magenta' : 'border-borde text-suave hover:text-texto')}>
      {children}
    </button>
  )
}

function Desplegable({
  texto,
  activo,
  opciones,
  alElegir,
  vacio,
}: {
  texto: string
  activo: boolean
  opciones: { id: string; texto: string; elegido: boolean; color?: string }[]
  alElegir: (id: string) => void
  /** Lo que se lee cuando no hay nada para elegir (un día sin jornadas): no una caja vacía. */
  vacio: string
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button className={cn('h-6 max-w-40 truncate rounded-full border px-2 text-[11px] font-medium transition', activo ? 'border-celeste/50 bg-celeste/15 text-celeste' : 'border-borde text-suave hover:text-texto', !opciones.length && 'opacity-60')}>{texto} ▾</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} align="start" className="z-50 max-h-72 min-w-48 overflow-y-auto rounded-xl border border-borde bg-superficie p-1 shadow-flota">
          {!opciones.length && (
            <div className="flex max-w-60 items-start gap-2 px-2 py-2 text-xs text-suave">
              <Info className="mt-0.5 size-3.5 shrink-0 text-tenue" />
              {vacio}
            </div>
          )}
          {opciones.map((o) => (
            <button key={o.id} onClick={() => alElegir(o.id)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-superficie-2">
              <span className={cn('flex size-4 items-center justify-center rounded border', o.elegido ? 'border-magenta bg-magenta text-white' : 'border-borde')}>{o.elegido && <Check className="size-3" />}</span>
              {o.color && <span className="size-2 rounded-full" style={{ background: o.color }} />}
              <span className="truncate">{o.texto}</span>
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function BotonCapas({ capas, cambiar }: { capas: Capas; cambiar: (c: Partial<Capas>) => void }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button className="vidrio flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-texto shadow-flota hover:bg-superficie-2">
          <Layers className="size-4" /> Capas
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} align="end" className="z-50 w-64 rounded-xl border border-borde bg-superficie p-1.5 shadow-flota">
          {CAPAS.map((c) => (
            <button key={c.id} onClick={() => cambiar({ [c.id]: !capas[c.id] })} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-superficie-2">
              <span className={cn('relative h-4 w-7 rounded-full transition', capas[c.id] ? 'bg-verde' : 'bg-superficie-2 ring-1 ring-borde')}>
                <span className={cn('absolute top-0.5 size-3 rounded-full bg-white transition-all', capas[c.id] ? 'left-3.5' : 'left-0.5')} />
              </span>
              {c.texto}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

// ───────────────────────────── Tarjeta de la lista ─────────────────────────────

export function hace(ms: number | null | undefined, ahora: number): string {
  if (!ms) return 'nunca'
  const s = Math.max(0, Math.round((ahora - ms) / 1000))
  if (s < 60) return `hace ${s} s`
  const m = Math.round(s / 60)
  return m < 60 ? `hace ${m} min` : `hace ${duracion(m)}`
}

/**
 * Cuánto se aprietan las tarjetas de la pantalla de control para que entren todas: 0, compactas; 1, sin
 * la línea de la próxima parada (el fin pasa al renglón del avance); 2, en dos renglones.
 */
export type Apretada = 0 | 1 | 2

/**
 * La tarjeta de cada camión. `compacta`: la de la pantalla de control (entran los camiones del día
 * enteros, con lo que importa de lejos; la alerta más grave va en el renglón del chofer, así la
 * tarjeta no crece cuando aparece una). `apretada`: cuánto se aprieta si igual no entran. `foto`: cómo
 * estaba a la hora que se está repitiendo (no lo de ahora).
 */
export function TarjetaCamion({ j, elegida, alElegir, compacta = false, apretada = 0, foto = null }: { j: JornadaVivo; elegida: boolean; alElegir: () => void; compacta?: boolean; apretada?: Apretada; foto?: FotoRepeticion | null }) {
  const ahora = useAhora(1000)
  const g = foto ? foto.grupo : grupoDe(j)
  const s = j.seguimiento
  const terminada = g === 'termino'
  const senal = s?.ultimaSenal ?? (j.ultimaPosicion ? Date.parse(j.ultimaPosicion.ts) : null)
  const viejo = senal ? ahora - senal > 90_000 : false
  // La del teléfono; la del rastreador (si lleva uno) va aparte, con su ícono.
  const bateria = bateriaTelefono(j)
  const fuente = fuenteDe(j)
  const rastreador = rastreadorVigente(j)
  const atraso = j.atrasoMin
  const pagado = Math.min(1.4, j.pagoConsumidoMin / j.pagasMin)
  const fin = j.finProyectado != null ? Math.min(1.4, (j.finProyectado - j.inicioMin) / j.pagasMin) : null
  const conteo = foto ?? { entregadas: j.paradas.entregadas + j.paradas.parciales, noEntregadas: j.paradas.noEntregadas, cerradas: j.paradas.cerradas, total: j.paradas.total }
  const atrasoChip =
    !foto && atraso != null && Math.abs(atraso) > 5 && !terminada ? (
      <span className={cn('numeros shrink-0 font-semibold', atraso > 20 ? 'text-rojo' : atraso > 0 ? 'text-naranja' : 'text-celeste')}>
        {atraso > 0 ? '+' : '−'}
        {duracion(Math.abs(atraso))}
      </span>
    ) : null
  const chofer = `${j.chofer ?? 'Chofer sin nombre'}${j.transportista ? ` · ${j.transportista}` : ''}`
  const estado = (
    <span className="flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: `${colorGrupo(g)}26`, color: colorGrupo(g) }}>
      <span className={cn('size-1.5 rounded-full', !foto && g !== 'termino' && g !== 'sin_iniciar' && 'latido')} style={{ background: colorGrupo(g) }} />
      {foto ? foto.estado : textoGrupo(g, s?.estado)}
      {!foto && s?.velocidadKmh != null && g === 'en_ruta' && <span className="numeros font-normal">· {s.velocidadKmh} km/h</span>}
    </span>
  )
  const avance = (
    <>
      <div className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-superficie-2">
        <div className="h-full bg-verde" style={{ width: `${(conteo.entregadas / Math.max(1, conteo.total)) * 100}%` }} />
        <div className="h-full bg-rojo" style={{ width: `${(conteo.noEntregadas / Math.max(1, conteo.total)) * 100}%` }} />
      </div>
      <span className="numeros shrink-0 text-[11px] font-semibold">
        {conteo.cerradas}/{conteo.total}
      </span>
    </>
  )
  const termino = <>Terminó {j.finReal ? horaCorta(Date.parse(j.finReal)) : ''}</>

  if (compacta) {
    // Las alertas son de ahora: repitiendo el día (o ya terminado) va el chofer.
    const alertas = foto || terminada ? [] : j.alertas
    const finCorto = foto ? (
      foto.termino != null ? <>terminó {horaCorta(foto.termino)}</> : <>A las {horaCorta(foto.t)}</>
    ) : terminada ? (
      termino
    ) : (
      <>
        Fin {j.finProyectado != null ? hhmm(j.finProyectado) : '—'}
        {j.extraPagaProyectadaMin > 0 && <b className="text-rojo"> · +{duracion(j.extraPagaProyectadaMin)}</b>}
      </>
    )
    return (
      <button
        onClick={alElegir}
        title={chofer}
        className={cn(
          'relative w-full overflow-hidden rounded-xl border bg-superficie/70 text-left transition hover:bg-superficie',
          apretada === 2 ? 'px-2 py-1.5 pl-3.5' : 'p-2 pl-3.5',
          elegida ? 'border-transparent ring-2 ring-magenta/70' : 'border-borde',
        )}
      >
        <span className="absolute inset-y-0 left-0 w-1.5" style={{ background: j.color }} />
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1 truncate font-display text-[15px] leading-tight font-semibold">{j.vehiculo}</div>
          {rastreador && !terminada && (
            <span title={`Lleva el rastreador ${rastreador.nombre}${fuente === 'rastreador' ? ' (la posición sale de él)' : ''}`} className={cn('shrink-0', fuente === 'rastreador' ? 'text-celeste' : 'text-tenue')}>
              <Satellite className="size-3.5" />
            </span>
          )}
          {apretada === 2 && (
            <span className="numeros shrink-0 text-[11px] font-semibold">
              {conteo.cerradas}/{conteo.total}
            </span>
          )}
          {apretada === 2 && atrasoChip && <span className="text-[11px]">{atrasoChip}</span>}
          {estado}
        </div>
        {alertas.length > 0 ? <AlertaEnLinea alertas={alertas} /> : <div className="truncate text-[11px] leading-4 text-suave">{chofer}</div>}
        {apretada < 2 && (
          <div className="mt-1.5 flex items-center gap-2">
            {avance}
            {atrasoChip && <span className="text-[11px]">{atrasoChip}</span>}
            {apretada === 1 && <span className="numeros ml-1 shrink-0 text-[11px] text-suave">{finCorto}</span>}
          </div>
        )}
        {apretada === 0 &&
          (foto ? (
            <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-suave">
              <History className="size-3.5 shrink-0" />
              <span className="numeros">
                A las {horaCorta(foto.t)}
                {foto.termino != null && <> · terminó {horaCorta(foto.termino)}</>}
              </span>
            </div>
          ) : terminada ? (
            <div className="numeros mt-1.5 text-[11px] text-suave">{termino}</div>
          ) : (
            <div className="mt-1.5 flex items-center gap-1.5 text-[11px]">
              <LineaProxima j={j} g={g} ahora={ahora} />
              <span className="numeros ml-auto shrink-0 text-suave">{finCorto}</span>
            </div>
          ))}
      </button>
    )
  }

  return (
    <button
      onClick={alElegir}
      className={cn('relative w-full overflow-hidden rounded-xl border bg-superficie/70 p-2.5 pl-3.5 text-left transition hover:bg-superficie', elegida ? 'border-transparent ring-2 ring-magenta/70' : 'border-borde')}
    >
      <span className="absolute inset-y-0 left-0 w-1.5" style={{ background: j.color }} />
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-display text-sm font-semibold">{j.vehiculo}</div>
          <div className="truncate text-[11px] text-suave">
            {chofer}
            {j.zona ? ` · ${j.zona}` : ''}
          </div>
        </div>
        {estado}
      </div>

      <div className="mt-2 flex items-center gap-2">{avance}</div>

      {foto ? (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-suave">
          <History className="size-3.5 shrink-0" />
          <span className="numeros">
            A las {horaCorta(foto.t)}
            {foto.termino != null && <> · terminó {horaCorta(foto.termino)}</>}
          </span>
        </div>
      ) : (
        <>
          {!terminada && (
            <div className="mt-1.5 flex items-center gap-1.5 text-[11px]">
              <LineaProxima j={j} g={g} ahora={ahora} />
            </div>
          )}

          <div className="mt-1.5 grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 text-[11px] text-suave">
            <div className="min-w-0">
              <div className="flex items-center justify-between">
                <span className="numeros">
                  {terminada ? (
                    termino
                  ) : (
                    <>
                      Fin {j.finProyectado != null ? hhmm(j.finProyectado) : '—'}
                      {j.finPlan != null && <span className="text-tenue"> (plan {hhmm(j.finPlan)})</span>}
                    </>
                  )}
                </span>
                {atrasoChip}
              </div>
              <BandaPagas pagado={pagado} fin={terminada ? null : fin} />
            </div>
            <div className="flex flex-col items-end gap-0.5">
              <span
                className={cn('flex items-center gap-1', viejo && !terminada ? 'font-semibold text-rojo' : '')}
                title={fuente === 'rastreador' ? `Posición del rastreador ${rastreador?.nombre ?? ''}` : fuente ? 'Posición del teléfono (app del chofer)' : undefined}
              >
                {viejo && !terminada ? <SignalZero className="size-3" /> : fuente ? <IconoFuente fuente={fuente} /> : <Signal className="size-3" />}
                <span className="numeros">{senal ? hace(senal, ahora) : 'sin GPS'}</span>
              </span>
              {rastreador ? (
                <span className="flex items-center gap-2">
                  {rastreador.bateria != null && (
                    <span className={cn('flex items-center gap-0.5', rastreador.bateria <= 20 && !rastreador.cargando && 'font-semibold text-rojo')} title={`Batería del rastreador ${rastreador.nombre}`}>
                      <Satellite className="size-3" />
                      <span className="numeros">{Math.round(rastreador.bateria)} %</span>
                    </span>
                  )}
                  {bateria != null && (
                    <span className={cn('flex items-center gap-0.5', bateria <= 20 && 'font-semibold text-rojo')} title="Batería del teléfono">
                      <Smartphone className="size-3" />
                      <span className="numeros">{Math.round(bateria)} %</span>
                    </span>
                  )}
                </span>
              ) : (
                bateria != null && (
                  <span className={cn('flex items-center gap-1', bateria <= 20 && 'font-semibold text-rojo')}>
                    {bateria <= 20 ? <BatteryLow className="size-3" /> : <BatteryMedium className="size-3" />}
                    <span className="numeros">{Math.round(bateria)} %</span>
                  </span>
                )
              )}
            </div>
          </div>

          {j.alertas.length > 0 && !terminada && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {j.alertas.slice(0, 2).map((a) => (
                <Insignia key={a.clave} tono={a.nivel === 'grave' ? 'rojo' : a.nivel === 'atencion' ? 'naranja' : 'celeste'} className="max-w-full">
                  <IconoAlerta a={a} /> <span className="truncate">{a.texto}</span>
                </Insignia>
              ))}
              {j.alertas.length > 2 && <Insignia>+{j.alertas.length - 2}</Insignia>}
            </div>
          )}
        </>
      )}
    </button>
  )
}

/** Lo que dice la etiqueta del estado: sin señal, con el porqué si se sabe (el GPS apagado, la app cerrada). */
export function textoGrupo(g: GrupoEstado, estado: EstadoSeguimiento | undefined): string {
  if (g === 'sin_senal' && (estado === 'gps_apagado' || estado === 'app_cerrada')) return TEXTO_ESTADO[estado]
  return GRUPOS.find((x) => x.id === g)!.texto
}

/** A dónde va y en cuánto llega (o cuánto lleva en el cliente). */
function LineaProxima({ j, g, ahora }: { j: JornadaVivo; g: GrupoEstado; ahora: number }) {
  const s = j.seguimiento
  if (g === 'en_cliente' && j.actual)
    return (
      <span className="flex min-w-0 items-center gap-1 text-naranja">
        <MapPin className="size-3.5 shrink-0" /> <span className="numeros">{reloj((ahora - (s?.estadoDesde ?? ahora)) / 1000)}</span> <span className="truncate">en {j.actual.nombre}</span>
      </span>
    )
  if (!j.proximaVivo) return null
  return (
    <span className={cn('flex min-w-0 items-center gap-1', (j.proximaVivo.atrasoMin ?? 0) > 10 || j.proximaVivo.fueraDeVentana ? 'text-rojo' : 'text-texto')}>
      <Timer className="size-3.5 shrink-0" />
      <span className="numeros font-semibold">{j.proximaVivo.etaVivo ? (j.proximaVivo.etaVivo > ahora ? reloj((j.proximaVivo.etaVivo - ahora) / 1000) : 'llegando') : '—'}</span>
      <span className="truncate">→ {j.proximaVivo.nombre}</span>
      {j.proximaVivo.etaVivo && <span className="numeros shrink-0 text-suave">({horaCorta(j.proximaVivo.etaVivo)})</span>}
    </span>
  )
}

/** La banda de las 8 h: lo consumido y hasta dónde se proyecta (la extra en rojo). */
function BandaPagas({ pagado, fin }: { pagado: number; fin: number | null }) {
  const escala = (x: number) => `${(Math.min(1.4, Math.max(0, x)) / 1.4) * 100}%`
  return (
    <div className="relative mt-1 h-1.5 overflow-hidden rounded-full bg-superficie-2" title="Horas pagas: consumidas y proyectadas">
      {fin != null && <div className={cn('absolute inset-y-0 left-0 rounded-full', fin > 1 ? 'bg-rojo/35' : 'bg-celeste/25')} style={{ width: escala(fin) }} />}
      <div className={cn('absolute inset-y-0 left-0 rounded-full', pagado > 1 ? 'bg-rojo' : 'bg-celeste')} style={{ width: escala(pagado) }} />
      <div className="absolute inset-y-0 w-px bg-texto/60" style={{ left: escala(1) }} />
    </div>
  )
}

export function IconoAlerta({ a }: { a: Pick<AlertaVivo, 'nivel'> }) {
  if (a.nivel === 'grave') return <Siren className="size-3 shrink-0" />
  if (a.nivel === 'atencion') return <AlertTriangle className="size-3 shrink-0" />
  return <Info className="size-3 shrink-0" />
}

const GRAVEDAD: Record<AlertaVivo['nivel'], number> = { info: 0, atencion: 1, grave: 2 }

/** La más grave de las alertas de un camión (la primera, si empatan). */
export const alertaMasGrave = (alertas: AlertaVivo[]): AlertaVivo => alertas.reduce((m, x) => (GRAVEDAD[x.nivel] > GRAVEDAD[m.nivel] ? x : m))

/**
 * La alerta más grave de un camión en un renglón, y cuántas más tiene: en la pantalla de control va en
 * lugar del chofer, así la tarjeta mide lo mismo con alertas o sin ellas (y entran todas).
 */
function AlertaEnLinea({ alertas }: { alertas: AlertaVivo[] }) {
  const a = alertaMasGrave(alertas)
  return (
    <div className="flex min-w-0 items-center gap-1 text-[11px] leading-4 font-semibold" title={alertas.map((x) => x.texto).join('\n')}>
      <span className={cn('flex min-w-0 items-center gap-1 rounded-full px-1.5', a.nivel === 'grave' ? 'bg-rojo/15 text-rojo' : a.nivel === 'atencion' ? 'bg-naranja/15 text-naranja' : 'bg-celeste/15 text-celeste')}>
        <IconoAlerta a={a} />
        <span className="truncate">{a.texto}</span>
      </span>
      {alertas.length > 1 && <span className="numeros shrink-0 rounded-full bg-superficie-2 px-1.5 font-medium text-suave">+{alertas.length - 1}</span>}
    </div>
  )
}

// ───────────────────────────── Panel del camión elegido ─────────────────────────────

const TIPO_GASTO: Record<string, string> = Object.fromEntries(TIPOS_GASTO.map((t) => [t.id, t.texto]))

const TEXTO_HITO: Record<string, string> = {
  llegada_deposito: 'Llegó al depósito',
  salida_deposito: 'Salió del depósito',
  regreso_deposito: 'Volvió al depósito',
  llegada_parada: 'Llegó',
  salida_parada: 'Salió',
  parada_no_planificada: 'Parada no planificada',
  desvio: 'Desvío de la ruta',
  exceso_velocidad: 'Exceso de velocidad',
  sin_senal: 'Sin señal',
  gps_apagado: 'GPS apagado',
  app_cerrada: 'App cerrada',
  fuera_de_secuencia: 'Fuera de secuencia',
  tramo: 'Tramo',
}

/**
 * El camión elegido. `repetir`: la hora que se está repitiendo ("Repetir el día"); la línea de tiempo
 * la sigue, igual que el mapa (los datos de la izquierda son los de ahora).
 */
export function PanelCamion({
  j,
  d,
  repetir = null,
  seguir,
  alSeguir,
  alCerrar,
  rastreadorEditable = false,
}: {
  j: JornadaVivo
  d: DetalleJornada | undefined
  repetir?: number | null
  seguir: boolean
  alSeguir: () => void
  alCerrar: () => void
  /** Se puede cambiar el rastreador: quien puede editar, el día de la jornada (al cargar se entrega). */
  rastreadorEditable?: boolean
}) {
  const ahora = useAhora(1000)
  const [pestana, setPestana] = useState<'tiempo' | 'hitos'>('tiempo')
  const s = j.seguimiento
  const g = grupoDe(j)
  const senal = s?.ultimaSenal ?? (j.ultimaPosicion ? Date.parse(j.ultimaPosicion.ts) : null)
  const l = s?.ultimoLatido
  const fuente = fuenteDe(j)
  const er = estadoRastreador(j, ahora)
  const cambiaRastreador = rastreadorEditable && j.estado !== 'terminada'
  const v1 = s?.vueltas[0]
  const hitos = (d?.hitos ?? []).filter((h) => h.tipo !== 'tramo').slice().reverse()
  const nombreParada = (id: number | null) => (id != null ? d?.paradas.find((p) => p.id === id)?.nombre : null)
  return (
    <div className="flex h-full min-h-0">
      <div className="w-[300px] shrink-0 overflow-y-auto border-r border-borde p-3.5">
        <div className="flex items-start gap-2">
          <span className="mt-1 size-3 shrink-0 rounded-full" style={{ background: j.color }} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-display text-base font-semibold">{j.vehiculo}</div>
            <div className="truncate text-xs text-suave">
              {j.chofer ?? 'Chofer sin nombre'} · {j.transportista ?? '—'}
              {j.patente ? ` · ${j.patente}` : ''}
            </div>
          </div>
          <button onClick={alCerrar} className="rounded-lg p-1 text-tenue hover:bg-superficie-2 hover:text-texto" aria-label="Cerrar">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-2.5 flex gap-1.5">
          <button onClick={alSeguir} className={cn('flex h-7 flex-1 items-center justify-center gap-1.5 rounded-lg text-xs font-medium', seguir ? 'bg-magenta text-white' : 'border border-borde hover:bg-superficie-2')}>
            <Crosshair className="size-3.5" /> {seguir ? 'Siguiendo' : 'Seguir'}
          </button>
          {j.telefono && (
            <a href={`tel:${j.telefono.replace(/[^\d+]/g, '')}`} className="flex h-7 items-center gap-1.5 rounded-lg border border-borde px-2.5 text-xs font-medium hover:bg-superficie-2">
              <Phone className="size-3.5" /> Llamar
            </a>
          )}
          {j.codigo && j.estado !== 'terminada' && <span className="numeros flex h-7 items-center rounded-lg bg-superficie-2 px-2 text-[11px] text-suave" title="Código del chofer">#{j.codigo}</span>}
        </div>
        <dl className="mt-3 space-y-2 text-xs">
          <Dato icono={<Radio className="size-3.5" />} etiqueta="Estado">
            <span className="font-semibold" style={{ color: colorGrupo(g) }}>
              {s ? TEXTO_ESTADO[s.estado] : GRUPOS.find((x) => x.id === g)!.texto}
            </span>
            {s?.estadoDesde && <span className="text-suave"> · {hace(s.estadoDesde, ahora).replace('hace ', 'hace ')}</span>}
          </Dato>
          <Dato icono={<Gauge className="size-3.5" />} etiqueta="Velocidad">
            <span className="numeros">
              {s?.velocidadKmh ?? '—'} km/h <span className="text-suave">· máx {s?.velMaxKmh ?? 0} · prom {s?.velPromKmh ?? 0}</span>
            </span>
          </Dato>
          <Dato
            icono={senal && ahora - senal > 90_000 ? <SignalZero className="size-3.5 text-rojo" /> : fuente ? <IconoFuente fuente={fuente} className="size-3.5" /> : <Signal className="size-3.5" />}
            etiqueta={fuente === 'rastreador' ? `Señal · del rastreador ${j.rastreador?.nombre ?? ''}` : fuente ? 'Señal · del teléfono' : 'Señal'}
          >
            <span className="numeros">{hace(senal, ahora)}</span>
            {l && (
              <span className="text-suave">
                {' '}
                · {fuente === 'rastreador' ? 'teléfono: ' : ''}
                {l.red ?? '—'} · {l.bateria != null ? `${Math.round(l.bateria)} %` : 'batería ?'}
                {l.cargando ? ' (cargando)' : ''}
                {l.gps === false ? ' · GPS apagado' : ''}
                {l.primerPlano === false ? ' · app atrás' : ''}
              </span>
            )}
          </Dato>
          {(j.rastreador || cambiaRastreador) && (
            <Dato icono={<Satellite className={cn('size-3.5', er && COLOR_ESTADO_RASTREADOR[er.tono])} />} etiqueta="Rastreador GPS">
              {j.rastreador ? (
                <span>
                  <span className="font-semibold">{j.rastreador.nombre}</span>
                  {er && <span className={cn('font-medium', COLOR_ESTADO_RASTREADOR[er.tono])}> · {er.texto}</span>}
                  <span className="text-suave numeros">
                    {j.rastreador.bateria != null && ` · ${Math.round(j.rastreador.bateria)} %${j.rastreador.cargando ? ' (cargando)' : ''}`}
                    {j.rastreador.ultimaSenal && ` · mandó ${hace(Date.parse(j.rastreador.ultimaSenal), ahora)}`}
                  </span>
                </span>
              ) : (
                <span className="text-suave">No lleva</span>
              )}
              {cambiaRastreador && (
                <div className="mt-1">
                  <ElegirRastreador actual={rastreadorVigente(j)} vehiculo={j.vehiculo} cambiar={(c) => put(`/api/rastreo/jornadas/${j.id}`, c)} />
                </div>
              )}
            </Dato>
          )}
          <Dato icono={<MapPin className="size-3.5" />} etiqueta="Ahora en">
            {j.actual ? <span className="font-medium text-naranja">{j.actual.nombre}</span> : <span className="text-suave">{g === 'cargando' ? 'Depósito' : '—'}</span>}
          </Dato>
          <Dato icono={<Navigation className="size-3.5" />} etiqueta="Próxima">
            {j.proximaVivo ? (
              <span>
                <span className="font-medium">{nombreCorto(j.proximaVivo.nombre, 28)}</span>
                {j.proximaVivo.etaVivo && (
                  <span className={cn('numeros', (j.proximaVivo.atrasoMin ?? 0) > 10 || j.proximaVivo.fueraDeVentana ? 'text-rojo' : 'text-suave')}>
                    {' '}
                    · {horaCorta(j.proximaVivo.etaVivo)} ({j.proximaVivo.etaVivo > ahora ? `en ${reloj((j.proximaVivo.etaVivo - ahora) / 1000)}` : 'llegando'})
                    {j.proximaVivo.atrasoMin != null && Math.abs(j.proximaVivo.atrasoMin) > 3 && ` · ${contraPlan(j.proximaVivo.atrasoMin, 'lo planeado')}`}
                    {j.proximaVivo.fueraDeVentana && ' · fuera de ventana'}
                  </span>
                )}
              </span>
            ) : (
              <span className="text-suave">—</span>
            )}
          </Dato>
          <Dato icono={<Flag className="size-3.5" />} etiqueta="Fin">
            <span className="numeros">
              {j.finReal ? `terminó ${horaCorta(Date.parse(j.finReal))}` : j.finProyectado != null ? `proyectado ${hhmm(j.finProyectado)}` : '—'}
              {j.finPlan != null && <span className="text-suave"> · plan {hhmm(j.finPlan)}</span>}
            </span>
            {j.extraPagaProyectadaMin > 0 && !j.finReal && (
              <span className="numeros block font-semibold text-rojo">
                +{duracion(j.extraPagaProyectadaMin)} extra ({pesosCorto(j.costoExtraProyectado)})
              </span>
            )}
          </Dato>
          <Dato icono={<Timer className="size-3.5" />} etiqueta="Horas pagas">
            <span className="numeros">
              {duracion(j.pagoConsumidoMin)} de {duracion(j.pagasMin)}
            </span>
          </Dato>
          <Dato icono={<Route className="size-3.5" />} etiqueta="Recorrido">
            <span className="numeros">
              {((s?.metros ?? 0) / 1000).toFixed(1).replace('.', ',')} km
              {s?.noPlanificadas ? <span className="text-amarillo"> · {s.noPlanificadas} paradas no planificadas</span> : null}
            </span>
          </Dato>
          {d && d.gastos.length > 0 && (
            <Dato icono={<Receipt className="size-3.5" />} etiqueta="Gastos del chofer">
              <span className="numeros font-semibold">{pesosExactos(d.gastos.reduce((s, g) => s + g.importe, 0))}</span>
              <ul className="mt-0.5 space-y-0.5">
                {d.gastos.map((g) => (
                  <li key={g.id} className="flex items-baseline gap-1.5">
                    <span className="numeros text-suave">{horaCorta(Date.parse(g.ts))}</span>
                    <span className="min-w-0 truncate" title={g.nota ?? undefined}>
                      {TIPO_GASTO[g.tipo] ?? g.tipo}
                      {g.nota ? <span className="text-suave"> · {g.nota}</span> : null}
                    </span>
                    <span className="numeros ml-auto shrink-0">{pesosExactos(g.importe)}</span>
                    {g.foto ? (
                      <a href={g.foto} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-0.5 text-celeste hover:underline" title="Ver la foto del ticket">
                        <Camera className="size-3" /> ticket
                      </a>
                    ) : (
                      <span className="shrink-0 text-tenue" title="El chofer no sacó foto del ticket">
                        sin ticket
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </Dato>
          )}
          <Dato icono={<Truck className="size-3.5" />} etiqueta="Citación">
            {s?.citacion.sinDato ? (
              <span className="text-suave">citado {hhmm(j.inicioMin)} · sin dato de la llegada (el GPS arrancó tarde)</span>
            ) : s?.citacion.llegada ? (
              <span className="numeros">
                llegó {horaCorta(s.citacion.llegada)}{' '}
                <span className={cn((s.citacion.puntualidadMin ?? 0) > 10 ? 'font-semibold text-rojo' : 'text-verde')}>
                  ({contraPlan(s.citacion.puntualidadMin ?? 0)})
                </span>
                {v1?.cargaMin != null && <span className="text-suave"> · carga {Math.round(v1.cargaMin)} min</span>}
              </span>
            ) : (
              <span className="text-suave">citado {hhmm(j.inicioMin)}</span>
            )}
          </Dato>
        </dl>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-1 border-b border-borde px-3 pt-2">
          {(['tiempo', 'hitos'] as const).map((p) => (
            <button key={p} onClick={() => setPestana(p)} className={cn('-mb-px border-b-2 px-2.5 pb-1.5 text-xs font-medium', pestana === p ? 'border-magenta text-texto' : 'border-transparent text-suave hover:text-texto')}>
              {p === 'tiempo' ? 'Plan contra real' : `Lo que detectó el GPS (${hitos.length})`}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1">
          {!d ? (
            <div className="p-4 text-xs text-suave">Cargando…</div>
          ) : pestana === 'tiempo' ? (
            <LineaTiempo d={d} j={j} ahora={repetir ?? ahora} repitiendo={repetir != null} />
          ) : (
            <ul className="h-full divide-y divide-borde overflow-y-auto px-4 text-xs">
              {hitos.map((h) => (
                <li key={h.clave} className="flex items-baseline gap-3 py-1.5">
                  <span className="numeros w-12 shrink-0 text-suave">{horaCorta(Date.parse(h.ts))}</span>
                  <span className="font-medium">{TEXTO_HITO[h.tipo] ?? h.tipo}</span>
                  <span className="min-w-0 flex-1 truncate text-suave">{detalleHito(h, nombreParada(h.paradaId))}</span>
                </li>
              ))}
              {!hitos.length && <li className="py-3 text-suave">Todavía nada.</li>}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

function detalleHito(h: DetalleJornada['hitos'][number], parada: string | null | undefined): string {
  const x = h.datos as Record<string, number | string | boolean | null>
  const partes: string[] = []
  if (parada) partes.push(parada)
  if (h.tipo === 'llegada_deposito' && x.puntualidadMin != null) partes.push(contraPlan(Number(x.puntualidadMin), 'la citación'))
  if (h.tipo === 'llegada_deposito' && x.sinDato) partes.push('el GPS arrancó acá: no se sabe a qué hora llegó')
  if (h.tipo === 'salida_deposito' && x.cargaMin != null) partes.push(`carga ${Math.round(Number(x.cargaMin))} min · vuelta ${h.vuelta}`)
  if ((h.tipo === 'llegada_parada' || h.tipo === 'salida_parada') && x.minutos != null) partes.push(`${minutos(Number(x.minutos))} en el cliente`)
  if (h.tipo === 'llegada_parada' && x.coincide === false) partes.push('no coincide con los botones')
  if (h.tipo === 'parada_no_planificada') partes.push(`${minutos(Number(x.minutos))}${x.posible ? ` · ¿${x.posible}?` : ''}${h.hasta ? '' : ' · sigue'}`)
  if (h.tipo === 'desvio') partes.push(`a ${x.metrosMax} m de la ruta · ${minutos(Number(x.minutos))}`)
  if (h.tipo === 'exceso_velocidad') partes.push(`${x.maxKmh} km/h · ${x.segundos} s`)
  if (h.tipo === 'sin_senal') partes.push(x.recuperado ? `llegaron ${x.puntos} puntos juntos (${x.atrasoMaxSeg} s de atraso)` : minutos(Number(x.minutos)))
  if (h.tipo === 'gps_apagado' || h.tipo === 'app_cerrada') partes.push(minutos(Number(x.minutos)))
  return partes.join(' · ')
}

function Dato({ icono, etiqueta, children }: { icono: React.ReactNode; etiqueta: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="mt-0.5 shrink-0 text-tenue">{icono}</dt>
      <dd className="min-w-0">
        <div className="text-[10px] tracking-wide text-tenue uppercase">{etiqueta}</div>
        <div className="leading-snug">{children}</div>
      </dd>
    </div>
  )
}

// ───────────────────────────── Alertas ─────────────────────────────

/**
 * El feed de alertas y eventos. `soloAlertasAlAbrir`: la pantalla de control arranca mostrando sólo
 * las alertas (en letra grande, las llegadas y salidas tapan lo que importa).
 */
export function ListaAlertas({ feed, porId, alElegir, grande = false, soloAlertasAlAbrir = false }: { feed: Aviso[]; porId: Map<number, JornadaVivo>; alElegir: (id: number) => void; grande?: boolean; soloAlertasAlAbrir?: boolean }) {
  const [soloAlertas, setSoloAlertas] = useState(soloAlertasAlAbrir)
  const delDia = feed.filter((a) => porId.has(a.jornadaId))
  const lista = soloAlertas ? soloLasAlertas(delDia) : delDia
  // Las de nivel info no cuentan (como el KPI de alertas de arriba y los avisos emergentes).
  const activas = delDia.filter((a) => a.activa && a.clase === 'alerta' && a.nivel !== 'info').length
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={cn('flex items-center gap-2 border-b border-borde px-4 py-2.5', grande && 'py-3.5')}>
        <BellRing className={cn(grande ? 'size-6' : 'size-4', activas ? 'text-naranja' : 'text-tenue')} />
        <span className={cn('font-display font-semibold', grande ? 'text-xl' : 'text-sm')}>Alertas</span>
        {activas > 0 && <Insignia tono="naranja">{plural(activas, 'activa')}</Insignia>}
        <button onClick={() => setSoloAlertas((v) => !v)} className={cn('ml-auto rounded-full border px-2 py-0.5 text-[11px]', soloAlertas ? 'border-magenta/50 text-magenta' : 'border-borde text-suave')}>
          {soloAlertas ? 'Sólo alertas' : 'Alertas y eventos'}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!lista.length ? (
          <div className="px-4 py-6 text-center text-xs text-suave">
            <CircleCheck className="mx-auto mb-1 size-5 text-verde" /> Todo tranquilo por ahora.
          </div>
        ) : (
          <ul className="divide-y divide-borde">
            {lista.map((a) => {
              const j = porId.get(a.jornadaId)
              return (
                <li key={a.clave}>
                  <button onClick={() => alElegir(a.jornadaId)} className={cn('flex w-full gap-2.5 px-4 py-2 text-left hover:bg-superficie-2/50', grande && 'py-3', a.activa === false && a.clase === 'alerta' && 'opacity-60')}>
                    <span className={cn('mt-0.5', a.clase === 'hito' ? 'text-tenue' : a.nivel === 'grave' ? 'text-rojo' : a.nivel === 'atencion' ? 'text-naranja' : 'text-celeste')}>
                      {a.clase === 'hito' ? <MapPin className="size-3" /> : <IconoAlerta a={a} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn('block leading-snug', grande ? 'text-base' : 'text-xs', a.clase === 'hito' && 'text-suave')}>{a.texto}</span>
                      <span className={cn('mt-0.5 flex items-center gap-1.5 text-tenue', grande ? 'text-xs' : 'text-[10px]')}>
                        <span className="size-2 rounded-full" style={{ background: j?.color }} />
                        {j?.vehiculo ?? `Jornada ${a.jornadaId}`} · {horaCorta(Date.parse(a.ts))}
                        {a.activa && a.clase === 'alerta' && <b className="text-naranja">· sigue</b>}
                        {a.activa === false && a.clave.startsWith('alerta:') && <span className="text-verde">· resuelta</span>}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

// ───────────────────────────── Repetir el día ─────────────────────────────

export function BarraRepetir({
  desde,
  hasta,
  t,
  jugando,
  velocidad,
  alCambiar,
  alJugar,
  alVelocidad,
  alSalir,
}: {
  desde: number
  hasta: number
  t: number
  jugando: boolean
  velocidad: number
  alCambiar: (t: number) => void
  alJugar: () => void
  alVelocidad: (v: number) => void
  alSalir: () => void
}) {
  return (
    <div className="vidrio flex items-center gap-3 rounded-xl2 px-4 py-2.5 shadow-flota">
      <button onClick={alJugar} className="flex size-9 items-center justify-center rounded-full bg-magenta text-white shadow-[0_8px_24px_-10px_rgb(223_20_132/0.8)] active:scale-95" aria-label={jugando ? 'Pausa' : 'Reproducir'}>
        {jugando ? <Pause className="size-4 fill-current" /> : <Play className="size-4 fill-current" />}
      </button>
      <div className="numeros w-[4.5rem] font-display text-lg font-semibold">{horaCorta(t)}</div>
      <input type="range" min={desde} max={hasta} step={5000} value={t} onChange={(e) => alCambiar(Number(e.target.value))} className="h-1.5 flex-1 cursor-pointer accent-magenta" aria-label="Hora" />
      <div className="flex gap-0.5 rounded-lg bg-superficie-2/70 p-0.5">
        {[30, 120, 600].map((v) => (
          <button key={v} onClick={() => alVelocidad(v)} className={cn('rounded-md px-2 py-1 text-[11px] font-semibold', velocidad === v ? 'bg-superficie text-texto shadow' : 'text-suave')}>
            ×{v}
          </button>
        ))}
      </div>
      <button onClick={alSalir} className="flex h-8 items-center gap-1.5 rounded-lg border border-borde px-3 text-xs font-medium hover:bg-superficie-2">
        <Radio className="size-3.5 text-verde" /> Volver a en vivo
      </button>
    </div>
  )
}
