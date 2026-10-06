/**
 * Flota: los transportistas que reparten y sus vehículos. Vienen de Odoo, pero la capacidad, los
 * costos propios, las habilidades, el color y si está activo o es un retiro se editan acá (la
 * sincronización no los pisa). Cada vehículo muestra su historia: jornadas, extra, costo por bulto.
 * La otra pestaña son los rastreadores GPS de Sebigus (Rastreadores.tsx): /flota?ver=rastreadores.
 */
import { AlertTriangle, Building2, Check, Clock, Gauge, Pencil, Phone, Plus, Satellite, Search, Sparkles, Truck, Wallet, X } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { patch } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { duracion, fechaCorta, hhmm, kg, leerNumero, numero, pesos, pesosCorto, pct, plural, porciento, textoNumero } from '@/lib/formato'
import { useDatos } from '@/lib/useDatos'
import { Boton } from '@/ui/Boton'
import { Campo, Etiqueta } from '@/ui/Campo'
import { Dialogo } from '@/ui/Dialogo'
import { Cargando, MensajeError, Vacio } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { Pista } from '@/ui/Pista'
import type { FilaCosto, Totales } from '@shared/costos'
import { habilidadesDeducidas } from '@shared/requisitos'
import { ChipsAvisos, FondoMarca, horas, Segmentado } from '../costos/comun'
import { Chispa } from '../costos/Graficos'
import { useRecordado } from '../planificar/piezas'
import { Rastreadores } from './Rastreadores'

type Historia = {
  jornadas: number
  ultima: string | null
  extraPromedioMin: number | null
  conExtra: number
  costoPorBulto: number | null
  bultosPromedio: number | null
  costoPromedio: number | null
  puntualidad: number | null
  ultimoServicio: { importe: number; fecha: string; citacion: string | null } | null
}
type Vehiculo = {
  id: number
  odooId: number | null
  transportistaId: number | null
  nombre: string
  patente: string | null
  patenteSemi: string | null
  tipo: string | null
  capacidadBultos: number | null
  capacidadKg: number | null
  habilidades: string[]
  /** Las que se deducen del tipo o del nombre (un semi es semi): cuentan aunque no estén cargadas. */
  habilidadesDeducidas: string[]
  costoServicio: number | null
  pctHoraExtra: number | null
  color: string | null
  colorSugerido: string
  esRetiro: boolean
  activo: boolean
  historia: Historia
}
type Transportista = {
  id: number
  nombre: string
  cuit: string | null
  telefono: string | null
  email: string | null
  direccion: string | null
  notas: string | null
  activo: boolean
  reparte: boolean
  vehiculos: Vehiculo[]
  /** Lo que facturó en el último año, como en Costos (a quién se le paga, sin retiros). */
  facturado: { jornadas: number; total: number; conVehiculosDeOtros: number; facturoOtro: { nombre: string; jornadas: number }[] } | null
}
type RespuestaFlota = {
  transportistas: Transportista[]
  sinTransportista: Vehiculo[]
  generales: { costoServicio: number; pctHoraExtra: number; capacidadBultos: number }
  habilidades: string[]
  requisitosSinEfecto: { codigo: string; nombre: string; destinos: number; motivo: 'no_excluye' | 'nadie_cumple' }[]
  colores: string[]
}

const NOMBRES_HABILIDAD: Record<string, string> = {
  entra_caba: 'Entra a CABA',
  once: 'Once',
  semi: 'Semi',
  hidrogrua: 'Hidrogrúa',
  rampa: 'Rampa',
  autoelevador: 'Autoelevador',
  refrigerado: 'Refrigerado',
}
export const nombreHabilidad = (h: string) => NOMBRES_HABILIDAD[h] ?? h.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

type Pestana = 'vehiculos' | 'rastreadores'

export function Flota() {
  const [pestana, setPestana] = useRecordado<Pestana>('tms:flota:pestana', 'vehiculos')
  // Un enlace a /flota?ver=rastreadores (desde Planificar o En vivo) abre esa pestaña aunque la última vez se miró la otra.
  useEffect(() => {
    const ver = new URLSearchParams(window.location.search).get('ver')
    if (ver === 'rastreadores' || ver === 'vehiculos') setPestana(ver)
  }, [setPestana])
  return (
    <div className="relative h-full overflow-auto">
      <FondoMarca />
      <div className="relative mx-auto max-w-[1480px] space-y-5 p-5 lg:p-7">
        {pestana === 'rastreadores' ? (
          <>
            <header className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight">Flota</h1>
                <p className="text-sm text-suave">Los rastreadores GPS que llevan los camiones</p>
              </div>
              <Pestanas pestana={pestana} alCambiar={setPestana} />
            </header>
            <Rastreadores />
          </>
        ) : (
          <Vehiculos pestanas={<Pestanas pestana={pestana} alCambiar={setPestana} />} />
        )}
      </div>
    </div>
  )
}

