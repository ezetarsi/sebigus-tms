/**
 * App del chofer (/chofer, y empaquetada en la app Android "Rutas Sebigus").
 *
 * Entra con el código de 6 dígitos de su jornada. Ve la ruta del día (mapa + la parada que toca),
 * navega con Google Maps o Waze, marca Llegué / Entregué (con las fotos del remito firmado) / No
 * pude, carga gastos y al final toca Terminé: la jornada termina en la última entrega. Funciona sin
 * señal: todo va a una cola guardada en el teléfono que se manda sola cuando vuelve la conexión (las
 * fotos también: la cabecera dice cómo va la subida), y la ruta queda guardada para abrir sin internet.
 */
import { CheckCircle2, Clock, CloudOff, Flag, Loader2, Menu, Package, Play, RefreshCw, Route, TriangleAlert, Truck, WifiOff } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { cn } from '@/lib/cn'
import { ahoraMs } from '@/lib/reloj'
import './chofer.css'
import { entero } from '@/lib/formato'
import { duracion, hhmm } from '@shared/tiempo'
import { estaCerrada, metrosEntre, type MiJornada, type OpChofer, type ParadaChofer } from '@shared/chofer'
import { guardar, leer } from './almacen'
import { cola, pausaDe, rechazadasDeVerdad, useCola, type EstadoCola } from './cola'
import { direccionLegible, nombreLegible } from './destino'
import { esSinConexion, esSinSesion, guardarSesion, leerSesion, nuevoId, pedir, type Sesion } from './conexion'
import { aplicarOp, enEspera, fusionar, hastaDeJornada, numeroDe, paradaActual, progreso, rastreoActivo, todasLasParadas, vuelveACargar } from './estado'
import type { FotoLista } from './foto'
import { HojaEntrega, HojaGastos, HojaNoPude } from './Formularios'
import { FotosDeParada, IndicadorFotos } from './FotosRemito'
import { avisoDelRastreo, useGps, usePuntosSinMandar } from './gps'
import { ChipEnvio, HojaMenu, HojaParadas, HojaPendientes } from './Listas'
import { MapaRuta } from './MapaRuta'
import { pesosExactos } from './numeros'
import { esNativo, Rastreo } from './nativo'
import { PantallaCodigo } from './PantallaCodigo'
import { esTokenDemo, useRelojDemoChofer } from './relojDemo'
import { registrarSinSenal } from './sinSenal'
import { fmtBultos, horaDe, TarjetaDeposito, TarjetaParada } from './TarjetaParada'
import { BotonGrande, Hoja, vibrar } from './ui'

// ───────────────────────────── Tema (día / noche) ─────────────────────────────

const CLAVE_TEMA = 'tms:chofer:tema'

function useTemaChofer(): [boolean, () => void] {
  const [oscuro, setOscuro] = useState(() => {
    try {
      return localStorage.getItem(CLAVE_TEMA) === 'dark'
    } catch {
      return false
    }
  })
  useEffect(() => {
    // De día, claro y con mucho contraste (se lee al sol). No toca el tema guardado de la web de logística.
    const t = oscuro ? 'dark' : 'light'
    document.documentElement.dataset.theme = t
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', oscuro ? '#14161d' : '#f6f2ec')
    window.dispatchEvent(new CustomEvent('tms:tema', { detail: t }))
  }, [oscuro])
  // Los acentos más oscuros del tema claro (chofer.css) valen sólo mientras está abierta la app del chofer.
  useEffect(() => {
    document.documentElement.dataset.app = 'chofer'
    return () => {
      delete document.documentElement.dataset.app
    }
  }, [])
  const alternar = useCallback(() => {
    setOscuro((o) => {
      try {
        localStorage.setItem(CLAVE_TEMA, o ? 'light' : 'dark')
      } catch {
        /* sin almacenamiento */
      }
      return !o
    })
  }, [])
  return [oscuro, alternar]
}

// ───────────────────────────── Raíz: código o jornada ─────────────────────────────

