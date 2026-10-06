/**
 * El modo demo en la web. Lo prende cada persona (admin o analista) desde el riel: el servidor marca su sesión y desde
 * ahí toda la API le contesta con la base de la demo (server/demo). Acá:
 *  - se lee si está prendida antes de dibujar las pantallas (el "hoy" y la hora de la demo valen desde el primer
 *    dibujo: lib/reloj);
 *  - con la demo prendida se vuelve a leer cada 5 s: trae su reloj (acelerable) y un resumen, y le avisa al servidor que
 *    alguien la mira (sin nadie mirando, el reloj de la demo se congela);
 *  - prender, apagar y cada escenario recargan la página: así ninguna pantalla se queda con datos del otro lado. Las
 *    otras pestañas de este navegador (la misma sesión) se enteran y también se recargan.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { ErrorApi, get, post, put } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { fijarRelojDemo } from '@/lib/reloj'
import { Cargando } from '@/ui/Estados'

export type Velocidad = 1 | 5 | 20
export type RelojDemo = { ahora: number; real: number; velocidad: Velocidad; pausado: boolean; pausaManual: boolean }
export type IncidenteProximo = { jornadaId: number; tipo: string; texto: string; en: number }
export type ResumenDemo = {
  fecha: string
  porSalir: number
  remitos: number
  pendientes: number
  entregados: number
  noEntregados: number
  jornadas: number
  enViaje: number
  terminadas: number
  simulador: {
    camiones: { jornadaId: number; vehiculo: string; chofer: string; estado: 'esperando' | 'en_viaje' | 'termino'; entregas: number; paradas: number }[]
    proximos: IncidenteProximo[]
  }
}
export type EstadoDemo = {
  prendida: boolean
  puede: boolean
  ocupado?: string | null
  /** La historia para Costos que se arma de fondo después de "Día completo". */
  historia?: { hechos: number; total: number } | null
  /** Cambia cuando la demo se rearma (un escenario o un reinicio, desde esta pestaña u otra). */
  generacion?: number
  reloj?: RelojDemo
  resumen?: ResumenDemo
}
export type Escenario = 'dia-completo' | 'pedidos-nuevos' | 'armar-dia' | 'camiones-en-viaje'

type ValorDemo = {
  estado: EstadoDemo | null
  prendida: boolean
  puede: boolean
  /** Lo que se está haciendo ahora (prender, un escenario…), para mostrarlo y no dejar tocar otra cosa. */
  trabajando: string | null
  panelAbierto: boolean
  setPanelAbierto: (v: boolean) => void
  prender: () => Promise<void>
  apagar: () => Promise<void>
  escenario: (e: Escenario) => Promise<void>
  reiniciar: () => Promise<void>
  reloj: (c: { velocidad?: Velocidad; pausado?: boolean }) => Promise<void>
}

const Ctx = createContext<ValorDemo | null>(null)

/** Para que las otras pestañas de este navegador se enteren de que se prendió o apagó (evento storage). */
const CLAVE_CAMBIO = 'tms:demo:cambio'
const CLAVE_PANEL = 'tms:demo:panel'
/** El aviso que se muestra después de recargar ("Listo: …"). */
const CLAVE_AVISO = 'tms:demo:aviso'
/** Con la demo prendida, cada cuánto se lee su estado (y se le avisa al servidor que alguien mira). */
export const CADA_MS = 5_000

const QUE: Record<Escenario, string> = {
  'dia-completo': 'Armando el día completo…',
  'pedidos-nuevos': 'Sumando pedidos nuevos…',
  'armar-dia': 'Armando y confirmando el plan de hoy…',
  'camiones-en-viaje': 'Poniendo los camiones en la calle…',
}

function guardar(clave: string, valor: string, sesion = false) {
  try {
    ;(sesion ? sessionStorage : localStorage).setItem(clave, valor)
  } catch {
    /* sin almacenamiento: no pasa nada */
  }
}

function leerGuardado(clave: string, sesion = false): string | null {
  try {
    return (sesion ? sessionStorage : localStorage).getItem(clave)
  } catch {
    return null
  }
}

/** Lo que dice el resultado de cada escenario, para el aviso de después de recargar. */
export function textoResultado(e: Escenario, r: Record<string, unknown>): string {
  const n = (x: unknown) => (typeof x === 'number' ? x : 0)
  if (e === 'dia-completo') {
    const p = r.pedidos as Record<string, unknown> | undefined
    const d = r.dia as { jornadas?: unknown[] } | undefined
    const v = r.viaje as Record<string, unknown> | undefined
    return `Día completo: ${n(p?.remitos)} remitos, ${d?.jornadas?.length ?? 0} camiones confirmados y ${n(v?.enViaje)} en la calle.`
  }
  if (e === 'pedidos-nuevos') return `Llegaron ${n(r.remitos)} pedidos nuevos para repartir.`
  if (e === 'armar-dia') return `Plan de hoy confirmado: ${(r.jornadas as unknown[] | undefined)?.length ?? 0} camiones y ${n(r.paradas)} paradas.`
  return `${n(r.camiones)} camiones en la calle (${n(r.enViaje)} ya habían salido).`
}

/** Recarga con una cortina linda de por medio (la pone PanelDemo/CortinaDemo mientras `trabajando` dice "recargando"). */
function recargar() {
  setTimeout(() => window.location.reload(), 450)
}

