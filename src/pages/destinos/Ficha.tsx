/**
 * La ficha de un destino (a la derecha): dónde está y por qué, buscar otra dirección, y lo que el
 * optimizador necesita saber (ventanas de recepción, atención, requisitos, si es expreso).
 */
import { AlertTriangle, Check, Clock, Crosshair, Loader2, MapPin, Package, Phone, Plus, RotateCcw, Search, Sparkles, Truck, Undo2, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { Ventana } from '@shared/optimizador/tipos'
import { codigoRequisito, nombreRequisito, REQUISITOS_SUGERIDOS, requisitoSinEfecto } from '@shared/requisitos'
import { deHhmm } from '@shared/tiempo'
import { get, patch, post } from '@/lib/api'
import { cn } from '@/lib/cn'
import { fechaCorta, hhmm, numero } from '@/lib/formato'
import { useDatos } from '@/lib/useDatos'
import { Boton } from '@/ui/Boton'
import { Campo, Etiqueta } from '@/ui/Campo'
import { Insignia } from '@/ui/Insignia'
import { Panel } from '@/ui/Panel'
import { Pista } from '@/ui/Pista'
import { NOMBRE_TIPO_ENTREGA, type TipoEntrega } from '@shared/alcance'
import { type Borrador, cambiosDelBorrador, deDestino, rebasarBorrador } from './borrador'
import { ESTADOS_GEO, estadoGeo, fuenteLegible, repiteZona, type Candidato, type Destino, type FilaDestino, type RemitoDestino } from './tipos'

const TONO_ENTREGA: Record<TipoEntrega, 'magenta' | 'celeste' | 'neutro' | 'amarillo'> = { reparto_propio: 'magenta', expreso: 'celeste', retiro: 'amarillo', sin_transportista: 'neutro' }

type Parametros = { atencionBaseMin: number; atencionPorBultoMin: number; atencionExpresoMin: number }

const PRESETS: { nombre: string; ventanas: Ventana[] }[] = [
  { nombre: 'Mañana 8 a 12', ventanas: [{ desde: 480, hasta: 720 }] },
  { nombre: 'Tarde 14 a 18', ventanas: [{ desde: 840, hasta: 1080 }] },
  { nombre: 'Corrido 8 a 17', ventanas: [{ desde: 480, hasta: 1020 }] },
  { nombre: 'Partido', ventanas: [{ desde: 480, hasta: 720 }, { desde: 840, hasta: 1080 }] },
]

export function Ficha({
  fila,
  puedeEditar,
  pendiente,
  alCerrar,
  alMoverPunto,
  alDescartarPunto,
  alGuardado,
  candidatos,
  setCandidatos,
  resaltado,
  setResaltado,
  alVerCandidato,
}: {
  fila: FilaDestino
  puedeEditar: boolean
  /** Punto nuevo sin guardar (pin arrastrado o candidato elegido). */
  pendiente: { lat: number; lng: number; etiqueta?: string } | null
  alCerrar: () => void
  alMoverPunto: (p: { lat: number; lng: number; etiqueta?: string }) => void
  alDescartarPunto: () => void
  alGuardado: (d: Destino) => void
  candidatos: Candidato[]
  setCandidatos: (c: Candidato[]) => void
  resaltado: number | null
  setResaltado: (i: number | null) => void
  alVerCandidato: (c: Candidato) => void
}) {
  const d = fila.destino
  const [borrador, setBorrador] = useState<Borrador>(() => deDestino(d))
  const [guardando, setGuardando] = useState(false)
  const [geocodificando, setGeocodificando] = useState(false)
  const [q, setQ] = useState('')
  const [buscando, setBuscando] = useState(false)
  const [nuevoRequisito, setNuevoRequisito] = useState('')
  const { datos: remitos } = useDatos<RemitoDestino[]>(`/api/destinos/${d.id}/remitos`)
  const { datos: parametros } = useDatos<Parametros>('/api/parametros')

  // Llegó otra versión del destino (se guardó el punto, lo cambió otro analista, sincronizó): se toma
  // lo nuevo sólo en lo que no se tocó; lo que se está escribiendo sin guardar queda.
  const guardado = useRef(deDestino(d))
  useEffect(() => {
    const antes = guardado.current
    const ahora = deDestino(d)
    guardado.current = ahora
    setBorrador((b) => rebasarBorrador(b, antes, ahora))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.id, d.actualizado])
  useEffect(() => {
    setQ('')
    setCandidatos([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.id])

  const cambios = useMemo(() => cambiosDelBorrador(borrador, deDestino(d)), [borrador, d])
  const sucio = Object.keys(cambios).length > 0
  const errorVentanas = borrador.ventanas.some((v) => v.hasta <= v.desde) ? 'Cada ventana tiene que terminar después de empezar.' : null

  const e = estadoGeo(d)
  const estimada = parametros
    ? d.esExpreso
      ? parametros.atencionExpresoMin
      : parametros.atencionBaseMin + parametros.atencionPorBultoMin * (fila.bultosPendientes || 0)
    : null

  const guardar = async () => {
    if (errorVentanas) return toast.error(errorVentanas)
    setGuardando(true)
    const enviado = borrador
    try {
      const nuevo = await patch<Destino>(`/api/destinos/${d.id}`, { ...cambios, nombre: cambios.nombre?.trim() || undefined })
      alGuardado(nuevo)
      // Lo enviado queda como lo guardó el servidor (el nombre sin espacios de más); lo que se tocó
      // mientras se guardaba, queda sin guardar.
      setBorrador((b) => rebasarBorrador(b, enviado, deDestino(nuevo)))
      toast.success('Destino guardado')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  const guardarPunto = async (p: { lat: number; lng: number; etiqueta?: string }) => {
    setGuardando(true)
    try {
      const nuevo = await patch<Destino>(`/api/destinos/${d.id}`, { lat: p.lat, lng: p.lng, geoNormalizada: p.etiqueta ?? d.geoNormalizada ?? null })
      alGuardado(nuevo)
      setCandidatos([])
      toast.success('Punto guardado: el del analista manda sobre el geocodificador')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  const volverAGeocodificar = async () => {
    setGeocodificando(true)
    try {
      const nuevo = await post<Destino>(`/api/destinos/${d.id}/geocodificar`, { forzar: d.geoFuente === 'manual' })
      alGuardado(nuevo)
      alDescartarPunto()
      if (nuevo.lat == null) toast.warning('No se encontró la dirección: marcá el punto a mano.')
      else if (nuevo.geoRevisar) toast.warning(nuevo.geoMotivo ?? 'Quedó para revisar')
      else toast.success('Ubicado de nuevo')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setGeocodificando(false)
    }
  }

  const buscar = async (ev?: FormEvent) => {
    ev?.preventDefault()
    if (q.trim().length < 3) return
    setBuscando(true)
    try {
      const r = await get<Candidato[]>(`/api/destinos/buscar?q=${encodeURIComponent(q.trim())}`)
      setCandidatos(r)
      if (!r.length) toast.info('No apareció nada con esa dirección: probá escribiéndola distinto o marcá el punto a mano.')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBuscando(false)
    }
  }

  const setVentana = (i: number, campo: 'desde' | 'hasta', texto: string) => {
    const m = deHhmm(texto)
    if (m == null) return
    setBorrador((b) => ({ ...b, ventanas: b.ventanas.map((v, j) => (j === i ? { ...v, [campo]: m } : v)) }))
  }
  const alternarRequisito = (codigo: string) =>
    setBorrador((b) => ({ ...b, requiere: b.requiere.includes(codigo) ? b.requiere.filter((r) => r !== codigo) : [...b.requiere, codigo].slice(0, 10) }))
  const requisitosVisibles = [...new Set([...REQUISITOS_SUGERIDOS.map((r) => r.codigo), ...borrador.requiere])]
  // Cuántos vehículos que reparten tienen cada habilidad: un requisito que no cambia nada se avisa acá mismo.
  const flota = useDatos<{ vehiculos: number; habilidades: Record<string, number> }>('/api/flota/habilidades').datos
  const sinEfecto = flota
    ? borrador.requiere
        .map((codigo) => ({ codigo, motivo: requisitoSinEfecto(codigo, flota.vehiculos ? [Object.keys(flota.habilidades)] : []) }))
        .filter((x) => x.motivo)
    : []

  return (
    <Panel className="absolute top-4 right-4 bottom-4 z-10 flex w-[404px] flex-col overflow-hidden">
      {/* Encabezado */}
      <div className="border-b border-borde p-4 pb-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            {puedeEditar ? (
              <input
                value={borrador.nombre}
                onChange={(ev) => setBorrador((b) => ({ ...b, nombre: ev.target.value }))}
                className="font-display w-full truncate rounded-lg bg-transparent px-1 -mx-1 text-base font-semibold outline-none hover:bg-superficie-2/60 focus:bg-superficie-2/80"
                aria-label="Nombre del destino"
              />
            ) : (
              <h2 className="truncate text-base font-semibold">{d.nombre}</h2>
            )}
            <p className="mt-0.5 text-xs text-suave">{d.direccion}</p>
          </div>
          <Boton tamano="icono" variante="fantasma" onClick={alCerrar} aria-label="Cerrar la ficha">
            <X className="size-4" />
          </Boton>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Insignia tono={ESTADOS_GEO[e].tono}>{ESTADOS_GEO[e].nombre}</Insignia>
          {borrador.esExpreso && (
            <Insignia tono="celeste">
              <Truck className="size-3" /> Expreso
            </Insignia>
          )}
          {fila.pendientes > 0 && (
            <Insignia tono="magenta">
              <Package className="size-3" /> {fila.pendientes} remitos · {numero(fila.bultosPendientes)} bultos
            </Insignia>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4">
        {/* Punto nuevo sin guardar */}
        <AnimatePresence>
          {pendiente && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              className="rounded-xl border border-magenta/40 bg-magenta/10 p-3"
            >
              <div className="flex items-center gap-2 text-sm font-medium text-magenta">
                <MapPin className="size-4" /> Punto nuevo sin guardar
              </div>
              <p className="mt-1 text-xs text-suave">{pendiente.etiqueta ?? `${pendiente.lat.toFixed(5)}, ${pendiente.lng.toFixed(5)}`}</p>
              <div className="mt-2.5 flex gap-2">
                <Boton tamano="sm" variante="primario" icono={<Check className="size-3.5" />} cargando={guardando} onClick={() => void guardarPunto(pendiente)}>
                  Guardar punto
                </Boton>
                <Boton tamano="sm" variante="fantasma" icono={<Undo2 className="size-3.5" />} onClick={alDescartarPunto}>
                  Deshacer
                </Boton>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Ubicación */}
        <Seccion titulo="Ubicación" icono={<Crosshair className="size-3.5" />}>
          <div className="space-y-1.5 text-xs">
            <Dato nombre="Origen">{fuenteLegible(d)}</Dato>
            {d.geoNormalizada && <Dato nombre="Lo entendió como">{d.geoNormalizada}</Dato>}
            {d.lat != null && d.lng != null && (
              <Dato nombre="Coordenadas">
                <span className="numeros">
                  {d.lat.toFixed(5)}, {d.lng.toFixed(5)}
                </span>
              </Dato>
            )}
          </div>
          {d.fueraDeZona && (
            <div className="mt-2.5 flex gap-2 rounded-xl border border-naranja/30 bg-naranja/10 px-3 py-2 text-xs text-naranja">
              <AlertTriangle className="mt-px size-3.5 shrink-0" />
              <span>
                Queda <b>fuera de la zona de reparto</b>: no entra al mapa de Planificar. Si el punto está mal, corregilo acá; si de verdad es ahí, ese remito
                tendría que ir por expreso. La zona se cambia en Configuración → Zona de reparto.
              </span>
            </div>
          )}
          {(e === 'revisar' || e === 'sin_ubicar' || e === 'calle') && !(d.fueraDeZona && repiteZona(d.geoMotivo)) && (
            <div className={cn('mt-2.5 flex gap-2 rounded-xl border px-3 py-2 text-xs', e === 'sin_ubicar' ? 'border-rojo/30 bg-rojo/10 text-rojo' : 'border-naranja/30 bg-naranja/10 text-naranja')}>
              <AlertTriangle className="mt-px size-3.5 shrink-0" />
              <span>{d.geoMotivo ?? (e === 'calle' ? 'Se encontró la calle pero no la altura.' : 'Revisá el punto.')}</span>
            </div>
          )}
          {puedeEditar && (
            <>
              <p className="mt-2.5 text-xs text-tenue">{d.lat != null ? 'Arrastrá el pin en el mapa para corregirlo, o buscá otra dirección.' : 'Buscá la dirección o hacé clic en el mapa para marcar el punto.'}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {(e === 'revisar' || e === 'calle') && d.lat != null && d.lng != null && !pendiente && (
                  <Boton tamano="sm" variante="exito" icono={<Check className="size-3.5" />} cargando={guardando} onClick={() => void guardarPunto({ lat: d.lat!, lng: d.lng! })}>
                    Está bien así
                  </Boton>
                )}
                <Pista texto={d.geoFuente === 'manual' ? 'Descarta el punto marcado a mano y lo vuelve a buscar' : 'Vuelve a preguntarle a Georef y OpenStreetMap, sin usar lo guardado'}>
                  <Boton tamano="sm" variante="secundario" icono={<RotateCcw className="size-3.5" />} cargando={geocodificando} onClick={() => void volverAGeocodificar()}>
                    Volver a geocodificar
                  </Boton>
                </Pista>
              </div>
            </>
          )}
        </Seccion>

        {/* Buscar otra dirección */}
        {puedeEditar && (
          <Seccion titulo="Buscar otra dirección" icono={<Search className="size-3.5" />}>
            <form onSubmit={(ev) => void buscar(ev)} className="flex gap-2">
              <div className="min-w-0 flex-1">
                <Campo value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="Ej. Pergamino 3751, Villa Soldati" aria-label="Dirección para buscar" />
              </div>
              <Boton type="submit" variante="secundario" tamano="icono" cargando={buscando} aria-label="Buscar">
                {!buscando && <Search className="size-4" />}
              </Boton>
            </form>
            {candidatos.length > 0 && (
              <ul className="mt-2 space-y-1">
                {candidatos.map((c, i) => (
                  <li key={`${c.lat},${c.lng}`}>
                    <button
                      onMouseEnter={() => setResaltado(i)}
                      onMouseLeave={() => setResaltado(null)}
                      onFocus={() => setResaltado(i)}
                      onClick={() => {
                        alMoverPunto({ lat: c.lat, lng: c.lng, etiqueta: c.etiqueta })
                        alVerCandidato(c)
                      }}
                      className={cn('flex w-full items-start gap-2.5 rounded-xl border border-borde px-3 py-2 text-left text-xs transition hover:border-celeste/50 hover:bg-celeste/8', resaltado === i && 'border-celeste/50 bg-celeste/8')}
                    >
                      <span className="numeros mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-celeste text-[10px] font-semibold text-white">{i + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-texto">{c.etiqueta}</span>
                        <span className="mt-0.5 block text-tenue">
                          {c.precision === 'exacta' ? 'Con altura' : 'Sólo la calle'} · {c.fuente === 'georef' ? 'Georef' : 'OpenStreetMap'}
                          {d.lat != null && d.lng != null && <> · {distancia(d.lat, d.lng, c.lat, c.lng)} del punto actual</>}
                        </span>
                      </span>
                      <span className="self-center text-[11px] font-medium text-celeste">Usar</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Seccion>
        )}

        {/* Recepción */}
        <Seccion titulo="Horario de recepción" icono={<Clock className="size-3.5" />}>
          {borrador.ventanas.length === 0 && <p className="text-xs text-tenue">Recibe a cualquier hora.</p>}
          <div className="space-y-2">
            {borrador.ventanas.map((v, i) => (
              <div key={i} className="flex items-center gap-2">
                <input type="time" step={900} value={hhmm(v.desde)} disabled={!puedeEditar} onChange={(ev) => setVentana(i, 'desde', ev.target.value)} className={claseHora(v)} aria-label="Desde" />
                <span className="text-xs text-tenue">a</span>
                <input type="time" step={900} value={hhmm(v.hasta)} disabled={!puedeEditar} onChange={(ev) => setVentana(i, 'hasta', ev.target.value)} className={claseHora(v)} aria-label="Hasta" />
                {puedeEditar && (
                  <Boton tamano="icono" variante="fantasma" className="size-8" onClick={() => setBorrador((b) => ({ ...b, ventanas: b.ventanas.filter((_, j) => j !== i) }))} aria-label="Quitar ventana">
                    <X className="size-3.5" />
                  </Boton>
                )}
              </div>
            ))}
          </div>
          {errorVentanas && <p className="mt-1.5 text-xs text-rojo">{errorVentanas}</p>}
          {puedeEditar && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {borrador.ventanas.length < 4 && (
                <Chip onClick={() => setBorrador((b) => ({ ...b, ventanas: [...b.ventanas, { desde: b.ventanas.at(-1)?.hasta ?? 480, hasta: Math.min(1439, (b.ventanas.at(-1)?.hasta ?? 480) + 240) }] }))}>
                  <Plus className="size-3" /> Agregar
                </Chip>
              )}
              {PRESETS.map((p) => (
                <Chip key={p.nombre} onClick={() => setBorrador((b) => ({ ...b, ventanas: p.ventanas }))}>
                  {p.nombre}
                </Chip>
              ))}
              {borrador.ventanas.length > 0 && <Chip onClick={() => setBorrador((b) => ({ ...b, ventanas: [] }))}>A cualquier hora</Chip>}
            </div>
          )}
        </Seccion>

        {/* Atención */}
        <Seccion titulo="Tiempo de atención" icono={<Sparkles className="size-3.5" />}>
          <div className="flex items-center gap-2">
            <div className="w-24">
              <Campo
                type="number"
                min={0}
                max={240}
                step={1}
                inputMode="numeric"
                disabled={!puedeEditar}
                value={borrador.atencionMin ?? ''}
                placeholder={estimada != null ? String(Math.round(d.atencionAprendidaMin ?? estimada)) : '—'}
                onChange={(ev) => setBorrador((b) => ({ ...b, atencionMin: ev.target.value === '' ? null : Math.max(0, Math.min(240, Number(ev.target.value))) }))}
                aria-label="Minutos de atención"
              />
            </div>
            <span className="text-xs text-suave">minutos por visita</span>
          </div>
          <div className="mt-2 space-y-1 text-xs">
            <Dato nombre="Aprendida con el GPS">{d.atencionAprendidaMin != null ? `${numero(d.atencionAprendidaMin)} min` : 'todavía no hay entregas medidas'}</Dato>
            {estimada != null && <Dato nombre="Si no cargás nada">{d.atencionAprendidaMin != null ? `se usa la aprendida` : `~${numero(estimada)} min (${d.esExpreso ? 'base de expreso' : 'base + por bulto'})`}</Dato>}
          </div>
        </Seccion>

        {/* Requisitos */}
        <Seccion titulo="Qué vehículo puede ir" icono={<Truck className="size-3.5" />}>
          <div className="flex flex-wrap gap-1.5">
            {requisitosVisibles.map((codigo) => {
              const activo = borrador.requiere.includes(codigo)
              return (
                <button
                  key={codigo}
                  disabled={!puedeEditar}
                  onClick={() => alternarRequisito(codigo)}
                  aria-pressed={activo}
                  className={cn(
                    'rounded-full border px-2.5 py-1 text-xs font-medium transition disabled:cursor-default',
                    activo ? (codigo.startsWith('no_') ? 'border-rojo/40 bg-rojo/12 text-rojo' : 'border-celeste/40 bg-celeste/12 text-celeste') : 'border-borde text-suave hover:text-texto',
                  )}
                >
                  {nombreRequisito(codigo)}
                </button>
              )
            })}
          </div>
          {puedeEditar && (
            <form
              className="mt-2 flex gap-2"
              onSubmit={(ev) => {
                ev.preventDefault()
                const c = codigoRequisito(nuevoRequisito)
                if (c && !borrador.requiere.includes(c)) alternarRequisito(c)
                setNuevoRequisito('')
              }}
            >
              <div className="min-w-0 flex-1">
                <Campo className="h-8 text-xs" value={nuevoRequisito} onChange={(ev) => setNuevoRequisito(ev.target.value)} placeholder="Otro (ej. hidrogrúa, no_semi)" aria-label="Otro requisito" />
              </div>
              <Boton type="submit" tamano="sm" variante="fantasma" disabled={!nuevoRequisito.trim()}>
                Sumar
              </Boton>
            </form>
          )}
          {sinEfecto.map(({ codigo, motivo }) => (
            <p key={codigo} className="mt-1.5 flex items-start gap-1.5 text-[11px] text-naranja">
              <AlertTriangle className="mt-px size-3 shrink-0" />
              {motivo === 'no_excluye'
                ? `"${nombreRequisito(codigo)}" no deja afuera a ningún vehículo: ninguno tiene "${nombreRequisito(codigo.slice(3))}" en Flota.`
                : `Ningún vehículo tiene "${nombreRequisito(codigo)}" en Flota: esta parada no la puede hacer nadie.`}
            </p>
          ))}
          <p className="mt-1.5 text-[11px] text-tenue">Los de "No …" dejan afuera a los vehículos que tienen esa característica en Flota (un semi lo es por su tipo).</p>
        </Seccion>

        {/* Más */}
        <Seccion titulo="Más datos" icono={<Phone className="size-3.5" />}>
          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-borde px-3 py-2.5">
            <span>
              <span className="block text-sm">Es un expreso</span>
              <span className="block text-xs text-tenue">Depósito de un transporte al interior (suelen tener fila).</span>
            </span>
            <input type="checkbox" className="size-4 accent-[#df1484]" checked={borrador.esExpreso} disabled={!puedeEditar} onChange={(ev) => setBorrador((b) => ({ ...b, esExpreso: ev.target.checked }))} />
          </label>
          <div className="mt-3">
            <Etiqueta>Teléfono</Etiqueta>
            <Campo value={borrador.telefono ?? ''} disabled={!puedeEditar} onChange={(ev) => setBorrador((b) => ({ ...b, telefono: ev.target.value || null }))} placeholder="Para avisar que llega el camión" />
          </div>
          <div className="mt-3">
            <Etiqueta ayuda="(las ve el chofer)">Notas</Etiqueta>
            <textarea
              value={borrador.notas ?? ''}
              disabled={!puedeEditar}
              onChange={(ev) => setBorrador((b) => ({ ...b, notas: ev.target.value || null }))}
              rows={3}
              maxLength={2000}
              placeholder="Portón verde, tocar timbre de depósito, descargar por Pedernera…"
              className="w-full resize-y rounded-xl border border-borde bg-superficie-2/70 px-3 py-2 text-sm text-texto outline-none placeholder:text-tenue focus:border-celeste/60 focus:ring-2 focus:ring-celeste/20"
            />
          </div>
        </Seccion>

        {/* Remitos */}
        <Seccion titulo="Remitos" icono={<Package className="size-3.5" />}>
          {!remitos ? (
            <Loader2 className="size-4 animate-spin text-tenue" />
          ) : !remitos.length ? (
            <p className="text-xs text-tenue">Sin remitos.</p>
          ) : (
            <ul className="divide-y divide-borde/60 text-xs">
              {remitos.slice(0, 12).map((r) => (
                <li key={r.id} className="flex items-center gap-2 py-1.5">
                  <span className="numeros w-20 shrink-0 font-medium">{r.nombre}</span>
                  <span className="min-w-0 flex-1 truncate text-suave">{r.clienteNombre || r.venta || '—'}</span>
                  <span className="numeros text-tenue">{numero(r.bultos)} b.</span>
                  <Insignia tono={TONO_ENTREGA[r.tipoEntrega]} className="px-1.5 py-0 text-[10px]" title={r.expreso ?? undefined}>
                    {NOMBRE_TIPO_ENTREGA[r.tipoEntrega]}
                  </Insignia>
                  <EstadoRemito estado={r.estado} />
                  {r.fechaCarga && <span className="numeros w-14 text-right text-tenue">{fechaCorta(r.fechaCarga.slice(0, 10))}</span>}
                </li>
              ))}
            </ul>
          )}
        </Seccion>
      </div>

      {/* Guardar */}
      <AnimatePresence>
        {puedeEditar && sucio && (
          <motion.div initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} className="flex items-center justify-between gap-2 border-t border-borde bg-superficie/80 p-3">
            <span className="text-xs text-suave">Cambios sin guardar</span>
            <div className="flex gap-2">
              <Boton tamano="sm" variante="fantasma" onClick={() => setBorrador(deDestino(d))}>
                Descartar
              </Boton>
              <Boton tamano="sm" variante="primario" cargando={guardando} disabled={!!errorVentanas} onClick={() => void guardar()}>
                Guardar
              </Boton>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Panel>
  )
}

/** "350 m" / "2,4 km" entre dos puntos. */
function distancia(lat1: number, lng1: number, lat2: number, lng2: number): string {
  const r = Math.PI / 180
  const s = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lng2 - lng1) * r) / 2) ** 2
  const m = 2 * 6_371_000 * Math.asin(Math.sqrt(s))
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${numero(m / 1000)} km`
}

const claseHora = (v: Ventana) =>
  cn(
    'numeros h-9 w-[104px] rounded-xl border bg-superficie-2/70 px-2.5 text-sm text-texto outline-none focus:border-celeste/60 focus:ring-2 focus:ring-celeste/20 disabled:opacity-60',
    v.hasta <= v.desde ? 'border-rojo/60' : 'border-borde',
  )

function Seccion({ titulo, icono, children }: { titulo: string; icono: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-tenue uppercase">
        {icono}
        {titulo}
      </h3>
      {children}
    </section>
  )
}

function Dato({ nombre, children }: { nombre: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <span className="w-32 shrink-0 text-tenue">{nombre}</span>
      <span className="min-w-0 flex-1 text-texto">{children}</span>
    </div>
  )
}

function Chip({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 rounded-full border border-borde px-2.5 py-1 text-xs text-suave transition hover:border-magenta/40 hover:text-texto">
      {children}
    </button>
  )
}

const ESTADO_REMITO: Record<string, { nombre: string; tono: 'neutro' | 'celeste' | 'verde' | 'rojo' | 'naranja' | 'magenta' }> = {
  pendiente: { nombre: 'Pendiente', tono: 'naranja' },
  planificado: { nombre: 'Planificado', tono: 'celeste' },
  en_ruta: { nombre: 'En ruta', tono: 'magenta' },
  entregado: { nombre: 'Entregado', tono: 'verde' },
  no_entregado: { nombre: 'No entregado', tono: 'rojo' },
  anulado: { nombre: 'Anulado', tono: 'neutro' },
}

function EstadoRemito({ estado }: { estado: string }) {
  const e = ESTADO_REMITO[estado] ?? { nombre: estado, tono: 'neutro' as const }
  return <Insignia tono={e.tono}>{e.nombre}</Insignia>
}
