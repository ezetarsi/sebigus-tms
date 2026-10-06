/**
 * Costos: cuánto cuesta cada transporte, día y bulto, cuánta extra se paga, cuánto se paga sólo
 * para volver al depósito y cuánto se ahorra terminando en la última entrega.
 *
 * Mezcla las jornadas planificadas en el TMS con la historia de Odoo (citaciones despachadas). Los
 * números que no son "de verdad" (estimados con la regla, del plan, sin dato) se marcan siempre.
 */
import * as Menu from '@radix-ui/react-dropdown-menu'
import { AlertTriangle, ArrowDownToLine, Boxes, Calculator, Clock, FileSpreadsheet, Gauge, Home, Info, Percent, RefreshCw, Sheet, Wallet } from 'lucide-react'
import { motion } from 'motion/react'
import { useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { duracion, entero, numero, pct, pesos, pesosCorto } from '@/lib/formato'
import { hoyBA } from '@/lib/reloj'
import { useDatos } from '@/lib/useDatos'
import { useVivo } from '@/lib/vivo'
import { Boton } from '@/ui/Boton'
import { Cargando, MensajeError, Vacio } from '@/ui/Estados'
import { Pista } from '@/ui/Pista'
import { AREAS, sumarDias, type Area, type ResumenCostos } from '@shared/costos'
import { fechaLarga, FondoMarca, horas, PRESETS, rangoDe, Segmentado, type Preset } from './comun'
import { PanelJornada } from './Detalle'
import { BarraPartida, Chispa, GraficoDiario, Leyenda, SERIES_COSTO } from './Graficos'
import { Ranking } from './Ranking'
import { TablaJornadas, type Filtro } from './Tabla'

const CLAVE = 'tms:costos:filtros'

type Guardado = { preset: Preset; desde: string; hasta: string; areas: Area[]; retiros: boolean }

function leerGuardado(hoy: string): Guardado {
  const base: Guardado = { preset: 'dic', desde: rangoDe('dic', hoy)[0], hasta: rangoDe('dic', hoy)[1], areas: [], retiros: false }
  try {
    const g = JSON.parse(localStorage.getItem(CLAVE) ?? 'null') as Guardado | null
    if (!g) return base
    if (g.preset !== 'personalizado') [g.desde, g.hasta] = rangoDe(g.preset, hoy)
    return { ...base, ...g }
  } catch {
    return base
  }
}

export function Costos() {
  const hoy = hoyBA()
  const [f, setF] = useState<Guardado>(() => leerGuardado(hoy))
  const [abierta, setAbierta] = useState<number | null>(null)
  const [filtroTabla, setFiltroTabla] = useState<Filtro>('todas')
  const [dia, setDia] = useState<string | null>(null)
  const tabla = useRef<HTMLDivElement>(null)

  const cambiar = (c: Partial<Guardado>) => {
    setDia(null)
    setF((v) => {
      const n = { ...v, ...c }
      try {
        localStorage.setItem(CLAVE, JSON.stringify(n))
      } catch {
        /* modo privado */
      }
      return n
    })
  }

  const consulta = new URLSearchParams({ desde: f.desde, hasta: f.hasta })
  if (f.areas.length) consulta.set('areas', f.areas.join(','))
  if (f.retiros) consulta.set('retiros', '1')
  const { datos, cargando, error, recargar } = useDatos<ResumenCostos>(`/api/costos?${consulta}`)
  useVivo(['costos'], () => void recargar())

  const verTabla = (filtro: Filtro, delDia: string | null = null) => {
    setFiltroTabla(filtro)
    setDia(delDia)
    tabla.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div className="relative h-full overflow-auto">
      <FondoMarca />
      <div className="relative mx-auto max-w-[1480px] space-y-5 p-5 lg:p-7">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">Costos</h1>
            <p className="text-sm text-suave">
              Del {fechaLarga(f.desde)} al {fechaLarga(f.hasta)}
              {datos && (
                <>
                  {' · '}
                  {datos.totales.jornadas} {datos.totales.jornadas === 1 ? 'jornada' : 'jornadas'}
                  {f.areas.length ? ` · ${f.areas.map((a) => AREAS[a]).join(', ')}` : ''}
                  {f.retiros ? ' · con retiros' : ''}
                </>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Pista texto="Actualizar">
              <Boton tamano="icono" variante="fantasma" onClick={() => void recargar()} aria-label="Actualizar">
                <RefreshCw className={cn('size-4', cargando && 'animate-spin')} />
              </Boton>
            </Pista>
            <Menu.Root>
              <Menu.Trigger asChild>
                <Boton icono={<ArrowDownToLine className="size-4" />}>Bajar planilla</Boton>
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content align="end" sideOffset={6} className="z-50 min-w-56 rounded-xl border border-borde bg-superficie p-1.5 shadow-flota">
                  <Menu.Item asChild>
                    <a href={`/api/costos/exportar?${consulta}&formato=xlsx`} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none hover:bg-superficie-2 focus:bg-superficie-2">
                      <FileSpreadsheet className="size-4 text-verde" /> Excel (.xlsx) <span className="ml-auto text-[11px] text-tenue">6 hojas</span>
                    </a>
                  </Menu.Item>
                  <Menu.Item asChild>
                    <a href={`/api/costos/exportar?${consulta}&formato=csv`} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none hover:bg-superficie-2 focus:bg-superficie-2">
                      <Sheet className="size-4 text-celeste" /> CSV de las jornadas
                    </a>
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          </div>
        </header>

        {/* Filtros: una fila, arriba de todo, para todo el tablero. */}
        <div className="vidrio flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl2 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium tracking-wide text-tenue uppercase">Período</span>
            <Segmentado
              etiqueta="Período"
              valor={f.preset === 'personalizado' ? null : f.preset}
              alCambiar={(p) => {
                const [desde, hasta] = rangoDe(p, hoy)
                cambiar({ preset: p, desde, hasta })
              }}
              opciones={PRESETS}
            />
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                aria-label="Desde"
                value={f.desde}
                max={f.hasta}
                onChange={(e) => e.target.value && cambiar({ preset: 'personalizado', desde: e.target.value })}
                className="h-8 rounded-lg border border-borde bg-superficie-2/70 px-2 text-xs text-texto numeros outline-none focus:border-celeste/60"
              />
              <span className="text-xs text-tenue">a</span>
              <input
                type="date"
                aria-label="Hasta"
                value={f.hasta}
                min={f.desde}
                onChange={(e) => e.target.value && cambiar({ preset: 'personalizado', hasta: e.target.value })}
                className="h-8 rounded-lg border border-borde bg-superficie-2/70 px-2 text-xs text-texto numeros outline-none focus:border-celeste/60"
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium tracking-wide text-tenue uppercase">Área</span>
            <Segmentado
              etiqueta="Área"
              valor={f.areas.length === 1 ? f.areas[0] : f.areas.length ? null : 'todas'}
              alCambiar={(a) => cambiar({ areas: a === 'todas' ? [] : [a as Area] })}
              opciones={[
                { id: 'todas', etiqueta: 'Todas' },
                { id: 'pg', etiqueta: 'P.G.', titulo: AREAS.pg },
                { id: 'gc', etiqueta: 'G.C.', titulo: AREAS.gc },
                { id: 'millan', etiqueta: 'Millán', titulo: AREAS.millan },
                { id: 'other', etiqueta: 'Otro', titulo: AREAS.other },
              ]}
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-suave">
            <button
              type="button"
              role="switch"
              aria-checked={f.retiros}
              aria-label="Incluir retiros"
              onClick={() => cambiar({ retiros: !f.retiros })}
              className={cn('relative h-5 w-9 rounded-full transition', f.retiros ? 'bg-magenta' : 'bg-superficie-2 ring-1 ring-borde')}
            >
              <span className={cn('absolute top-0.5 size-4 rounded-full bg-white shadow transition-all', f.retiros ? 'left-[18px]' : 'left-0.5')} />
            </button>
            Incluir retiros
            {!f.retiros && datos?.retirosExcluidos.jornadas ? (
              <Pista texto={`Cabify, remises y expresos que vienen a retirar: ${datos.retirosExcluidos.jornadas} citaciones con ${numero(datos.retirosExcluidos.bultos)} bultos y ${pesos(datos.retirosExcluidos.total)} de costo. No son repartos nuestros.`}>
                <Info className="size-3.5 text-tenue" />
              </Pista>
            ) : null}
          </label>
        </div>

        {error && <MensajeError alReintentar={() => void recargar()}>{error}</MensajeError>}
        {!datos ? (
          !error && <Cargando className="h-64" />
        ) : (
          <div className={cn('space-y-5 transition-opacity', cargando && 'opacity-60')}>
            {datos.totales.jornadas === 0 ? (
              <div className="vidrio rounded-xl2">
                <Vacio icono={<Calculator className="size-8" />} titulo="No hay jornadas en este período">
                  Probá con la temporada (DIC) o un rango más largo. La historia viene de las citaciones despachadas de Odoo.
                </Vacio>
              </div>
            ) : (
              <>
                <Calidad d={datos} verTabla={verTabla} />
                <Tarjetas d={datos} />
                <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
                  <section className="vidrio rounded-xl2 p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="font-display text-base font-semibold">Costo y bultos por día</h2>
                        <p className="text-xs text-suave">Tocá un día para ver sus jornadas.</p>
                      </div>
                      <Leyenda items={[...SERIES_COSTO.map((s) => ({ nombre: s.nombre, trazo: s.trazo })), { nombre: 'Bultos', trazo: 'bg-[var(--g-4)]' }]} />
                    </div>
                    <GraficoDiario serie={serieVisible(datos, hoy)} alElegirDia={(fecha) => verTabla('todas', fecha)} />
                  </section>
                  <section className="vidrio rounded-xl2 xl:max-h-[440px]">
                    <Ranking grupos={{ transportista: datos.porTransportista, vehiculo: datos.porVehiculo, area: datos.porArea }} />
                  </section>
                </div>
                <section ref={tabla} className="vidrio scroll-mt-4 overflow-hidden rounded-xl2">
                  <TablaJornadas filas={datos.jornadas} alAbrir={setAbierta} filtro={filtroTabla} alFiltrar={setFiltroTabla} dia={dia} alQuitarDia={() => setDia(null)} />
                </section>
              </>
            )}
          </div>
        )}
      </div>
      <PanelJornada id={abierta} alCerrar={() => setAbierta(null)} alCambiar={() => void recargar()} />
    </div>
  )
}

/** La curva llega hasta hoy (o hasta la última jornada si hay alguna más adelante): una temporada en curso no se dibuja vacía. */
function serieVisible(d: ResumenCostos, hoy: string) {
  const ultima = [...d.serie].reverse().find((p) => p.jornadas)?.fecha ?? d.desde
  const tope = ultima > hoy ? ultima : hoy < d.hasta ? hoy : d.hasta
  const primera = d.serie.find((p) => p.jornadas)?.fecha ?? d.desde
  // Si el rango arranca mucho antes de la primera jornada, se recorta (con un día de aire).
  const desde = primera > sumarDias(d.desde, 7) ? sumarDias(primera, -1) : d.desde
  return d.serie.filter((p) => p.fecha >= desde && p.fecha <= tope)
}

function Calidad({ d, verTabla }: { d: ResumenCostos; verTabla: (f: Filtro) => void }) {
  const t = d.totales
  const items: { icono: ReactNode; texto: ReactNode; accion?: () => void; tono: string }[] = []
  if (t.avisos.dudoso)
    items.push({
      icono: <AlertTriangle className="size-4" />,
      tono: 'text-rojo',
      texto: (
        <>
          <b>{t.avisos.dudoso}</b> {t.avisos.dudoso === 1 ? 'jornada tiene' : 'jornadas tienen'} datos dudosos en Odoo
        </>
      ),
      accion: () => verTabla('dudosas'),
    })
  if (t.extraEstimada > 0)
    items.push({
      icono: <Calculator className="size-4" />,
      tono: 'text-celeste',
      texto: (
        <>
          <b>{pesosCorto(t.extraEstimada)}</b> de la extra es estimada con la regla (Odoo no tiene el importe)
        </>
      ),
      accion: () => verTabla('estimadas'),
    })
  if (t.pctLogistico == null)
    items.push({
      icono: <Info className="size-4" />,
      tono: 'text-suave',
      texto: <>El % logístico no se puede calcular: Odoo no trae lo facturado de estos remitos</>,
    })
  if (!items.length) return null
  return (
    <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="vidrio flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl2 px-4 py-2.5 text-xs">
      {items.map((i, k) => (
        <div key={k} className="flex items-center gap-2">
          <span className={i.tono}>{i.icono}</span>
          <span className="text-suave [&_b]:font-semibold [&_b]:text-texto">{i.texto}</span>
          {i.accion && (
            <button type="button" onClick={i.accion} className="font-medium text-celeste hover:underline">
              Ver
            </button>
          )}
        </div>
      ))}
    </motion.div>
  )
}

function Tarjeta({ etiqueta, icono, valor, pie, children, className, ayuda, i = 0 }: { etiqueta: string; icono: ReactNode; valor: ReactNode; pie?: ReactNode; children?: ReactNode; className?: string; ayuda?: ReactNode; i?: number }) {
  const cabeza = (
    <div className="flex items-center gap-2 text-[11px] font-medium tracking-wide text-tenue uppercase">
      <span className="flex size-6 items-center justify-center rounded-lg bg-superficie-2 text-suave">{icono}</span>
      {etiqueta}
      {ayuda && <Info className="size-3 opacity-60" />}
    </div>
  )
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, delay: i * 0.05 }}
      className={cn('vidrio flex min-w-0 flex-col gap-2 rounded-xl2 p-4 transition hover:-translate-y-0.5 hover:shadow-flota', className)}
    >
      {ayuda ? <Pista texto={ayuda}>{cabeza}</Pista> : cabeza}
      <div className="font-display text-[26px] leading-tight font-semibold">{valor}</div>
      {pie && <div className="text-xs text-suave [&_b]:font-semibold [&_b]:text-texto">{pie}</div>}
      {children}
    </motion.div>
  )
}