export function Chofer() {
  const [oscuro, alternarTema] = useTemaChofer()
  const [codigoUrl] = useState(() => new URLSearchParams(window.location.search).get('codigo'))
  const [sesion, setSesion] = useState<Sesion | null>(() => {
    const s = leerSesion()
    return s && (!codigoUrl || codigoUrl === s.codigo) ? s : null
  })
  const [aviso, setAviso] = useState<string | null>(null)

  // Lo que quedó de antes (otra sesión, la app cerrada sin señal) se sigue mandando, aun desde la pantalla del código.
  useEffect(() => {
    void cola.iniciar().then(() => cola.ahora())
  }, [])
  // Si el navegador recarga la pestaña sin señal, la app abre igual (sinSenal.ts).
  useEffect(() => registrarSinSenal(), [])

  const entrar = (s: Sesion) => {
    guardarSesion(s)
    setSesion(s)
    setAviso(null)
    if (codigoUrl) window.history.replaceState(null, '', window.location.pathname)
  }

  const alVencer = useCallback(() => {
    setAviso('Tu código venció o cambió. Volvé a ingresarlo: lo que hiciste quedó guardado en el teléfono.')
    setSesion(null)
    // Sin sesión no se sigue al chofer: el GPS deja de medir (lo guardado sale al volver a entrar).
    if (esNativo()) void Rastreo.detener().catch(() => {})
  }, [])

  const alSalir = useCallback(async () => {
    guardarSesion(null)
    // Lo que falta mandar NO se borra: sale solo con el token de cada cosa en cuanto haya señal.
    cola.configurar(null, null)
    if (esNativo()) await Rastreo.detener().catch(() => {})
    setSesion(null)
  }, [])

  return (
    <Marco>
      {sesion ? (
        <PantallaJornada key={`${sesion.jornadaId}:${sesion.token}`} sesion={sesion} oscuro={oscuro} alternarTema={alternarTema} alVencer={alVencer} alSalir={alSalir} />
      ) : (
        <CodigoConCola inicial={codigoUrl} aviso={aviso} alEntrar={entrar} />
      )}
    </Marco>
  )
}

/**
 * Una columna del ancho de un celular: en la compu (quien toca "¿Sos chofer?" en el ingreso) no se estira a
 * 1920 px con teclas de 600 px. En el teléfono es la pantalla entera.
 */
function Marco({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-[100dvh] bg-fondo md:bg-superficie-2">
      <div className="relative mx-auto min-h-[100dvh] w-full max-w-md bg-fondo md:border-x md:border-borde md:shadow-flota">{children}</div>
    </div>
  )
}

/** La pantalla del código, con lo que quedó de antes y se sigue mandando solo. */
function CodigoConCola(props: Omit<React.ComponentProps<typeof PantallaCodigo>, 'sinEnviar' | 'noRecibidas'>) {
  const c = useCola()
  return <PantallaCodigo {...props} sinEnviar={c.items.length} noRecibidas={rechazadasDeVerdad(c).length} />
}

// ───────────────────────────── La jornada ─────────────────────────────

type Hojas = 'entrega' | 'nopude' | 'gastos' | 'paradas' | 'pendientes' | 'menu' | 'terminar' | 'parada' | null

