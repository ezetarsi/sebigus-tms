/**
 * Suscripción a /api/vivo (Server-Sent Events). Se reconecta sola.
 *   useVivo(['plan:2026-10-06', 'pedidos'], (e) => …)
 *
 * UNA sola conexión: cada pantalla (y cada pieza, como la capa de la zona) pide sus canales; la pestaña
 * los junta (cuenta cuántos piden cada canal) y se los pide al SharedWorker que comparten todas las
 * pestañas del TMS (src/lib/vivo.worker.ts), que abre UNA conexión para todo el navegador con lo que piden
 * entre todas y le reparte a cada una lo suyo. Si el navegador no tiene SharedWorker (la app de Android,
 * algún Safari viejo) o no arranca, la pestaña usa una central propia: una conexión por pestaña. El
 * detalle (cómo se juntan los canales y cómo se cambia de conexión sin perder nada) está en vivoNucleo.ts.
 *
 * Por qué: con HTTP/1.1 el navegador abre a lo sumo 6 conexiones por servidor, compartidas por todas las
 * pestañas. Con un stream por pieza, Planificar + Destinos + En vivo ya las agotaban y lo demás quedaba en
 * "Cargando…" para siempre. Además, al salir de la página (pagehide, también cuando queda guardada en el
 * bfcache del navegador para "Atrás") la pestaña suelta sus canales, y los vuelve a pedir si la página
 * vuelve (pageshow). En el servidor nginx va con HTTP/2 (infra/nginx/tms.conf), que no tiene ese tope.
 *
 * Si se corta, la pestaña se fija si la sesión sigue (EventSource no dice por qué falló): si se cerró,
 * la API avisa (lib/api → tms:sin-sesion) y se vuelve a la pantalla de ingreso, en vez de reintentar para
 * siempre.
 */
import { useEffect, useRef } from 'react'
import { api } from './api'
import {
  conectarVivo,
  crearCentralVivo,
  crearClienteVivo,
  crearConcentrador,
  ESPERA_WORKER_MS,
  LATIDO_PESTANA_MS,
  type AlVivo,
  type CentralVivo,
  type EventoVivo,
  type MensajeVivo,
  type PedidoVivo,
  type SaludoWorker,
  type TransporteVivo,
} from './vivoNucleo'

export {
  CONEXION_COLGADA_MS,
  conectarVivo,
  crearCentralVivo,
  crearClienteVivo,
  crearConcentrador,
  DEMORA_JUNTAR_MS,
  ESPERA_SIN_PEDIDOS_MS,
  esperaReintento,
  MAX_CANALES,
  PLAZO_TRASPASO_MS,
  VENTANA_REPETIDOS_MS,
  type CentralVivo,
  type EventoVivo,
} from './vivoNucleo'

/** Identificador de esta pestaña: el servidor lo pone como `origen` para no rebotarnos lo propio. */
export const ID_PESTANA = Math.random().toString(36).slice(2, 10)

/**
 * `alConexion` (opcional): true cada vez que el servidor da señales de vida (al conectar, con cada
 * evento y con el latido de cada 25 s); false cuando se corta. Para mostrar si de verdad está "en directo".
 */
export function useVivo(canales: string[], alRecibir: (e: EventoVivo) => void, alConexion?: (abierta: boolean) => void): void {
  const fn = useRef(alRecibir)
  fn.current = alRecibir
  const conexion = useRef(alConexion)
  conexion.current = alConexion
  const clave = canales.join(',')
  useEffect(() => {
    if (!clave) return
    return suscribirVivo(clave.split(','), { recibir: (e) => fn.current(e), conexion: (abierta) => conexion.current?.(abierta) })
  }, [clave])
}

// ── Los transportes: el SharedWorker de todas las pestañas, o una central propia ─────────────────

/** Una central en la misma pestaña (sin SharedWorker): una conexión para esta pestaña. */
export function transporteLocal(recibir: (m: MensajeVivo) => void, conectar = conectarVivo): TransporteVivo {
  const central = crearCentralVivo({ conectar })
  const puerto = crearConcentrador(central, { perdidaMs: Infinity })(recibir)
  return {
    pedir: (canales) => puerto.recibir({ t: 'canales', canales }),
    // Se cierra ya, sin esperar a juntar cambios: en el bfcache los relojes no corren.
    pausar: () => central.pausar(),
    reanudar: () => central.reanudar(),
  }
}

/**
 * El SharedWorker que comparten las pestañas. null si el navegador no lo tiene o no se pudo crear. Si después
 * no arranca (el script no carga), no saluda en ESPERA_WORKER_MS o saluda diciendo que no puede abrir la
 * conexión (sin EventSource en el worker, como Safari), llama a `alFallar` una vez y queda mudo.
 */