function Pestanas({ pestana, alCambiar }: { pestana: Pestana; alCambiar: (p: Pestana) => void }) {
  return (
    <Segmentado
      etiqueta="Qué ver de la flota"
      valor={pestana}
      alCambiar={alCambiar}
      opciones={[
        {
          id: 'vehiculos',
          etiqueta: (
            <span className="flex items-center gap-1.5">
              <Truck className="size-3.5" /> Transportistas y vehículos
            </span>
          ),
        },
        {
          id: 'rastreadores',
          etiqueta: (
            <span className="flex items-center gap-1.5">
              <Satellite className="size-3.5" /> Rastreadores GPS
            </span>
          ),
        },
      ]}
    />
  )
}

function Vehiculos({ pestanas }: { pestanas: ReactNode }) {
  const { datos, cargando, error, recargar } = useDatos<RespuestaFlota>('/api/flota')
  const [buscar, setBuscar] = useState('')
  const [verTodos, setVerTodos] = useState(false)
  const [editando, setEditando] = useState<Vehiculo | null>(null)
  const [editandoT, setEditandoT] = useState<Transportista | null>(null)

  const grupos = useMemo(() => {
    if (!datos) return []
    const q = buscar.trim().toLowerCase()
    const pasa = (v: Vehiculo, t?: Transportista) =>
      (verTodos || (v.activo && !v.esRetiro)) && (!q || [v.nombre, v.patente, v.tipo, t?.nombre, ...v.habilidades, ...v.habilidadesDeducidas].some((x) => x?.toLowerCase().includes(q)))
    const gs = datos.transportistas
      .map((t) => ({ t, vs: t.vehiculos.filter((v) => pasa(v, t)) }))
      .filter((g) => g.vs.length || (verTodos && g.t.reparte && (!q || g.t.nombre.toLowerCase().includes(q))))
    const sueltos = datos.sinTransportista.filter((v) => pasa(v))
    return [...gs.sort((a, b) => b.vs.reduce((s, v) => s + v.historia.jornadas, 0) - a.vs.reduce((s, v) => s + v.historia.jornadas, 0)), ...(sueltos.length ? [{ t: null, vs: sueltos }] : [])]
  }, [datos, buscar, verTodos])

  const cuantos = grupos.reduce((s, g) => s + g.vs.length, 0)

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Flota</h1>
          <p className="text-sm text-suave">
            {datos ? `${plural(grupos.filter((g) => g.t).length, 'transportista')} · ${plural(cuantos, 'vehículo')}` : 'Transportistas y vehículos'} · la historia es del último año
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-64">
            <Campo icono={<Search className="size-4" />} placeholder="Buscar vehículo, patente, habilidad…" value={buscar} onChange={(e) => setBuscar(e.target.value)} />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-suave">
            <input type="checkbox" className="size-4 accent-[#df1484]" checked={verTodos} onChange={(e) => setVerTodos(e.target.checked)} />
            Ver también inactivos y retiros
          </label>
          {pestanas}
        </div>
      </header>

      {datos && datos.requisitosSinEfecto.length > 0 && <RequisitosSinEfecto lista={datos.requisitosSinEfecto} />}
      {error && <MensajeError alReintentar={() => void recargar()}>{error}</MensajeError>}
      {!datos ? (
        !error && <Cargando className="h-64" />
      ) : !grupos.length ? (
        <div className="vidrio rounded-xl2">
          <Vacio icono={<Truck className="size-8" />} titulo="No hay vehículos para mostrar">
            {buscar ? 'Probá con otra búsqueda.' : 'Los vehículos vienen de Odoo: leé Odoo desde Configuración.'}
          </Vacio>
        </div>
      ) : (
        <div className={cn('space-y-5 transition-opacity', cargando && 'opacity-60')}>
          {grupos.map(({ t, vs }, gi) => (
            <motion.section key={t?.id ?? 'sueltos'} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: gi * 0.04 }} className="vidrio rounded-xl2 p-4">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex size-10 items-center justify-center rounded-2xl bg-magenta/12 text-magenta">
                    <Building2 className="size-5" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate font-display text-base font-semibold">
                      {t?.nombre ?? 'Sin transportista'}
                      {t && !t.activo && <Insignia className="ml-2">inactivo</Insignia>}
                    </h2>
                    {t && (
                      <p className="truncate text-xs text-suave">
                        {[t.cuit && `CUIT ${t.cuit}`, t.telefono, t.email].filter(Boolean).join(' · ') || 'Sin datos de contacto'}
                        {t.notas && <span className="text-tenue"> · {t.notas}</span>}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <ResumenTransportista t={t} vs={vs} />
                  {t && (
                    <Boton tamano="sm" variante="fantasma" icono={<Pencil className="size-3.5" />} onClick={() => setEditandoT(t)}>
                      Contacto
                    </Boton>
                  )}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {vs.map((v) => (
                  <TarjetaVehiculo key={v.id} v={v} generales={datos.generales} alAbrir={() => setEditando(v)} />
                ))}
              </div>
            </motion.section>
          ))}
        </div>
      )}
    {datos && editando && (
      <EditarVehiculo
        v={editando}
        datos={datos}
        alCerrar={() => setEditando(null)}
        alGuardar={() => {
          setEditando(null)
          void recargar()
        }}
      />
    )}
    {editandoT && (
      <EditarTransportista
        t={editandoT}
        alCerrar={() => setEditandoT(null)}
        alGuardar={() => {
          setEditandoT(null)
          void recargar()
        }}
      />
    )}
    </>
  )
}