function PantallaJornada({ sesion, oscuro, alternarTema, alVencer, alSalir }: { sesion: Sesion; oscuro: boolean; alternarTema: () => void; alVencer: () => void; alSalir: () => void }) {
  const c = useCola()
  const [base, setBase] = useState<MiJornada | null>(null)
  const [cargando, setCargando] = useState(true)
  const [errorCarga, setErrorCarga] = useState<string | null>(null)
  const [hoja, setHoja] = useState<Hojas>(null)
  const [elegida, setElegida] = useState<number | null>(null)
  const [ahora, setAhora] = useState(ahoraMs)
  // Con una jornada de la demo, la hora es la del reloj de la demo (relojDemo.ts).
  useRelojDemoChofer(sesion.token, () => setAhora(ahoraMs()))
  const clave = `jornada:${sesion.jornadaId}`

  // La cola: con este token y esta jornada. Lo que el servidor confirma se suma a la copia local.
  useEffect(() => {
    void cola.iniciar().then(() => cola.configurar(sesion.token, sesion.jornadaId))
    cola.alConfirmar = (op: OpChofer) =>
      setBase((b) => {
        if (!b) return b
        const nueva = aplicarOp(b, op)
        void guardar(clave, nueva)
        return nueva
      })
    return () => {
      cola.alConfirmar = null
    }
  }, [sesion, clave])

  const recargar = useCallback(async () => {
    try {
      const j = await pedir<MiJornada>('/api/chofer/jornada', { token: sesion.token })
      setBase(j)
      setErrorCarga(null)
      void guardar(clave, j)
    } catch (e) {
      if (esSinSesion(e)) alVencer()
      else setErrorCarga(esSinConexion(e) ? 'sin-senal' : (e as Error).message)
    } finally {
      setCargando(false)
    }
  }, [sesion.token, clave, alVencer])

  // Primero lo guardado en el teléfono (abre sin señal), después lo del servidor.
  useEffect(() => {
    void leer<MiJornada>(clave).then((j) => {
      if (j) {
        setBase((b) => b ?? j)
        setCargando(false)
      }
    })
    void recargar()
    const online = () => void recargar()
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [clave, recargar])

  // La cola chocó con la jornada en borrador (o cancelada): se trae la ruta ya, para mostrarlo sin esperar al minuto.
  const pausada = pausaDe(c, sesion.jornadaId)?.estado ?? null
  useEffect(() => {
    if (pausada) void recargar()
  }, [pausada, recargar])
  // Y apenas logística la vuelve a confirmar, lo que esperaba sale sin esperar el próximo reintento (y deja de decir "en espera").
  const esperando = base ? enEspera(base) : false
  useEffect(() => {
    if (base && !esperando && pausaDe(cola.actual, sesion.jornadaId)) cola.reanudar(sesion.jornadaId)
  }, [base, esperando, sesion.jornadaId])
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === 'visible' && void recargar(), esperando ? 15_000 : 60_000)
    const reloj = setInterval(() => setAhora(ahoraMs()), 30_000)
    return () => {
      clearInterval(t)
      clearInterval(reloj)
    }
  }, [recargar, esperando])

  // Cuando la cola se vacía, traer la versión del servidor (con lo que haya cambiado logística).
  const n = c.items.length
  useEffect(() => {
    if (n === 0 && base) void recargar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n === 0])

  // Sólo si el servidor venció ESTE token (no uno viejo que la cola todavía tenía anotado).
  const vencida = c.tokenVencido === sesion.token
  useEffect(() => {
    if (vencida) alVencer()
  }, [vencida, alVencer])

  const pendientes = useMemo(() => c.items.filter((i) => i.jornadaId === sesion.jornadaId).map((i) => i.op), [c.items, sesion.jornadaId])
  const j = useMemo(() => (base ? fusionar(base, pendientes) : null), [base, pendientes])
  // Mide con la jornada en curso hasta el cierre de su día (la misma hora que el tope del servicio nativo).
  const gps = useGps(rastreoActivo(j, pendientes, ahora), sesion, j?.fecha)
  const noGuardadas = rechazadasDeVerdad(c).length

  // Confirmación corta sobre el mapa (no tapa ningún botón ni se puede tocar sin querer).
  const [aviso, setAviso] = useState<{ texto: string; detalle?: string; n: number } | null>(null)
  useEffect(() => {
    if (!aviso) return
    const t = setTimeout(() => setAviso(null), 2600)
    return () => clearTimeout(t)
  }, [aviso])

  const hacer = useCallback(
    async (op: OpChofer, adjunto: FotoLista[] | Blob | null = null) => {
      vibrar(35)
      await cola.agregar(op, adjunto)
      const sinSenal = !navigator.onLine || cola.actual.sinConexion
      const textos: Partial<Record<OpChofer['tipo'], string>> = {
        entregada: '¡Entrega registrada!',
        no_entregada: 'Quedó registrado que no se entregó',
        llegue: 'Llegada marcada',
        iniciar: '¡Buen viaje!',
      }
      const t = textos[op.tipo]
      const fotos = Array.isArray(adjunto) ? adjunto.length : 0
      const queFotos = fotos === 1 ? 'la foto' : `las ${fotos} fotos`
      const detalle = sinSenal
        ? fotos
          ? `Sin señal: la entrega y ${queFotos} se mandan solas cuando vuelva.`
          : 'Sin señal: se manda solo cuando vuelva.'
        : fotos
          ? `Subiendo ${queFotos}: podés seguir.`
          : op.tipo === 'entregada' && op.sinFoto
            ? 'Sin foto del remito: logística recibe el aviso.'
            : undefined
      if (t) setAviso({ texto: t, detalle, n: Date.now() })
    },
    [],
  )

  if (!j) {
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-fondo p-6 text-center text-texto">
        {cargando ? (
          <>
            <Loader2 className="size-10 animate-spin text-magenta" />
            <div className="font-display text-xl font-bold">Bajando tu ruta…</div>
          </>
        ) : (
          <>
            {errorCarga === 'sin-senal' ? <WifiOff className="size-12 text-naranja" /> : <CloudOff className="size-12 text-rojo" />}
            <div className="font-display text-2xl font-bold">{errorCarga === 'sin-senal' ? 'No hay señal' : 'No pude bajar tu ruta'}</div>
            <div className="max-w-xs text-lg text-suave">
              {errorCarga === 'sin-senal' ? 'La primera vez hace falta internet para bajar la ruta. Después anda sin señal.' : errorCarga}
            </div>
            <BotonGrande chico className="max-w-xs" icono={<RefreshCw className="size-5" />} onClick={() => void recargar()}>
              Probar de nuevo
            </BotonGrande>
            <button className="min-h-12 px-3 text-base text-suave underline" onClick={alSalir}>
              Entrar con otro código
            </button>
          </>
        )}
      </div>
    )
  }

  if (j.estado === 'terminada') return <PantallaFin j={j} c={c} alSalir={alSalir} alVerPendientes={() => setHoja('pendientes')} hoja={<HojaPendientes c={c} j={j} abierta={hoja === 'pendientes'} alCerrar={() => setHoja(null)} />} />

  const espera = enEspera(j)
  const pr = progreso(j)
  const actual = paradaActual(j)
  const elegidaP = elegida != null ? todasLasParadas(j).find((p) => p.id === elegida) ?? null : null
  // La parada sobre la que actúan los formularios: la elegida en la lista o la actual.
  const objetivo: ParadaChofer | null = hoja === 'entrega' || hoja === 'nopude' ? (elegidaP ?? actual) : actual
  const todoCerrado = pr.total > 0 && pr.cerradas === pr.total
  const abrir = (h: Hojas, paradaId: number | null = null) => {
    setElegida(paradaId)
    setHoja(h)
  }
  const cerrar = () => {
    setHoja(null)
    setElegida(null)
  }

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-fondo text-texto">
      {/* Cabecera */}
      <header className="z-10 border-b border-borde bg-superficie px-4 pt-[max(0.6rem,env(safe-area-inset-top))] pb-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl text-white" style={{ background: j.color }}>
            <Truck className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate font-display text-lg leading-tight font-bold">{j.vehiculo.nombre}</div>
            <div className="truncate text-sm text-suave">
              {j.vehiculo.patente ?? ''}
              {j.vehiculo.patente && j.transportista ? ' · ' : ''}
              {j.transportista ?? ''}
            </div>
          </div>
          <ChipEnvio c={c} token={sesion.token} jornadaId={sesion.jornadaId} alTocar={() => setHoja('pendientes')} />
          <button onClick={() => setHoja('menu')} className="flex size-12 items-center justify-center rounded-full bg-superficie-2 active:scale-95" aria-label="Menú">
            <Menu className="size-6" />
          </button>
        </div>
        {/* Una jornada del modo demo (su token lo dice: relojDemo.ts). */}
        {esTokenDemo(sesion.token) && (
          <div className="mt-2 flex items-center gap-2 rounded-lg bg-magenta/10 px-2.5 py-1 text-xs font-semibold text-magenta">
            <span className="confeti h-1 w-6 shrink-0 rounded-full" />
            MODO DEMO · nada de esto es real
          </div>
        )}
        <div className="mt-2.5 flex items-center gap-3">
          <div className="h-3 flex-1 overflow-hidden rounded-full bg-superficie-2" role="progressbar" aria-valuemin={0} aria-valuemax={pr.total} aria-valuenow={pr.cerradas}>
            <div className="flex h-full">
              <div className="h-full bg-verde transition-all duration-500" style={{ width: `${(pr.entregadas / Math.max(1, pr.total)) * 100}%` }} />
              <div className="h-full bg-rojo transition-all duration-500" style={{ width: `${(pr.noEntregadas / Math.max(1, pr.total)) * 100}%` }} />
            </div>
          </div>
          <div className="numeros shrink-0 text-base font-bold">
            {pr.cerradas}/{pr.total}
          </div>
        </div>
        <IndicadorFotos c={c} jornadaId={sesion.jornadaId} alTocar={() => setHoja('pendientes')} />
        {noGuardadas > 0 && (
          <button onClick={() => setHoja('pendientes')} className="mt-2 flex w-full items-center gap-2 rounded-lg bg-rojo/15 px-3 py-1.5 text-left text-sm font-semibold text-rojo active:scale-[0.99]">
            <TriangleAlert className="size-4 shrink-0" />
            Logística no recibió {noGuardadas === 1 ? '1 cosa que marcaste' : `${noGuardadas} cosas que marcaste`}. Tocá para ver qué pasó.
          </button>
        )}
        {/* Cerró el día sin el Terminé: el GPS ya no mide (ni el de la web ni el de la app). */}
        {j.estado === 'en_curso' && ahora >= hastaDeJornada(j.fecha) ? (
          <div className="mt-2 rounded-lg bg-naranja/15 px-3 py-1.5 text-sm font-semibold text-naranja">{avisoDelRastreo({ permiso: 'concedido', fin: 'fin_del_dia' })?.texto}</div>
        ) : gps.error && j.estado === 'en_curso' && (gps.arreglar ? (
          <button type="button" onClick={gps.arreglar.hacer} className="mt-2 block w-full rounded-lg bg-naranja/15 px-3 py-1.5 text-left text-sm font-semibold text-naranja">
            {gps.error} <span className="underline">{gps.arreglar.boton}</span>
          </button>
        ) : <div className="mt-2 rounded-lg bg-naranja/15 px-3 py-1.5 text-sm font-semibold text-naranja">{gps.error}</div>)}
      </header>

      {/* Mapa */}
      <div className="relative min-h-[20dvh] flex-1">
        <MapaRuta j={j} actualId={actual?.id ?? null} yo={gps.posicion} oscuro={oscuro} />
        <AnimatePresence>
          {aviso && (
            <motion.div
              key={aviso.n}
              role="status"
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              className="invertido pointer-events-none absolute top-3 right-[4.5rem] left-3 z-20 flex items-start gap-2.5 rounded-2xl bg-texto px-4 py-3 text-fondo shadow-flota"
            >
              <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-verde" />
              <div>
                <div className="text-lg leading-tight font-bold">{aviso.texto}</div>
                {aviso.detalle && <div className="mt-0.5 text-sm opacity-80">{aviso.detalle}</div>}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* La tarjeta de lo que toca */}
      <section className="relative z-10 -mt-5 max-h-[66dvh] overflow-y-auto overscroll-contain rounded-t-[1.75rem] border-t border-borde bg-fondo px-5 pt-5 pb-[max(1.1rem,env(safe-area-inset-bottom))] shadow-[0_-18px_40px_-20px_rgb(0_0_0/0.35)]">
        {espera ? (
          <TarjetaEspera j={j} alVerRuta={() => setHoja('paradas')} />
        ) : j.estado === 'confirmada' && !pendientes.some((o) => o.tipo === 'iniciar') ? (
          <TarjetaInicio j={j} alIniciar={() => void hacer({ tipo: 'iniciar', id: nuevoId(), ts: ahoraMs(), lat: gps.posicion?.lat, lng: gps.posicion?.lng })} alVerRuta={() => setHoja('paradas')} />
        ) : todoCerrado ? (
          <TarjetaFinal j={j} alTerminar={() => setHoja('terminar')} />
        ) : actual ? (
          <>
            {vuelveACargar(j, actual) && <TarjetaDeposito j={j} vuelta={actual.vuelta} />}
            <TarjetaParada
              key={actual.id}
              j={j}
              p={actual}
              numero={numeroDe(j, actual.id)}
              total={pr.total}
              ahora={ahora}
              alLlegar={() => void hacer({ tipo: 'llegue', id: nuevoId(), ts: ahoraMs(), paradaId: actual.id, lat: gps.posicion?.lat, lng: gps.posicion?.lng, precision: gps.posicion?.precision })}
              alEntregar={() => abrir('entrega')}
              alNoPude={() => abrir('nopude')}
              cerca={!!gps.posicion && actual.destino.lat != null && actual.destino.lng != null && metrosEntre(gps.posicion, { lat: actual.destino.lat, lng: actual.destino.lng }) < 120}
            />
            <button onClick={() => setHoja('paradas')} className="mt-2 flex min-h-12 w-full items-center justify-center gap-2 text-base font-semibold text-suave">
              <Route className="size-5" /> Ver toda la ruta ({pr.total - pr.cerradas} por hacer)
            </button>
          </>
        ) : null}
      </section>

      <HojaEntrega p={objetivo} abierta={hoja === 'entrega'} alCerrar={cerrar} hacer={hacer} />
      <HojaNoPude p={objetivo} abierta={hoja === 'nopude'} alCerrar={cerrar} hacer={hacer} />
      <HojaGastos gastos={j.gastos} abierta={hoja === 'gastos'} alCerrar={cerrar} hacer={hacer} />
      {/* Con la jornada en borrador se ve la ruta, pero no se marca nada hasta que logística la confirme. */}
      <HojaParadas j={j} abierta={hoja === 'paradas'} alCerrar={cerrar} alElegir={(p) => !espera && abrir('parada', p.id)} />
      <HojaPendientes c={c} j={j} abierta={hoja === 'pendientes'} alCerrar={cerrar} />
      <HojaMenu
        abierta={hoja === 'menu'}
        alCerrar={cerrar}
        oscuro={oscuro}
        alTema={alternarTema}
        alParadas={() => setHoja('paradas')}
        alGastos={() => setHoja('gastos')}
        alTerminar={() => setHoja('terminar')}
        alSalir={() => {
          if (c.items.length && !window.confirm(confirmarSalida(cosas(c.items.length), !!pausaDe(c, sesion.jornadaId)))) return
          alSalir()
        }}
        puedeTerminar={j.estado === 'en_curso' && !todoCerrado && !espera}
      />
      <HojaDetalleParada j={j} p={elegidaP} c={c} token={sesion.token} abierta={hoja === 'parada'} alCerrar={cerrar} hacer={hacer} alEntregar={() => abrir('entrega', elegidaP?.id ?? null)} alNoPude={() => abrir('nopude', elegidaP?.id ?? null)} ahora={ahora} />
      <HojaTerminar j={j} abierta={hoja === 'terminar'} alCerrar={cerrar} alConfirmar={() => void hacer({ tipo: 'terminar', id: nuevoId(), ts: ahoraMs(), lat: gps.posicion?.lat, lng: gps.posicion?.lng }).then(cerrar)} />
    </div>
  )
}