function transporteCompartido(recibir: (m: MensajeVivo) => void, alFallar: () => void): (TransporteVivo & { ultimo: () => string[] }) | null {
  if (typeof SharedWorker === 'undefined') return null
  let w: SharedWorker
  try {
    // Así, literal, para que Vite lo arme como worker (y en desarrollo lo sirva como módulo).
    w = new SharedWorker(new URL('./vivo.worker.ts', import.meta.url), { type: 'module', name: 'tms-vivo' })
  } catch {
    return null
  }
  let ultimo: string[] = []
  let pausado = false
  let saludo = false
  let fallo = false
  let latido: ReturnType<typeof setInterval> | null = null
  const mandar = (canales: string[]) => w.port.postMessage({ t: 'canales', canales } satisfies PedidoVivo)
  const latir = () => {
    if (latido) clearInterval(latido)
    latido = null
    // Cada tanto le repite lo que quiere: si la pestaña se pierde sin pasar por pagehide, el worker la suelta.
    if (ultimo.length && !pausado && !fallo) latido = setInterval(() => mandar(ultimo), LATIDO_PESTANA_MS)
  }
  const fallar = () => {
    if (fallo) return
    fallo = true
    clearTimeout(espera)
    if (latido) clearInterval(latido)
    latido = null
    // Si el worker arranca tarde, que no abra nada por esta pestaña.
    try {
      mandar([])
      w.port.close()
    } catch {
      /* ya estaba cerrado */
    }
    alFallar()
  }
  const espera = setTimeout(() => {
    if (!saludo) fallar()
  }, ESPERA_WORKER_MS)
  w.port.onmessage = (m: MessageEvent<MensajeVivo | SaludoWorker>) => {
    if (fallo) return
    if (m.data?.t === 'listo') {
      saludo = true
      clearTimeout(espera)
      if (!m.data.puede) fallar()
      return
    }
    recibir(m.data)
  }
  // El script del worker no cargó (o no se puede crear): esta pestaña sigue con una conexión propia.
  w.onerror = (e) => {
    e.preventDefault?.()
    fallar()
  }
  w.port.start()
  return {
    pedir(canales) {
      ultimo = canales
      if (fallo) return
      if (!pausado) mandar(canales)
      latir()
    },
    pausar() {
      pausado = true
      if (fallo) return
      mandar([])
      latir()
    },
    reanudar() {
      pausado = false
      if (fallo) return
      mandar(ultimo)
      latir()
    },
    ultimo: () => ultimo,
  }
}

/** SharedWorker si se puede; si no (o si falla al arrancar), la central en la pestaña. */
export function transporteNavegador(recibir: (m: MensajeVivo) => void): TransporteVivo {
  let pausado = false
  let actual: TransporteVivo
  const compartido = transporteCompartido(recibir, () => {
    if (!compartido || actual !== compartido) return
    console.warn('En vivo: no arrancó la conexión compartida entre pestañas; esta pestaña usa una propia.')
    const local = transporteLocal(recibir)
    const canales = compartido.ultimo()
    if (canales.length) local.pedir(canales)
    if (pausado) local.pausar()
    actual = local
  })
  actual = compartido ?? transporteLocal(recibir)
  return {
    pedir: (canales) => actual.pedir(canales),
    pausar: () => {
      pausado = true
      actual.pausar()
    },
    reanudar: () => {
      pausado = false
      actual.reanudar()
    },
  }
}

// ── La central de la pestaña ─────────────────────────────────────────────────────────────────────

/** Si se corta, una pregunta a /api/auth/yo (a lo sumo cada 5 s): si la sesión se cerró, el 401 lleva al ingreso. */
function revisarSesionCada(ms: number): () => void {
  let ultima = 0
  return () => {
    if (Date.now() - ultima < ms) return
    ultima = Date.now()
    void api('/api/auth/yo').catch(() => {})
  }
}

let central: CentralVivo | null = null

/** La central de esta pestaña (se crea con la primera suscripción y escucha pagehide/pageshow). */
export function centralVivo(): CentralVivo {
  if (central) return central
  const c = (central = crearClienteVivo(transporteNavegador, { alCortarse: revisarSesionCada(5_000) }))
  if (typeof window !== 'undefined') {
    // pagehide: se va de la página, o queda en el bfcache (Atrás/Adelante): se sueltan los canales ya.
    window.addEventListener('pagehide', () => c.pausar())
    window.addEventListener('pageshow', () => c.reanudar())
    // Chrome congela las pestañas de fondo (ahorro de energía): congelada no recibe nada, mejor soltarlos.
    document.addEventListener('freeze', () => c.pausar())
    document.addEventListener('resume', () => c.reanudar())
    // Para mirar desde la consola: __tmsVivo.estado()
    ;(window as unknown as { __tmsVivo?: CentralVivo }).__tmsVivo = c
  }
  return c
}

/** Sin React: suscribe esta pieza a esos canales en la conexión única. */
export function suscribirVivo(canales: string[], al: AlVivo): () => void {
  return centralVivo().suscribir(canales, al)
}
