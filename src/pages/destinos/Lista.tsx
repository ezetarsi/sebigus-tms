/**
 * La libreta de direcciones: buscador, filtros y la lista (a la izquierda, sobre el mapa).
 */
import { AlertTriangle, MapPin, MapPinOff, Package, RefreshCw, Search, Truck } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { cn } from '@/lib/cn'
import { entero, numero } from '@/lib/formato'
import { Boton } from '@/ui/Boton'
import { Campo } from '@/ui/Campo'
import { Cargando, MensajeError, Vacio } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { Panel } from '@/ui/Panel'
import { Pista } from '@/ui/Pista'
import { ESTADOS_GEO, estadoGeo, FILTROS, pasaFiltro, repiteZona, type FilaDestino, type Filtro } from './tipos'

export function Lista({
  filas,
  todas,
  cargando,
  texto,
  setTexto,
  filtro,
  setFiltro,
  elegidoId,
  alElegir,
  alUbicarFaltantes,
  ubicando,
  puedeEditar,
  listos = true,
  error,
  alReintentar,
}: {
  filas: FilaDestino[]
  todas: FilaDestino[]
  cargando: boolean
  /** false mientras no llegaron los destinos (cargando o falló): no se dibuja como si no hubiera ninguno. */
  listos?: boolean
  error?: string | null
  alReintentar?: () => void
  texto: string
  setTexto: (s: string) => void
  filtro: Filtro
  setFiltro: (f: Filtro) => void
  elegidoId: number | null
  alElegir: (id: number) => void
  alUbicarFaltantes: () => void
  ubicando: boolean
  puedeEditar: boolean
}) {
  const cuenta = (f: Filtro) => todas.filter((x) => pasaFiltro(x, f)).length
  const lista = useRef<HTMLDivElement>(null)

  // Al elegir desde el mapa, la fila se hace visible.
  useEffect(() => {
    if (elegidoId == null) return
    lista.current?.querySelector(`[data-id="${elegidoId}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [elegidoId])

  const sinUbicar = cuenta('sin_ubicar')
  const exactas = todas.filter((f) => ['exacta', 'manual'].includes(estadoGeo(f.destino))).length

  return (
    <Panel className="absolute top-4 bottom-4 left-4 z-10 flex w-[372px] flex-col overflow-hidden">
      <div className="border-b border-borde p-4 pb-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h1 className="text-base font-semibold">Destinos</h1>
            <p className="numeros text-xs text-suave">
              {listos
                ? `${entero(todas.length)} puntos de entrega · ${todas.length ? Math.round((100 * exactas) / todas.length) : 0} % bien ubicados`
                : error
                  ? 'No se pudieron leer los destinos'
                  : 'Leyendo los destinos…'}
            </p>
          </div>
          {puedeEditar && sinUbicar > 0 && (
            <Pista texto="Buscar en el mapa los que todavía no tienen punto">
              <Boton tamano="sm" variante="secundario" icono={<RefreshCw className={cn('size-3.5', ubicando && 'animate-spin')} />} onClick={alUbicarFaltantes} disabled={ubicando}>
                Ubicar {sinUbicar}
              </Boton>
            </Pista>
          )}
        </div>
        <div className="mt-3">
          <Campo icono={<Search className="size-4" />} placeholder="Buscar por nombre, dirección o localidad" value={texto} onChange={(e) => setTexto(e.target.value)} aria-label="Buscar destino" />
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5" role="tablist" aria-label="Filtrar destinos">
          {FILTROS.map((f) => {
            const n = cuenta(f.id)
            const activo = filtro === f.id
            return (
              <button
                key={f.id}
                role="tab"
                aria-selected={activo}
                onClick={() => setFiltro(f.id)}
                className={cn(
                  'numeros inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition',
                  activo ? 'border-magenta/40 bg-magenta/15 text-magenta' : 'border-borde bg-superficie-2/60 text-suave hover:text-texto',
                )}
              >
                {f.nombre}
                {listos && <span className={cn('rounded-full px-1.5 text-[10px]', activo ? 'bg-magenta/20' : 'bg-borde/60', f.id === 'revisar' && n > 0 && !activo && 'text-naranja')}>{n}</span>}
              </button>
            )
          })}
        </div>
      </div>
      <div ref={lista} className="min-h-0 flex-1 overflow-auto">
        {!listos ? (
          error && !cargando ? (
            <div className="p-4">
              <MensajeError alReintentar={alReintentar}>{error}</MensajeError>
              <p className="mt-2 px-1 text-xs text-tenue">Cuando el servidor vuelva a responder, la lista se carga sola.</p>
            </div>
          ) : (
            <Cargando texto="Leyendo los destinos…" />
          )
        ) : cargando && !todas.length ? (
          <Cargando />
        ) : !filas.length ? (
          <Vacio icono={<MapPin className="size-7" />} titulo={texto ? 'Nada con ese texto' : 'No hay destinos acá'}>
            {texto ? 'Probá con otra palabra o sacá el filtro.' : filtro === 'revisar' ? 'Todos los puntos están confirmados. ¡Bien!' : 'Cuando se lea Odoo aparecen los puntos de entrega.'}
          </Vacio>
        ) : (
          filas.map((f) => {
            const e = estadoGeo(f.destino)
            const elegido = f.destino.id === elegidoId
            return (
              <button
                key={f.destino.id}
                data-id={f.destino.id}
                onClick={() => alElegir(f.destino.id)}
                className={cn(
                  'relative flex w-full items-start gap-3 border-b border-borde/60 px-4 py-2.5 text-left transition hover:bg-superficie-2/60',
                  elegido && 'bg-magenta/8 hover:bg-magenta/10',
                )}
              >
                {elegido && <span className="absolute top-2 bottom-2 left-0 w-1 rounded-r-full bg-magenta" />}
                <span className="mt-1 flex size-2.5 shrink-0 rounded-full" style={{ background: ESTADOS_GEO[e].color }} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{f.destino.nombre}</span>
                    {f.destino.esExpreso && <Truck className="size-3.5 shrink-0 text-celeste" aria-label="Expreso" />}
                  </span>
                  <span className="block truncate text-xs text-tenue">{f.destino.direccion}</span>
                  {f.destino.fueraDeZona && (
                    <span className="mt-0.5 flex items-start gap-1 text-[11px] text-naranja">
                      <AlertTriangle className="mt-px size-3 shrink-0" />
                      <span>Fuera de la zona de reparto: no se rutea</span>
                    </span>
                  )}
                  {f.retiros > 0 && (
                    <span className="mt-0.5 block text-[11px] text-tenue">
                      {f.retiros === f.pendientes ? 'Retiro' : `${f.retiros} de ${f.pendientes} son retiros`} · no va en camión
                    </span>
                  )}
                  {(e === 'revisar' || e === 'sin_ubicar') && f.destino.geoMotivo && !(f.destino.fueraDeZona && repiteZona(f.destino.geoMotivo)) && (
                    <span className={cn('mt-0.5 flex items-start gap-1 text-[11px]', e === 'sin_ubicar' ? 'text-rojo' : 'text-naranja')}>
                      {e === 'sin_ubicar' ? <MapPinOff className="mt-px size-3 shrink-0" /> : <AlertTriangle className="mt-px size-3 shrink-0" />}
                      <span className="line-clamp-2">{f.destino.geoMotivo}</span>
                    </span>
                  )}
                </span>
                {f.pendientes > 0 && (
                  <span className="flex flex-col items-end gap-1">
                    <Insignia tono="magenta">
                      <Package className="size-3" />
                      {numero(f.bultosPendientes)}
                    </Insignia>
                    <span className="numeros text-[10px] text-tenue">{f.pendientes} rem.</span>
                  </span>
                )}
              </button>
            )
          })
        )}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-borde px-4 py-2 text-[11px] text-tenue">
        {(['exacta', 'manual', 'revisar', 'calle', 'sin_ubicar'] as const).map((k) => (
          <span key={k} className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full" style={{ background: ESTADOS_GEO[k].color }} />
            {ESTADOS_GEO[k].nombre}
          </span>
        ))}
        <span className="inline-flex items-center gap-1">
          <span className="size-2 rounded-full border-2 border-celeste" />
          Expreso
        </span>
      </div>
    </Panel>
  )
}