// ───────────────────────────── Tarjetas y hojas de la jornada ─────────────────────────────

/** Al salir con cosas sin mandar: no se pierden (salen solas), pero que lo sepa. */
const cosas = (n: number) => (n === 1 ? '1 cosa' : `${n} cosas`)
const confirmarSalida = (falta: string, esperaLogistica = false) =>
  `Falta enviar ${falta}. Queda guardado en el teléfono y se manda solo ${esperaLogistica ? 'cuando logística confirme la jornada' : 'cuando haya señal'} (dejá la app abierta un rato). ¿Salir de la jornada?`

/** Logística volvió la jornada a borrador (la está cambiando) o sacó el camión del plan: se espera, sin marcar nada. */
function TarjetaEspera({ j, alVerRuta }: { j: MiJornada; alVerRuta: () => void }) {
  const cancelada = j.estado === 'cancelada'
  return (
    <div className="space-y-4 text-center">
      <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-naranja/15">
        {cancelada ? <TriangleAlert className="size-9 text-naranja" /> : <Loader2 className="size-9 animate-spin text-naranja" />}
      </div>
      <div>
        <h2 className="font-display text-[1.6rem] leading-tight font-bold">{cancelada ? 'Logística sacó este camión del plan' : 'Logística está cambiando tu ruta'}</h2>
        <p className="mt-1.5 text-lg text-suave">
          {cancelada ? 'Hablá con logística antes de seguir.' : 'Esperá un momento: apenas la confirmen vas a ver los cambios acá.'} Lo que ya marcaste queda guardado en el teléfono y se manda solo.
        </p>
      </div>
      <BotonGrande chico variante="secundario" icono={<Route className="size-5" />} onClick={alVerRuta}>
        Ver las paradas
      </BotonGrande>
    </div>
  )
}