export function ProveedorDemo({ children }: { children: ReactNode }) {
  const { usuario } = useSesion()
  const [estado, setEstado] = useState<EstadoDemo | null>(null)
  const [listo, setListo] = useState(false)
  const [trabajando, setTrabajando] = useState<string | null>(null)
  const [panelAbierto, setPanel] = useState(() => leerGuardado(CLAVE_PANEL) !== '0')
  const inicial = useRef<boolean | null>(null)
  const generacion = useRef<number | null>(null)
  const ocupada = useRef(false)

  const leer = useCallback(async () => {
    try {
      const e = await get<EstadoDemo>('/api/demo/estado')
      fijarRelojDemo(e.prendida && e.reloj ? e.reloj : null)
      setEstado(e)
      // La prendieron o apagaron desde otra pestaña (o se apagó sola): esta pestaña tiene datos del otro lado.
      if (inicial.current == null) inicial.current = e.prendida
      else if (inicial.current !== e.prendida) {
        setTrabajando(e.prendida ? 'Entrando al modo demo…' : 'Volviendo a lo real…')
        recargar()
        return
      }
      // La demo se rearmó desde otra pestaña (u otra persona): lo que hay en pantalla es de la demo de antes.
      if (e.prendida && e.generacion != null) {
        if (generacion.current == null) generacion.current = e.generacion
        else if (generacion.current !== e.generacion && !ocupada.current) {
          ocupada.current = true
          setTrabajando('La demo cambió: recargando…')
          recargar()
        }
      }
    } catch (err) {
      if (!(err instanceof ErrorApi) || err.status >= 500) console.warn('Modo demo: no pude leer el estado', err)
    } finally {
      setListo(true)
    }
  }, [])

  useEffect(() => {
    inicial.current = null
    if (usuario) void leer()
    else {
      fijarRelojDemo(null)
      setEstado(null)
      setListo(true)
    }
  }, [usuario, leer])

  const prendida = !!estado?.prendida
  // Con la demo prendida: el latido (el reloj de la demo sigue andando mientras alguien mira) y la hora al día.
  useEffect(() => {
    if (!prendida) return
    const t = setInterval(() => void leer(), CADA_MS)
    const alVolver = () => document.visibilityState === 'visible' && void leer()
    document.addEventListener('visibilitychange', alVolver)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', alVolver)
    }
  }, [prendida, leer])

  // Otra pestaña la prendió o la apagó.
  useEffect(() => {
    const alCambiar = (e: StorageEvent) => e.key === CLAVE_CAMBIO && void leer()
    window.addEventListener('storage', alCambiar)
    return () => window.removeEventListener('storage', alCambiar)
  }, [leer])

  // El aviso del escenario que terminó antes de recargar.
  useEffect(() => {
    if (!listo) return
    const aviso = leerGuardado(CLAVE_AVISO, true)
    if (!aviso) return
    try {
      sessionStorage.removeItem(CLAVE_AVISO)
    } catch {
      /* nada */
    }
    toast.success(aviso, { duration: 7000 })
  }, [listo])

  // La pestaña dice que es la demo.
  useEffect(() => {
    const base = document.title.replace(/^DEMO · /, '')
    document.title = prendida ? `DEMO · ${base}` : base
  }, [prendida])

  const setPanelAbierto = useCallback((v: boolean) => {
    setPanel(v)
    guardar(CLAVE_PANEL, v ? '1' : '0')
  }, [])

  const cambiar = useCallback(async (ruta: string, cartel: string) => {
    setTrabajando(cartel)
    try {
      await post(ruta)
      guardar(CLAVE_CAMBIO, String(Date.now()))
      if (ruta.endsWith('/prender')) guardar(CLAVE_PANEL, '1')
      recargar()
    } catch (err) {
      setTrabajando(null)
      toast.error((err as Error).message)
    }
  }, [])

  const escenario = useCallback(async (e: Escenario) => {
    ocupada.current = true
    setTrabajando(QUE[e])
    try {
      const r = await post<{ resultado: Record<string, unknown> }>(`/api/demo/escenarios/${e}`)
      guardar(CLAVE_AVISO, textoResultado(e, r.resultado), true)
      // Después, la pantalla entera para mostrar lo que pasó (el panel vuelve con "Panel demo").
      guardar(CLAVE_PANEL, '0')
      setTrabajando('Listo: recargando…')
      recargar()
    } catch (err) {
      ocupada.current = false
      setTrabajando(null)
      toast.error((err as Error).message)
      void leer()
    }
  }, [leer])

  const reiniciar = useCallback(async () => {
    ocupada.current = true
    setTrabajando('Reiniciando la demo…')
    try {
      await post('/api/demo/reiniciar')
      guardar(CLAVE_AVISO, 'Demo reiniciada: quedó vacía, con el depósito y la flota de la demo.', true)
      guardar(CLAVE_PANEL, '1')
      recargar()
    } catch (err) {
      ocupada.current = false
      setTrabajando(null)
      toast.error((err as Error).message)
    }
  }, [])

  const reloj = useCallback(async (c: { velocidad?: Velocidad; pausado?: boolean }) => {
    try {
      const e = await put<EstadoDemo>('/api/demo/reloj', c)
      fijarRelojDemo(e.prendida && e.reloj ? e.reloj : null)
      setEstado(e)
    } catch (err) {
      toast.error((err as Error).message)
    }
  }, [])

  if (!listo) return <Cargando className="h-full" />
  return (
    <Ctx.Provider
      value={{
        estado,
        prendida,
        puede: !!estado?.puede,
        trabajando,
        panelAbierto,
        setPanelAbierto,
        prender: () => cambiar('/api/demo/prender', 'Entrando al modo demo…'),
        apagar: () => cambiar('/api/demo/apagar', 'Volviendo a lo real…'),
        escenario,
        reiniciar,
        reloj,
      }}
    >
      {children}
    </Ctx.Provider>
  )
}

export function useDemo(): ValorDemo {
  const v = useContext(Ctx)
  if (!v) throw new Error('useDemo fuera de ProveedorDemo')
  return v
}
