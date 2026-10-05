/**
 * Los parámetros del negocio con su explicación: la jornada, la extra, la carga y la atención, la
 * capacidad y los costos, y el optimizador. Se guardan juntos (PUT /api/parametros).
 */
import { RotateCcw, Save } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { put } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { duracion, hhmm, pesos } from '@/lib/formato'
import { useDatos } from '@/lib/useDatos'
import { Boton } from '@/ui/Boton'
import { Cargando, MensajeError } from '@/ui/Estados'
import { deHhmm } from '@shared/tiempo'
import type { FranjaTrafico, RedondeoExtra } from '@shared/optimizador/tipos'
import { redondearExtra } from '@shared/optimizador/evaluar'
import { Bloque } from './Configuracion'

export type ParametrosNegocio = {
  inicioMin: number
  pagasMin: number
  extraMaxMin: number
  costoServicio: number
  pctHoraExtra: number
  redondeoExtra: RedondeoExtra
  cargaMin: number
  cargaMinPorBulto: number
  vueltasMax: number
  atencionBaseMin: number
  atencionPorBultoMin: number
  atencionExpresoMin: number
  capacidadBultos: number
  costoRegresoOperario: number
  costoKm: number
  trafico: FranjaTrafico[]
  optimizarMs: number
}

type Tipo = 'hora' | 'horas' | 'min' | 'pesos' | 'pct' | 'num' | 'seg'
type Def = { clave: Exclude<keyof ParametrosNegocio, 'redondeoExtra' | 'trafico'>; etiqueta: string; ayuda: string; tipo: Tipo; unidad?: string }

const GRUPOS: { titulo: string; bajada: string; campos: Def[] }[] = [
  {
    titulo: 'La jornada',
    bajada: 'Cuándo se cita a los camiones y cuántas horas cubre el servicio.',
    campos: [
      { clave: 'inicioMin', etiqueta: 'Hora de citación', tipo: 'hora', ayuda: 'A qué hora llegan al depósito por defecto. Desde ahí se empieza a pagar.' },
      { clave: 'pagasMin', etiqueta: 'Horas pagas', tipo: 'horas', unidad: 'h', ayuda: 'Las horas que cubre el servicio del día. Lo que pase de esto es extra.' },
      { clave: 'extraMaxMin', etiqueta: 'Extra máxima permitida', tipo: 'min', unidad: 'min', ayuda: 'Cuánta extra puede usar la ruta sugerida. 0 = todo tiene que entrar en las horas pagas.' },
      { clave: 'vueltasMax', etiqueta: 'Vueltas por jornada', tipo: 'num', ayuda: 'Cuántas veces puede volver a cargar y salir de nuevo el mismo camión.' },
    ],
  },
  {
    titulo: 'Carga y atención',
    bajada: 'Los tiempos que no son manejo: cargar en el depósito y atender en cada destino.',
    campos: [
      { clave: 'cargaMin', etiqueta: 'Carga en el depósito', tipo: 'min', unidad: 'min', ayuda: 'Antes de cada vuelta (la primera incluida).' },
      { clave: 'cargaMinPorBulto', etiqueta: 'Carga por bulto', tipo: 'num', unidad: 'min', ayuda: 'Se suma a la carga fija, por cada bulto de la vuelta.' },
      { clave: 'atencionBaseMin', etiqueta: 'Atención en un cliente', tipo: 'min', unidad: 'min', ayuda: 'Estacionar, bajar, que firmen. Si el destino tiene su tiempo propio (o el aprendido con el GPS), manda ese.' },
      { clave: 'atencionPorBultoMin', etiqueta: 'Atención por bulto', tipo: 'num', unidad: 'min', ayuda: 'Se suma a la atención base por cada bulto que se baja.' },
      { clave: 'atencionExpresoMin', etiqueta: 'Atención en un expreso', tipo: 'min', unidad: 'min', ayuda: 'Los depósitos de expresos suelen tener fila: base más larga.' },
    ],
  },
  {
    titulo: 'Capacidad y costos',
    bajada: 'Lo general: cada vehículo puede tener lo suyo en Flota.',
    campos: [
      { clave: 'capacidadBultos', etiqueta: 'Capacidad por defecto', tipo: 'num', unidad: 'bultos', ayuda: 'Bultos por vuelta cuando el vehículo no tiene la suya cargada.' },
      { clave: 'costoServicio', etiqueta: 'Costo del servicio', tipo: 'pesos', unidad: 'por día', ayuda: 'Lo que se paga por las horas pagas si el vehículo no tiene su costo propio.' },
      { clave: 'pctHoraExtra', etiqueta: 'Valor de la hora extra', tipo: 'pct', unidad: '% del servicio', ayuda: 'Cada hora extra vale este porcentaje del servicio del día.' },
      { clave: 'costoRegresoOperario', etiqueta: 'Uber del operario', tipo: 'pesos', ayuda: 'Cuando la jornada termina en la última entrega, el operario vuelve por su cuenta: este es el costo estimado de ese viaje.' },
      { clave: 'costoKm', etiqueta: 'Costo por km', tipo: 'pesos', unidad: 'por km', ayuda: 'Sólo si pagamos el combustible aparte. 0 si va incluido en el servicio.' },
    ],
  },
  {
    titulo: 'El optimizador',
    bajada: 'Cuánto piensa el "Sugerir" antes de contestar.',
    campos: [{ clave: 'optimizarMs', etiqueta: 'Tiempo para sugerir', tipo: 'seg', unidad: 'segundos', ayuda: 'Más tiempo = rutas un poco mejores, pero esperás más. Entre 2 y 5 segundos anda bien.' }],
  },
]