function TarjetaInicio({ j, alIniciar, alVerRuta }: { j: MiJornada; alIniciar: () => void; alVerRuta: () => void }) {
  const pr = progreso(j)
  const fecha = new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(j.fecha + 'T12:00:00Z'))
  return (
    <div className="space-y-4">
      <div>
        <div className="text-base font-semibold text-suave first-letter:uppercase">{fecha}</div>
        <h2 className="font-display text-[1.75rem] leading-tight font-bold">Tu ruta de hoy</h2>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Cifra icono={<Flag className="size-5" />} valor={String(pr.total)} texto="paradas" />
        <Cifra icono={<Package className="size-5" />} valor={entero(pr.bultos)} texto="bultos" />
        <Cifra icono={<Clock className="size-5" />} valor={hhmm(j.inicioMin)} texto="citación" />
      </div>
      {j.vueltas.length > 1 && <div className="rounded-xl bg-celeste/10 px-3 py-2 text-base font-semibold">Son {j.vueltas.length} vueltas: entre una y otra volvés al depósito a cargar.</div>}
      {j.finModo === 'ultima_entrega' && (
        <div className="rounded-xl bg-verde/12 px-3 py-2 text-base font-semibold text-texto">
          Tu jornada termina en la <b>última entrega</b>{j.planFin != null ? ` (cerca de las ${hhmm(j.planFin)})` : ''}: no hace falta volver al depósito.
        </div>
      )}
      <BotonGrande icono={<Play className="size-7 fill-current" />} onClick={alIniciar}>
        Iniciar jornada
      </BotonGrande>
      <button onClick={alVerRuta} className="flex min-h-12 w-full items-center justify-center gap-2 text-base font-semibold text-suave">
        <Route className="size-5" /> Ver las paradas
      </button>
    </div>
  )
}