function Tarjetas({ d }: { d: ResumenCostos }) {
  const t = d.totales
  const hoy = hoyBA()
  const serie = serieVisible(d, hoy).filter((p) => p.jornadas)
  const porBultoDia = serie.map((p) => (p.bultos > 0 ? p.total / p.bultos : null))
  const r = t.regreso
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <Tarjeta
        i={0}
        className="sm:col-span-2"
        etiqueta="Costo total"
        icono={<Wallet className="size-3.5" />}
        valor={<span className="text-[44px] leading-none">{pesos(t.total)}</span>}
        pie={
          <>
            {t.jornadas} jornadas · {t.dias} días · {t.vehiculos} vehículos · <b>{pesos(t.total / Math.max(1, t.jornadas))}</b> por jornada
          </>
        }
      >
        <div className="mt-1 space-y-2">
          <BarraPartida
            partes={[
              { nombre: 'Servicio', valor: t.servicio, clase: 'bg-[var(--g-1)]' },
              { nombre: 'Horas extra', valor: t.extra, clase: 'bg-[var(--g-2)]' },
              { nombre: 'Peajes y otros', valor: t.peajes + t.otros + t.regresoOperario, clase: 'bg-[var(--g-3)]' },
            ]}
          />
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-suave numeros">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-[3px] bg-[var(--g-1)]" /> Servicio <b className="text-texto">{pesosCorto(t.servicio)}</b>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-[3px] bg-[var(--g-2)]" /> Extra <b className="text-texto">{pesosCorto(t.extra)}</b>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-[3px] bg-[var(--g-3)]" /> Peajes y otros <b className="text-texto">{pesosCorto(t.peajes + t.otros + t.regresoOperario)}</b>
            </span>
          </div>
        </div>
      </Tarjeta>
      <Tarjeta
        i={1}
        etiqueta="Costo por bulto"
        icono={<Boxes className="size-3.5" />}
        valor={t.costoPorBulto != null ? pesos(t.costoPorBulto) : '—'}
        ayuda="Costo total sobre los bultos entregados (pickeados) en esas jornadas."
        pie={
          <>
            <b>{t.costoPorParada != null ? pesos(t.costoPorParada) : '—'}</b> por destino · <b>{t.costoPorRemito != null ? pesos(t.costoPorRemito) : '—'}</b> por remito
          </>
        }
      >
        <Chispa valores={porBultoDia} clase="stroke-[var(--g-3)]" />
      </Tarjeta>
      <Tarjeta
        i={2}
        etiqueta="% logístico"
        icono={<Percent className="size-3.5" />}
        valor={t.pctLogistico != null ? `${(t.pctLogistico * 100).toLocaleString('es-AR', { maximumFractionDigits: 1 })} %` : <span className="text-tenue">sin dato</span>}
        ayuda="Costo de transporte sobre lo facturado, contando de cada jornada sólo la parte del costo de los remitos que tienen lo facturado (el costo se reparte por remito)."
        pie={
          t.pctLogistico != null ? (
            <>
              sobre <b>{pesosCorto(t.importe)}</b> facturados en <b>{entero(t.remitosConImporte)}</b> de {entero(t.remitos)} remitos
            </>
          ) : (
            <>Odoo todavía no trae lo facturado de estos remitos (Total facturado vacío): apenas llegue, se calcula solo.</>
          )
        }
      />
      <Tarjeta
        i={3}
        etiqueta="Horas extra pagadas"
        icono={<Clock className="size-3.5" />}
        valor={
          <span className="text-naranja">
            {horas(t.extraPagaMin, 0)} <span className="text-base font-medium text-suave">· {pesosCorto(t.extra)}</span>
          </span>
        }
        pie={
          <>
            <b>{t.pctExtra != null ? pct(t.pctExtra) : '—'}</b> del costo · {t.jornadasConExtra} de {t.jornadas} jornadas con extra
            {t.extraEstimada > 0 && <> · {pesosCorto(t.extraEstimada)} estimada</>}
          </>
        }
      />
      <Tarjeta
        i={4}
        etiqueta="Regreso al depósito"
        icono={<Home className="size-3.5" />}
        ayuda="Lo que se paga sólo para volver al depósito después de la última entrega. En las citaciones de Odoo se estima con el mapa vial (no sabemos cuál fue la última parada); con el TMS la jornada termina en la última entrega y ese tiempo ya no se paga."
        valor={
          r.jornadasPagadas || r.jornadasAhorro ? (
            <span>
              {r.jornadasPagadas ? horas(r.pagadoMin) : horas(r.ahorradoMin)}
              <span className="text-base font-medium text-suave">{r.jornadasPagadas ? ' pagadas' : ' ahorradas'}</span>
            </span>
          ) : (
            <span className="text-tenue">sin dato</span>
          )
        }
        pie={
          <>
            {r.jornadasPagadas > 0 && (
              <>
                ≈ <b>{pesosCorto(r.pagadoValor)}</b> del servicio en {r.jornadasPagadas} jornadas ({duracion(r.pagadoMin / r.jornadasPagadas)} c/u). Terminando en la última entrega se evitaban{' '}
                <b className="!text-verde">{pesosCorto(r.extraEvitable)}</b> de extra.
              </>
            )}
            {r.jornadasAhorro > 0 && (
              <>
                {' '}
                Con el TMS: <b>{horas(r.ahorradoMin)}</b> que no se pagaron y <b className="!text-verde">{pesosCorto(r.extraEvitada)}</b> de extra evitada (Uber {pesosCorto(r.uber)}).
              </>
            )}
            {r.sinDato > 0 && <span className="text-tenue"> {r.sinDato} sin dato todavía.</span>}
          </>
        }
      />
      <Tarjeta
        i={5}
        etiqueta="Productividad"
        icono={<Gauge className="size-3.5" />}
        valor={
          <span>
            {t.bultosPorHora != null ? numero(t.bultosPorHora) : '—'}
            <span className="text-base font-medium text-suave"> bultos por hora paga</span>
          </span>
        }
        pie={
          <>
            <b>{t.paradasPorHora != null ? numero(t.paradasPorHora) : '—'}</b> destinos por hora · {horas(t.horasPagasMin, 0)} pagas
            {t.productividadPlan != null && (
              <>
                {' '}
                · tiempo productivo del plan <b>{pct(t.productividadPlan)}</b>
              </>
            )}
          </>
        }
      />
      <Tarjeta
        i={6}
        etiqueta="Lo que se llevó"
        icono={<Boxes className="size-3.5" />}
        valor={
          <span>
            {numero(t.bultos)}
            <span className="text-base font-medium text-suave"> bultos</span>
          </span>
        }
        pie={
          <>
            de <b>{numero(t.bultosDemandados)}</b> demandados ({t.bultosDemandados > 0 ? pct(t.bultos / t.bultosDemandados) : '—'}) · <b>{entero(t.paradas)}</b> destinos · <b>{entero(t.remitos)}</b> remitos
          </>
        }
      />
    </div>
  )
}