/** Del valor guardado al texto del campo, y de vuelta. */
function aTexto(v: number, t: Tipo): string {
  if (t === 'hora') return hhmm(v)
  if (t === 'horas') return String(v / 60).replace('.', ',')
  if (t === 'seg') return String(v / 1000).replace('.', ',')
  return String(v).replace('.', ',')
}
function deTexto(s: string, t: Tipo): number | null {
  if (t === 'hora') return deHhmm(s)
  const n = Number(s.trim().replace(/\./g, t === 'pesos' ? '' : '.').replace(',', '.'))
  if (!Number.isFinite(n) || s.trim() === '') return null
  if (t === 'horas') return Math.round(n * 60)
  if (t === 'seg') return Math.round(n * 1000)
  if (t === 'min') return Math.round(n)
  return n
}

export function Parametros() {
  const { puedeEditar } = useSesion()
  const { datos, error, setDatos } = useDatos<ParametrosNegocio>('/api/parametros')
  const [texto, setTexto] = useState<Record<string, string>>({})
  const [redondeo, setRedondeo] = useState<RedondeoExtra | null>(null)
  const [guardando, setGuardando] = useState(false)

  const original = useMemo(() => {
    if (!datos) return {}
    const o: Record<string, string> = {}
    for (const g of GRUPOS) for (const c of g.campos) o[c.clave] = aTexto(datos[c.clave], c.tipo)
    return o
  }, [datos])
  useEffect(() => {
    setTexto(original)
    if (datos) setRedondeo(datos.redondeoExtra)
  }, [original, datos])

  if (error) return <MensajeError>{error}</MensajeError>
  if (!datos || !redondeo) return <Cargando />

  const defs = GRUPOS.flatMap((g) => g.campos)
  const cambios: Partial<ParametrosNegocio> = {}
  const errores: string[] = []
  for (const c of defs) {
    if (texto[c.clave] === original[c.clave]) continue
    const v = deTexto(texto[c.clave] ?? '', c.tipo)
    if (v == null) errores.push(c.etiqueta)
    else (cambios as Record<string, number>)[c.clave] = v
  }
  if (JSON.stringify(redondeo) !== JSON.stringify(datos.redondeoExtra)) cambios.redondeoExtra = redondeo
  const sucio = Object.keys(cambios).length > 0 || errores.length > 0

  const vista = { ...datos, ...cambios }
  const valorHora = vista.pagasMin > 0 ? vista.costoServicio / (vista.pagasMin / 60) : 0
  const horaExtra = (vista.costoServicio * vista.pctHoraExtra) / 100

  const guardar = async () => {
    if (errores.length) return toast.error(`Revisá: ${errores.join(', ')}`)
    setGuardando(true)
    try {
      const nuevo = await put<ParametrosNegocio>('/api/parametros', cambios)
      setDatos(nuevo)
      toast.success('Parámetros guardados')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGuardando(false)
    }
  }

  return (
    <div className="space-y-5 pb-20">
      <div className="vidrio grid gap-4 rounded-xl2 p-5 sm:grid-cols-3">
        <Resumen etiqueta="Una jornada" valor={pesos(vista.costoServicio)} detalle={`${duracion(vista.pagasMin)} desde las ${hhmm(vista.inicioMin)}`} />
        <Resumen etiqueta="La hora del servicio" valor={pesos(valorHora)} detalle="lo que vale una hora de las pagas" />
        <Resumen etiqueta="Una hora extra" valor={pesos(horaExtra)} detalle={`${vista.pctHoraExtra} % del servicio`} tono="text-naranja" />
      </div>

      {GRUPOS.map((g, gi) => (
        <Bloque key={g.titulo} titulo={g.titulo} bajada={g.bajada}>
          <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">
            {g.campos.map((c) => {
              const invalido = texto[c.clave] !== original[c.clave] && deTexto(texto[c.clave] ?? '', c.tipo) == null
              return (
                <label key={c.clave} className="block">
                  <span className="mb-1.5 flex items-baseline justify-between gap-2 text-sm font-medium">
                    {c.etiqueta}
                    {texto[c.clave] !== original[c.clave] && <span className="text-[10px] font-normal text-magenta">cambiado</span>}
                  </span>
                  <div className="relative">
                    <input
                      disabled={!puedeEditar}
                      inputMode={c.tipo === 'hora' ? 'text' : 'decimal'}
                      value={texto[c.clave] ?? ''}
                      onChange={(e) => setTexto({ ...texto, [c.clave]: e.target.value })}
                      className={cn(
                        'h-10 w-full rounded-xl border bg-superficie-2/70 px-3 text-sm numeros outline-none transition focus:ring-2 focus:ring-celeste/20 disabled:opacity-60',
                        c.unidad && 'pr-28',
                        invalido ? 'border-rojo/60' : 'border-borde focus:border-celeste/60',
                      )}
                    />
                    {c.unidad && <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-tenue">{c.unidad}</span>}
                  </div>
                  <span className="mt-1 block text-xs text-suave">{c.ayuda}</span>
                </label>
              )
            })}
          </div>
          {gi === 0 && <EditorRedondeo valor={redondeo} alCambiar={setRedondeo} horaExtra={horaExtra} editable={puedeEditar} />}
        </Bloque>
      ))}

      <AnimatePresence>
        {sucio && puedeEditar && (
          <motion.div
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            className="vidrio sticky bottom-4 z-20 flex items-center justify-between gap-3 rounded-xl2 px-4 py-3 shadow-flota"
          >
            <span className="text-sm text-suave">{errores.length ? <span className="text-rojo">Revisá: {errores.join(', ')}</span> : `${Object.keys(cambios).length} cambio(s) sin guardar`}</span>
            <div className="flex gap-2">
              <Boton
                variante="fantasma"
                icono={<RotateCcw className="size-4" />}
                onClick={() => {
                  setTexto(original)
                  setRedondeo(datos.redondeoExtra)
                }}
              >
                Descartar
              </Boton>
              <Boton variante="primario" icono={<Save className="size-4" />} cargando={guardando} onClick={() => void guardar()}>
                Guardar
              </Boton>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function Resumen({ etiqueta, valor, detalle, tono }: { etiqueta: string; valor: string; detalle: string; tono?: string }) {
  return (
    <div>
      <div className="text-[11px] font-medium tracking-wide text-tenue uppercase">{etiqueta}</div>
      <div className={cn('font-display text-2xl font-semibold', tono)}>{valor}</div>
      <div className="text-xs text-suave">{detalle}</div>
    </div>
  )
}

const EJEMPLOS = [8, 12, 25, 50, 70, 100, 130]

function EditorRedondeo({ valor, alCambiar, horaExtra, editable }: { valor: RedondeoExtra; alCambiar: (r: RedondeoExtra) => void; horaExtra: number; editable: boolean }) {
  const tol = valor.tipo === 'exacto' ? 0 : valor.toleranciaMin
  return (
    <div className="mt-6 rounded-xl border border-borde bg-superficie-2/40 p-4">
      <div className="mb-3 text-sm font-medium">Cómo se paga la extra</div>
      <div className="flex flex-wrap items-end gap-4">
        <label>
          <span className="mb-1 block text-xs text-suave">Redondeo</span>
          <select
            disabled={!editable}
            value={valor.tipo}
            onChange={(e) => {
              const tipo = e.target.value as RedondeoExtra['tipo']
              alCambiar(tipo === 'exacto' ? { tipo } : { tipo, toleranciaMin: tol || 10 })
            }}
            className="h-10 rounded-xl border border-borde bg-superficie-2/70 px-3 text-sm outline-none focus:border-celeste/60"
          >
            <option value="hora_cercana">A la hora más cercana (mínimo 1 h)</option>
            <option value="hora_arriba">Por hora completa, hacia arriba</option>
            <option value="exacto">Por minuto, sin redondeo</option>
          </select>
        </label>
        {valor.tipo !== 'exacto' && (
          <label>
            <span className="mb-1 block text-xs text-suave">Tolerancia (no se paga hasta)</span>
            <div className="relative w-36">
              <input
                disabled={!editable}
                type="number"
                min={0}
                max={59}
                value={valor.toleranciaMin}
                onChange={(e) => alCambiar({ ...valor, toleranciaMin: Math.max(0, Math.min(59, Number(e.target.value) || 0)) })}
                className="h-10 w-full rounded-xl border border-borde bg-superficie-2/70 px-3 pr-12 text-sm numeros outline-none focus:border-celeste/60"
              />
              <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-tenue">min</span>
            </div>
          </label>
        )}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {EJEMPLOS.map((m) => {
          const paga = redondearExtra(m, valor)
          return (
            <div key={m} className="rounded-lg border border-borde bg-superficie px-2.5 py-1.5 text-xs numeros">
              <span className="text-suave">{duracion(m)}</span> → <b className={paga ? 'text-naranja' : 'text-verde'}>{paga ? duracion(paga) : 'no se paga'}</b>
              {paga > 0 && <span className="ml-1 text-tenue">({pesos((paga / 60) * horaExtra)})</span>}
            </div>
          )
        })}
      </div>
      <p className="mt-3 text-xs text-tenue">Si en Costos aparece una jornada marcada porque se pagó extra por menos minutos que la tolerancia, revisá este número con lo que se acordó con los transportistas.</p>
    </div>
  )
}