function Cifra({ icono, valor, texto }: { icono: React.ReactNode; valor: string; texto: string }) {
  return (
    <div className="rounded-2xl border-2 border-borde bg-superficie px-3 py-2.5">
      <div className="text-suave">{icono}</div>
      <div className="numeros mt-1 font-display text-2xl leading-none font-bold">{valor}</div>
      <div className="text-sm text-suave">{texto}</div>
    </div>
  )
}

function TarjetaFinal({ j, alTerminar }: { j: MiJornada; alTerminar: () => void }) {
  const pr = progreso(j)
  return (
    <div className="space-y-4 text-center">
      <CheckCircle2 className="mx-auto size-14 text-verde" />
      <div>
        <h2 className="font-display text-[1.75rem] leading-tight font-bold">¡Terminaste el reparto!</h2>
        <p className="mt-1 text-lg text-suave">
          {pr.entregadas} entregadas{pr.noEntregadas ? ` · ${pr.noEntregadas} sin entregar` : ''}. Tocá <b>Terminé</b> para cerrar la jornada.
        </p>
      </div>
      <BotonGrande variante="exito" icono={<Flag className="size-7" />} onClick={alTerminar}>
        Terminé
      </BotonGrande>
    </div>
  )
}

function HojaTerminar({ j, abierta, alCerrar, alConfirmar }: { j: MiJornada; abierta: boolean; alCerrar: () => void; alConfirmar: () => void }) {
  const faltan = todasLasParadas(j).filter((p) => !estaCerrada(p.estado))
  return (
    <Hoja
      abierta={abierta}
      alCerrar={alCerrar}
      titulo={faltan.length ? '¿Terminar la jornada?' : '¿Cerramos la jornada?'}
      pie={
        <div className="grid gap-2">
          <BotonGrande variante={faltan.length ? 'peligro' : 'exito'} icono={<Flag className="size-6" />} onClick={alConfirmar}>
            {faltan.length ? 'Terminar igual' : 'Sí, terminé'}
          </BotonGrande>
          <BotonGrande chico variante="secundario" onClick={alCerrar}>
            Volver
          </BotonGrande>
        </div>
      }
    >
      {faltan.length ? (
        <div className="space-y-3 text-lg">
          <p>
            Te {faltan.length === 1 ? 'queda 1 parada' : `quedan ${faltan.length} paradas`} sin visitar. Van a quedar como <b>no entregadas</b> y logística las vuelve a programar.
          </p>
          <ul className="list-disc pl-6 text-base text-suave">
            {faltan.map((p) => (
              <li key={p.id}>{nombreLegible(p.destino.nombre, p.destino.direccion)}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-lg">Se cierra tu jornada con la hora de ahora. Después de esto no hace falta tocar nada más.</p>
      )}
    </Hoja>
  )
}

function HojaDetalleParada({
  j,
  p,
  c,
  token,
  abierta,
  alCerrar,
  hacer,
  alEntregar,
  alNoPude,
  ahora,
}: {
  j: MiJornada
  p: ParadaChofer | null
  c: EstadoCola
  token: string
  abierta: boolean
  alCerrar: () => void
  hacer: (op: OpChofer) => Promise<void>
  alEntregar: () => void
  alNoPude: () => void
  ahora: number
}) {
  if (!p) return null
  const cerrada = estaCerrada(p.estado)
  return (
    <Hoja abierta={abierta} alCerrar={alCerrar} titulo={`Parada ${numeroDe(j, p.id)}`} subtitulo={cerrada ? 'Ya está cerrada: podés corregirla si te equivocaste.' : undefined}>
      {cerrada ? (
        <div className="space-y-4">
          <div>
            <h3 className="font-display text-2xl font-bold">{nombreLegible(p.destino.nombre, p.destino.direccion)}</h3>
            <div className="text-lg text-suave">{direccionLegible(p.destino.direccion, p.destino.localidad)}</div>
          </div>
          <div className="rounded-2xl border-2 border-borde bg-superficie p-4 text-lg">
            {p.estado === 'no_entregada' ? 'No se entregó' : p.estado === 'parcial' ? 'Entrega parcial' : 'Entregada'}
            {p.salidaReal && ` a las ${horaDe(p.salidaReal)}`}
            {p.receptor && <div className="text-base text-suave">Recibió: {p.receptor}</div>}
            {p.bultosEntregados != null && p.estado !== 'no_entregada' && <div className="text-base text-suave">{fmtBultos(p.bultosEntregados)} de {fmtBultos(p.bultos)}</div>}
          </div>
          <FotosDeParada p={p} c={c} token={token} />
          <div className="grid grid-cols-2 gap-2">
            <BotonGrande chico variante="secundario" onClick={alEntregar}>
              Fue entregada
            </BotonGrande>
            <BotonGrande chico variante="secundario" onClick={alNoPude}>
              No se entregó
            </BotonGrande>
          </div>
        </div>
      ) : (
        <TarjetaParada
          j={j}
          p={p}
          numero={numeroDe(j, p.id)}
          total={todasLasParadas(j).length}
          ahora={ahora}
          alLlegar={() => void hacer({ tipo: 'llegue', id: nuevoId(), ts: ahoraMs(), paradaId: p.id }).then(alCerrar)}
          alEntregar={alEntregar}
          alNoPude={alNoPude}
        />
      )}
    </Hoja>
  )
}

// ───────────────────────────── Fin ─────────────────────────────

function PantallaFin({ j, c, alSalir, alVerPendientes, hoja }: { j: MiJornada; c: EstadoCola; alSalir: () => void; alVerPendientes: () => void; hoja: React.ReactNode }) {
  const pr = progreso(j)
  const gastos = j.gastos.reduce((s, g) => s + g.importe, 0)
  const fotos = c.items.filter((x) => x.op.tipo === 'foto').length
  const sinEnviar = c.items.length - fotos
  // Los puntos del recorrido que el GPS de la app todavía tiene en el teléfono (sin señal en la última entrega).
  const puntos = usePuntosSinMandar(true) ?? 0
  const noGuardadas = rechazadasDeVerdad(c).length
  const falta = [sinEnviar ? cosas(sinEnviar) : null, fotos ? (fotos === 1 ? '1 foto del remito' : `${fotos} fotos de remitos`) : null, puntos ? `${entero(puntos)} ${puntos === 1 ? 'punto' : 'puntos'} del recorrido` : null]
    .filter(Boolean)
    .join(', ')
    .replace(/, ([^,]*)$/, ' y $1')
  const ultimaEntrega = j.finModo === 'ultima_entrega'
  const pago = j.real?.pagoMin
  return (
    <div className="flex min-h-[100dvh] flex-col bg-fondo px-5 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] text-texto">
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <div className="flex size-24 items-center justify-center rounded-full bg-verde/15">
          <CheckCircle2 className="size-16 text-verde" />
        </div>
        <h1 className="mt-5 font-display text-[2rem] leading-tight font-bold">Listo, tu jornada termina acá.</h1>
        {ultimaEntrega ? (
          <p className="mt-2 text-xl font-semibold text-verde">No hace falta volver al depósito.</p>
        ) : (
          <p className="mt-2 text-xl text-suave">Jornada cerrada en el depósito. ¡Gracias!</p>
        )}
        <div className="mt-7 grid w-full max-w-sm grid-cols-2 gap-2 text-left">
          <Cifra icono={<CheckCircle2 className="size-5 text-verde" />} valor={String(pr.entregadas)} texto={`entregadas de ${pr.total}`} />
          <Cifra icono={<Package className="size-5" />} valor={entero(pr.bultosEntregados)} texto="bultos entregados" />
          <Cifra icono={<Clock className="size-5" />} valor={j.finReal ? horaDe(j.finReal) : '—'} texto={pago != null ? `fin · ${duracion(pago)} pagas` : 'hora de fin'} />
          <Cifra icono={<Flag className="size-5" />} valor={gastos ? pesosExactos(gastos) : '—'} texto="gastos" />
        </div>
        {pr.noEntregadas > 0 && <p className="mt-4 text-base text-suave">{pr.noEntregadas === 1 ? '1 parada quedó sin entregar: logística la vuelve a programar.' : `${pr.noEntregadas} paradas quedaron sin entregar: logística las vuelve a programar.`}</p>}
      </div>

      {noGuardadas > 0 && (
        <button onClick={alVerPendientes} className="mb-3 flex w-full items-center gap-2 rounded-2xl border-2 border-rojo/40 bg-rojo/10 p-4 text-left font-semibold text-rojo">
          <TriangleAlert className="size-6 shrink-0" />
          Logística no recibió {noGuardadas === 1 ? '1 cosa que marcaste' : `${noGuardadas} cosas que marcaste`}. Tocá para ver qué pasó y avisale a logística.
        </button>
      )}
      {falta ? (
        <button onClick={alVerPendientes} className={cn('mb-3 w-full rounded-2xl border-2 p-4 text-left', c.sinConexion ? 'border-naranja/50 bg-naranja/10' : 'border-celeste/40 bg-celeste/10')}>
          <div className="flex items-center gap-2 font-display text-lg font-bold">
            {c.sinConexion ? <CloudOff className="size-6 text-naranja" /> : <Loader2 className="size-6 animate-spin text-celeste" />}
            {c.sinConexion ? `Faltan enviar ${falta}` : `Enviando ${falta}…`}
          </div>
          <p className="mt-1 text-base text-suave">Queda guardado en el teléfono y se manda solo cuando haya señal, aunque salgas.</p>
        </button>
      ) : (
        <div className="mb-3 flex items-center justify-center gap-2 text-base font-semibold text-verde">
          <CheckCircle2 className="size-5" /> Todo enviado a logística
        </div>
      )}
      <BotonGrande
        chico
        variante="secundario"
        onClick={() => {
          if (falta && !window.confirm(confirmarSalida(falta))) return
          alSalir()
        }}
      >
        Salir
      </BotonGrande>
      {hoja}
    </div>
  )
}