/** Lo que piden los destinos y no cambia nada con esta flota: que se cargue lo que falta. */
function RequisitosSinEfecto({ lista }: { lista: RespuestaFlota['requisitosSinEfecto'] }) {
  return (
    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="vidrio flex items-start gap-3 rounded-xl2 border border-naranja/30 p-3.5">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-naranja/15 text-naranja">
        <AlertTriangle className="size-4" />
      </div>
      <div className="min-w-0 text-sm">
        <p className="font-medium">Hay requisitos de destinos que no cambian nada con esta flota</p>
        <ul className="mt-1 space-y-0.5 text-xs text-suave">
          {lista.map((r) => {
            const habilidad = nombreHabilidad(r.codigo.replace(/^no_/, ''))
            const destinos = `${r.destinos} ${r.destinos === 1 ? 'destino' : 'destinos'}`
            return (
              <li key={r.codigo}>
                <b className="text-texto">{r.nombre}</b> ({destinos}):{' '}
                {r.motivo === 'no_excluye'
                  ? `ningún vehículo que reparte tiene "${habilidad}", así que no deja afuera a nadie. Cargásela a los que la tengan.`
                  : `ningún vehículo que reparte tiene "${habilidad}": esas paradas no las puede hacer nadie.`}
              </li>
            )
          })}
        </ul>
      </div>
    </motion.div>
  )
}

/**
 * Lo que facturó el transportista, con el criterio de Costos (a quién se le paga: la empresa de la citación, que puede no
 * ser la dueña del camión). Si un vehículo de uno lo facturó otro, se dice: así los números de acá y de "Quién cuesta
 * cuánto" coinciden y se entiende por qué.
 */
function ResumenTransportista({ t, vs }: { t: Transportista | null; vs: Vehiculo[] }) {
  const f = t?.facturado
  const notas = [
    ...(f?.conVehiculosDeOtros ? [`${f.conVehiculosDeOtros} con vehículos de otro transportista`] : []),
    ...(f?.facturoOtro ?? []).map((o) => `${o.nombre} facturó ${o.jornadas} ${o.jornadas === 1 ? 'jornada' : 'jornadas'} de sus vehículos`),
  ]
  if (!f || (!f.jornadas && !notas.length)) {
    // Sin transportista o sólo retiros: lo que hicieron sus vehículos.
    const jornadas = vs.reduce((s, v) => s + v.historia.jornadas, 0)
    if (!jornadas) return null
    const costo = vs.reduce((s, v) => s + (v.historia.costoPromedio ?? 0) * v.historia.jornadas, 0)
    return (
      <span className="text-xs text-suave numeros">
        {jornadas} jornadas · {pesosCorto(costo)}
      </span>
    )
  }
  return (
    <Pista texto={`Lo que facturó ${t!.nombre} en el último año, igual que en Costos: cuenta para quien cobra la citación, aunque el camión sea de otro (sin retiros).`}>
      <span className="flex flex-col items-end text-xs text-suave numeros">
        <span>{f.jornadas ? `${f.jornadas} jornadas facturadas · ${pesosCorto(f.total)}` : `Sin jornadas facturadas`}</span>
        {notas.length > 0 && <span className="text-[11px] text-celeste">{notas.join(' · ')}</span>}
      </span>
    </Pista>
  )
}

function Mini({ icono, etiqueta, valor, tono }: { icono: ReactNode; etiqueta: string; valor: ReactNode; tono?: string }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1 text-[10px] text-tenue">
        {icono}
        {etiqueta}
      </div>
      <div className={cn('truncate text-sm font-semibold numeros', tono)}>{valor}</div>
    </div>
  )
}

function TarjetaVehiculo({ v, generales, alAbrir }: { v: Vehiculo; generales: RespuestaFlota['generales']; alAbrir: () => void }) {
  const color = v.color ?? v.colorSugerido
  const h = v.historia
  return (
    <button
      type="button"
      onClick={alAbrir}
      aria-label={`Editar ${v.nombre}${v.patente ? ` (${v.patente})` : ''}`}
      className={cn(
        'group relative flex flex-col gap-3 overflow-hidden rounded-xl border border-borde bg-superficie/80 p-3.5 text-left transition hover:-translate-y-0.5 hover:border-magenta/40 hover:shadow-flota',
        (!v.activo || v.esRetiro) && 'opacity-70',
      )}
    >
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: color }} />
      <div className="flex items-start justify-between gap-2 pl-1">
        <div className="min-w-0">
          <div className="truncate font-medium">{v.nombre}</div>
          <div className="truncate text-[11px] text-tenue">{[v.patente, v.patenteSemi && `semi ${v.patenteSemi}`, v.tipo].filter(Boolean).join(' · ') || 'Sin patente'}</div>
        </div>
        <div className="flex shrink-0 gap-1">
          {v.esRetiro && <Insignia tono="naranja">retiro</Insignia>}
          {!v.activo && <Insignia>inactivo</Insignia>}
          <Pencil className="size-3.5 text-tenue opacity-0 transition group-hover:opacity-100" />
        </div>
      </div>
      <div className="flex flex-wrap gap-1 pl-1">
        {v.habilidades.map((x) => (
          <Insignia key={x} tono="celeste">
            {nombreHabilidad(x)}
          </Insignia>
        ))}
        {v.habilidadesDeducidas.map((x) => (
          <Insignia key={x} tono="celeste" className="border-dashed" title={`${nombreHabilidad(x)}: sale del tipo o del nombre del vehículo`}>
            <Sparkles className="size-3" />
            {nombreHabilidad(x)}
          </Insignia>
        ))}
        {!v.habilidades.length && !v.habilidadesDeducidas.length && <span className="text-[11px] text-tenue">Sin habilidades cargadas</span>}
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1 pl-1 text-xs">
        <span className="text-suave">
          Capacidad{' '}
          <b className="text-texto numeros">{v.capacidadBultos ? `${numero(v.capacidadBultos)} bultos` : <span className="font-normal text-tenue">general ({generales.capacidadBultos})</span>}</b>
          {v.capacidadKg ? <span className="text-tenue numeros"> · {kg(v.capacidadKg)}</span> : null}
        </span>
        <span className="text-right text-suave">
          {v.costoServicio != null ? <b className="text-texto numeros">{pesosCorto(v.costoServicio)}/día</b> : <span className="text-tenue">costo general</span>}
          {v.pctHoraExtra != null && <span className="text-tenue numeros"> · extra {porciento(v.pctHoraExtra)}</span>}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-2 border-t border-borde/70 pt-2.5 pl-1">
        <Mini icono={<Truck className="size-3" />} etiqueta="Jornadas" valor={h.jornadas || '—'} />
        <Mini icono={<Clock className="size-3" />} etiqueta="Extra prom." valor={h.extraPromedioMin != null ? duracion(h.extraPromedioMin) : '—'} tono={h.extraPromedioMin && h.extraPromedioMin > 30 ? 'text-naranja' : undefined} />
        <Mini icono={<Wallet className="size-3" />} etiqueta="$/bulto" valor={h.costoPorBulto != null ? pesos(h.costoPorBulto) : '—'} />
        <Mini icono={<Gauge className="size-3" />} etiqueta="Puntual" valor={h.puntualidad != null ? pct(h.puntualidad) : <Pista texto="Se mide con la hora real de llegada que marca la app del chofer.">
              <span className="text-tenue">s/d</span>
            </Pista>} />
      </div>
    </button>
  )
}

type DetalleVehiculo = { historia: Historia; totales: Totales; jornadas: FilaCosto[] }

function EditarVehiculo({ v, datos, alCerrar, alGuardar }: { v: Vehiculo; datos: RespuestaFlota; alCerrar: () => void; alGuardar: () => void }) {
  const { puedeEditar } = useSesion()
  const det = useDatos<DetalleVehiculo>(`/api/flota/vehiculos/${v.id}`)
  const [f, setF] = useState({
    nombre: v.nombre,
    tipo: v.tipo ?? '',
    // Con el punto de miles (676.141): `num` lo vuelve a leer igual al guardar.
    capacidadBultos: textoNumero(v.capacidadBultos),
    capacidadKg: textoNumero(v.capacidadKg),
    costoServicio: textoNumero(v.costoServicio),
    // Con coma decimal (9,5): así se vuelve a leer igual al guardar.
    pctHoraExtra: textoNumero(v.pctHoraExtra),
    color: v.color ?? v.colorSugerido,
    habilidades: v.habilidades,
    activo: v.activo,
    esRetiro: v.esRetiro,
  })
  const [nueva, setNueva] = useState('')
  const [guardando, setGuardando] = useState(false)
  const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(/\./g, '').replace(',', '.')))
  const deducidas = habilidadesDeducidas({ tipo: f.tipo, nombre: f.nombre }).filter((h) => !f.habilidades.includes(h))
  const sugeridas = datos.habilidades.filter((h) => !f.habilidades.includes(h) && !deducidas.includes(h))
  const ultimo = v.historia.ultimoServicio

  const guardar = async () => {
    const capB = num(f.capacidadBultos)
    const capK = num(f.capacidadKg)
    const costo = num(f.costoServicio)
    // El % es un decimal: "9.5" (teclado del celular) o "9,5" son 9,5 %, no 95 %.
    const pctE = f.pctHoraExtra.trim() === '' ? null : (leerNumero(f.pctHoraExtra) ?? Number.NaN)
    for (const [n, x] of [['capacidad', capB], ['kg', capK], ['costo', costo], ['% extra', pctE]] as const)
      if (x != null && !(x >= 0)) return toast.error(`Revisá ${n}: tiene que ser un número.`)
    if (pctE != null && pctE > 100) return toast.error('Revisá % extra: es un porcentaje del servicio, de 0 a 100.')
    setGuardando(true)
    try {
      await patch(`/api/flota/vehiculos/${v.id}`, {
        nombre: f.nombre.trim() !== v.nombre ? f.nombre.trim() : undefined,
        tipo: f.tipo.trim() || null,
        capacidadBultos: capB != null ? Math.round(capB) : null,
        capacidadKg: capK != null ? Math.round(capK) : null,
        costoServicio: costo,
        pctHoraExtra: pctE,
        color: f.color,
        habilidades: f.habilidades,
        activo: f.activo !== v.activo ? f.activo : undefined,
        esRetiro: f.esRetiro !== v.esRetiro ? f.esRetiro : undefined,
      })
      toast.success('Vehículo guardado')
      alGuardar()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  const agregar = (h: string) => {
    const x = h.trim()
    if (!x) return
    const slug = x
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/^entra a /, 'entra_')
      .replace(/[^a-z0-9ñ]+/g, '_')
      .replace(/^_+|_+$/g, '')
    if (slug && !f.habilidades.includes(slug)) setF({ ...f, habilidades: [...f.habilidades, slug] })
    setNueva('')
  }

  return (
    <Dialogo
      abierto
      alCambiar={(a) => !a && alCerrar()}
      ancho="max-w-4xl"
      titulo={
        <span className="flex items-center gap-2">
          <span className="size-3 rounded-full" style={{ background: f.color }} />
          {v.nombre}
          <span className="text-sm font-normal text-tenue">{v.patente}</span>
        </span>
      }
      descripcion={v.odooId ? 'Viene de Odoo. Lo que cambies acá no lo pisa la próxima lectura.' : 'Vehículo cargado en el TMS.'}
      pie={
        puedeEditar ? (
          <>
            <Boton variante="fantasma" onClick={alCerrar}>
              Cancelar
            </Boton>
            <Boton variante="primario" icono={<Check className="size-4" />} cargando={guardando} onClick={() => void guardar()}>
              Guardar
            </Boton>
          </>
        ) : undefined
      }
    >
      <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <fieldset disabled={!puedeEditar} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <label>
              <Etiqueta>Nombre</Etiqueta>
              <Campo value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} />
            </label>
            <label>
              <Etiqueta>Tipo</Etiqueta>
              <Campo value={f.tipo} placeholder="Chasis 12p, Semi…" onChange={(e) => setF({ ...f, tipo: e.target.value })} />
            </label>
            <label>
              <Etiqueta ayuda="por vuelta">Capacidad en bultos</Etiqueta>
              <Campo inputMode="numeric" placeholder={`general: ${datos.generales.capacidadBultos}`} value={f.capacidadBultos} onChange={(e) => setF({ ...f, capacidadBultos: e.target.value })} />
            </label>
            <label>
              <Etiqueta>Capacidad en kg</Etiqueta>
              <Campo inputMode="numeric" placeholder="sin límite" value={f.capacidadKg} onChange={(e) => setF({ ...f, capacidadKg: e.target.value })} />
            </label>
            <label>
              <Etiqueta ayuda="8 h">Costo del servicio por día</Etiqueta>
              <Campo inputMode="decimal" placeholder={`general: ${pesos(datos.generales.costoServicio)}`} value={f.costoServicio} onChange={(e) => setF({ ...f, costoServicio: e.target.value })} />
              {ultimo && textoNumero(Math.round(ultimo.importe)) !== f.costoServicio && (
                <button type="button" className="mt-1 text-[11px] text-celeste hover:underline" onClick={() => setF({ ...f, costoServicio: textoNumero(Math.round(ultimo.importe)) })}>
                  Usar lo último que se pagó: {pesos(ultimo.importe)} ({ultimo.citacion ?? fechaCorta(ultimo.fecha)})
                </button>
              )}
            </label>
            <label>
              <Etiqueta ayuda="del servicio">% de la hora extra</Etiqueta>
              <Campo inputMode="decimal" placeholder={`general: ${porciento(datos.generales.pctHoraExtra)}`} value={f.pctHoraExtra} onChange={(e) => setF({ ...f, pctHoraExtra: e.target.value })} />
              <span className="mt-1 block text-[11px] text-tenue">Rige para lo que viene: lo que ya pasó queda con la tarifa con que se pagó.</span>
            </label>
          </div>
          <div>
            <Etiqueta ayuda="las paradas que piden algo sólo van con vehículos que lo tienen">Habilidades</Etiqueta>
            <div className="flex flex-wrap gap-1.5">
              {f.habilidades.map((h) => (
                <span key={h} className="inline-flex items-center gap-1 rounded-full border border-celeste/30 bg-celeste/15 py-0.5 pr-1 pl-2.5 text-xs text-celeste">
                  {nombreHabilidad(h)}
                  <button type="button" className="rounded-full p-0.5 hover:bg-celeste/20" aria-label={`Sacar ${nombreHabilidad(h)}`} onClick={() => setF({ ...f, habilidades: f.habilidades.filter((x) => x !== h) })}>
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {deducidas.map((h) => (
                <Pista key={h} texto={`Sale del tipo o del nombre ("${f.tipo.trim() || f.nombre.trim()}"): cuenta aunque no la cargues. Si no lo es, corregí el tipo.`}>
                  <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-celeste/40 bg-celeste/10 px-2.5 py-0.5 text-xs text-celeste">
                    <Sparkles className="size-3" />
                    {nombreHabilidad(h)} <span className="text-[10px] text-celeste/70">por el tipo</span>
                  </span>
                </Pista>
              ))}
              {sugeridas.map((h) => (
                <button key={h} type="button" onClick={() => agregar(h)} className="inline-flex items-center gap-1 rounded-full border border-dashed border-borde px-2.5 py-0.5 text-xs text-suave hover:border-celeste/50 hover:text-texto">
                  <Plus className="size-3" />
                  {nombreHabilidad(h)}
                </button>
              ))}
            </div>
            <div className="mt-2 flex gap-2">
              <Campo
                placeholder="Otra habilidad (ej. Entra a Once)"
                value={nueva}
                onChange={(e) => setNueva(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    agregar(nueva)
                  }
                }}
              />
              <Boton type="button" onClick={() => agregar(nueva)} disabled={!nueva.trim()}>
                Sumar
              </Boton>
            </div>
          </div>
          <div>
            <Etiqueta ayuda="en el mapa y en la planificación">Color</Etiqueta>
            <div className="flex flex-wrap gap-2">
              {datos.colores.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Color ${c}`}
                  onClick={() => setF({ ...f, color: c })}
                  className={cn('size-7 rounded-full ring-offset-2 ring-offset-superficie transition', f.color === c ? 'ring-2 ring-texto' : 'hover:scale-110')}
                  style={{ background: c }}
                />
              ))}
            </div>
          </div>
          <div className="flex flex-wrap gap-5">
            <Interruptor valor={f.activo} alCambiar={(x) => setF({ ...f, activo: x })} etiqueta="Activo" ayuda="Los inactivos no se ofrecen para planificar." />
            <Interruptor valor={f.esRetiro} alCambiar={(x) => setF({ ...f, esRetiro: x })} etiqueta="Es un retiro" ayuda="Cabify, remis, expresos que vienen a buscar: no rutea ni entra en los costos de reparto." />
          </div>
        </fieldset>
        <HistoriaVehiculo det={det.datos} cargando={det.cargando} />
      </div>
    </Dialogo>
  )
}

function Interruptor({ valor, alCambiar, etiqueta, ayuda }: { valor: boolean; alCambiar: (v: boolean) => void; etiqueta: string; ayuda: string }) {
  return (
    <Pista texto={ayuda}>
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <button type="button" role="switch" aria-checked={valor} aria-label={etiqueta} onClick={() => alCambiar(!valor)} className={cn('relative h-5 w-9 rounded-full transition', valor ? 'bg-magenta' : 'bg-superficie-2 ring-1 ring-borde')}>
          <span className={cn('absolute top-0.5 size-4 rounded-full bg-white shadow transition-all', valor ? 'left-[18px]' : 'left-0.5')} />
        </button>
        {etiqueta}
      </label>
    </Pista>
  )
}

function HistoriaVehiculo({ det, cargando }: { det: DetalleVehiculo | null; cargando: boolean }) {
  if (!det) return cargando ? <Cargando /> : null
  const { historia: h, totales: t, jornadas } = det
  if (!jornadas.length)
    return (
      <div className="flex items-center justify-center rounded-xl border border-dashed border-borde p-6">
        <Vacio icono={<Truck className="size-7" />} titulo="Todavía no tiene jornadas">
          Cuando reparta (o se lea su historia de Odoo) acá vas a ver su extra, su costo por bulto y su puntualidad.
        </Vacio>
      </div>
    )
  const cronologico = [...jornadas].reverse()
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3 rounded-xl bg-superficie-2/60 p-3">
        <Mini icono={<Truck className="size-3" />} etiqueta="Jornadas" valor={`${h.jornadas} (${h.conExtra} con extra)`} />
        <Mini icono={<Clock className="size-3" />} etiqueta="Extra pagada" valor={`${horas(t.extraPagaMin, 0)} · ${pesosCorto(t.extra)}`} tono="text-naranja" />
        <Mini icono={<Wallet className="size-3" />} etiqueta="Costo total" valor={pesosCorto(t.total)} />
        <Mini icono={<Wallet className="size-3" />} etiqueta="$ por bulto" valor={t.costoPorBulto != null ? pesos(t.costoPorBulto) : '—'} />
        <Mini icono={<Truck className="size-3" />} etiqueta="Bultos promedio" valor={h.bultosPromedio != null ? numero(h.bultosPromedio) : '—'} />
        <Mini icono={<Gauge className="size-3" />} etiqueta="Puntualidad" valor={h.puntualidad != null ? pct(h.puntualidad) : 's/d'} />
      </div>
      <div>
        <div className="mb-1 flex items-center justify-between text-xs text-suave">
          <span>Costo por bulto, jornada a jornada</span>
          <span className="numeros">{cronologico.length} jornadas</span>
        </div>
        <Chispa valores={cronologico.map((f) => (f.bultos > 0 ? f.total / f.bultos : null))} clase="stroke-[var(--g-3)]" />
      </div>
      <div className="max-h-72 overflow-auto rounded-xl border border-borde">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-superficie text-left text-tenue">
            <tr>
              <th className="px-2.5 py-2 font-medium">Fecha</th>
              <th className="px-2.5 py-2 font-medium">Horario</th>
              <th className="px-2.5 py-2 text-right font-medium">Extra</th>
              <th className="px-2.5 py-2 text-right font-medium">Bultos</th>
              <th className="px-2.5 py-2 text-right font-medium">Costo</th>
              <th className="px-2.5 py-2" />
            </tr>
          </thead>
          <tbody>
            {jornadas.map((f) => (
              <tr key={f.id} className="border-t border-borde/60">
                <td className="px-2.5 py-1.5 whitespace-nowrap">{fechaCorta(f.fecha)}</td>
                <td className="px-2.5 py-1.5 whitespace-nowrap numeros">
                  {hhmm(f.inicioMin)}–{f.finMin != null ? hhmm(f.finMin) : '?'}
                </td>
                <td className={cn('px-2.5 py-1.5 text-right numeros', f.extraPagaMin > 0 && 'text-naranja')}>{f.extraPagaMin > 0 ? horas(f.extraPagaMin, 0) : '—'}</td>
                <td className="px-2.5 py-1.5 text-right numeros">{numero(f.bultos)}</td>
                <td className="px-2.5 py-1.5 text-right numeros">{pesosCorto(f.total)}</td>
                <td className="px-2.5 py-1.5">
                  <ChipsAvisos avisos={f.avisos} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function EditarTransportista({ t, alCerrar, alGuardar }: { t: Transportista; alCerrar: () => void; alGuardar: () => void }) {
  const { puedeEditar } = useSesion()
  const [f, setF] = useState({ telefono: t.telefono ?? '', email: t.email ?? '', notas: t.notas ?? '', activo: t.activo, reparte: t.reparte })
  const [guardando, setGuardando] = useState(false)
  const guardar = async () => {
    setGuardando(true)
    try {
      await patch(`/api/flota/transportistas/${t.id}`, {
        telefono: f.telefono.trim() || null,
        email: f.email.trim() || null,
        notas: f.notas.trim() || null,
        activo: f.activo,
        reparte: f.reparte !== t.reparte ? f.reparte : undefined,
      })
      toast.success('Transportista guardado')
      alGuardar()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }
  return (
    <Dialogo
      abierto
      alCambiar={(a) => !a && alCerrar()}
      titulo={t.nombre}
      descripcion={[t.cuit && `CUIT ${t.cuit}`, t.direccion].filter(Boolean).join(' · ') || undefined}
      pie={
        puedeEditar ? (
          <>
            <Boton variante="fantasma" onClick={alCerrar}>
              Cancelar
            </Boton>
            <Boton variante="primario" cargando={guardando} onClick={() => void guardar()}>
              Guardar
            </Boton>
          </>
        ) : undefined
      }
    >
      <fieldset disabled={!puedeEditar} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <label>
            <Etiqueta>Teléfono</Etiqueta>
            <Campo icono={<Phone className="size-4" />} value={f.telefono} onChange={(e) => setF({ ...f, telefono: e.target.value })} />
          </label>
          <label>
            <Etiqueta>Email</Etiqueta>
            <Campo type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </label>
        </div>
        <label className="block">
          <Etiqueta>Notas</Etiqueta>
          <textarea
            className="min-h-20 w-full rounded-xl border border-borde bg-superficie-2/70 px-3 py-2 text-sm outline-none focus:border-celeste/60"
            value={f.notas}
            placeholder="Condiciones, contacto del chofer, horarios…"
            onChange={(e) => setF({ ...f, notas: e.target.value })}
          />
        </label>
        <div className="flex gap-5">
          <Interruptor valor={f.reparte} alCambiar={(x) => setF({ ...f, reparte: x })} etiqueta="Reparte para nosotros" ayuda="Los expresos de destino no reparten: sólo reciben carga." />
          <Interruptor valor={f.activo} alCambiar={(x) => setF({ ...f, activo: x })} etiqueta="Activo" ayuda="Un transportista inactivo no aparece para planificar." />
        </div>
      </fieldset>
    </Dialogo>
  )
}
