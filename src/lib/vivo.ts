/**
 * Suscripción a /api/vivo (Server-Sent Events). Se reconecta sola.
 *   useVivo(['plan:2026-10-06', 'pedidos'], (e) => …)
 *
 * UNA sola conexión por pestaña: cada pantalla (y cada pieza, como la capa de la zona) pide sus
 * canales y esta central junta todos en un solo EventSource (cuenta cuántos piden cada canal) y le
 * reparte a cada uno lo de sus canales. Si cambia el conjunto (se entra a otra pantalla), abre la
 * conexión nueva y recién cierra la vieja cuando la nueva saluda: no se pierde nada en el cambio (lo
 * que llega repetido por las dos en ese ratito se reparte una sola vez). Si la nueva tarda en saludar
 * (con HTTP/1.1 puede estar esperando justo la conexión que ocupa la vieja), la vieja se cierra igual
 * a los PLAZO_TRASPASO_MS.
 *
 * Por qué: con HTTP/1.1 el navegador abre a lo sumo 6 conexiones por servidor, compartidas por todas
 * las pestañas. Con un stream por pieza, Planificar + Destinos + En vivo ya las agotaban y lo demás
 * quedaba en "Cargando…" para siempre. Además, al salir de la página (pagehide, también cuando queda
 * guardada en el bfcache del navegador para "Atrás") la conexión se cierra, y se vuelve a abrir si la
 * página vuelve (pageshow). En el servidor nginx va con HTTP/2 (infra/nginx/tms.conf), que no tiene
 * ese tope.
 *
 * Si se corta, antes de reconectar se fija si la sesión sigue (EventSource no dice por qué falló):
 * si se cerró, la API avisa (lib/api → tms:sin-sesion) y se vuelve a la pantalla de ingreso, en
 * vez de reintentar para siempre. Los reintentos se espacian (3 s, 6 s, 12 s… hasta 1 min).
 */
import { useEffect, useRef } from 'react'
import { api } from './api'

export type EventoVivo = { canal: string; tipo: string; datos: unknown; origen?: string }

/** Identificador de esta pestaña: el servidor lo pone como `origen` para no rebotarnos lo propio. */
export const ID_PESTANA = Math.random().toString(36).slice(2, 10)

/** Cuánto esperar antes del reintento número `n` (0, 1, 2…). */
export function esperaReintento(n: number): number {
  return Math.min(60_000, 3_000 * 2 ** Math.max(0, n))
}

/** El servidor manda un latido cada 25 s: si en 60 s no llegó nada, la conexión quedó colgada (sin avisar) y se reabre. */
export const CONEXION_COLGADA_MS = 60_000

/** El servidor atiende hasta 10 canales por conexión (server/rutas/vivo.ts). */
export const MAX_CANALES = 10

type AlVivo = { recibir: (e: EventoVivo) => void; conexion?: (abierta: boolean) => void }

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

/** La conexión en sí (sin React): abre el stream, lo reabre si se corta o se cuelga, y devuelve cómo cerrarlo. */
export function conectarVivo(clave: string, al: AlVivo): () => void {
  let es: EventSource | null = null
  let reintento: ReturnType<typeof setTimeout> | null = null
  let cerrado = false
  let fallos = 0
  let ultimaSenal = Date.now()
  const vida = () => {
    ultimaSenal = Date.now()
    al.conexion?.(true)
  }
  const abrir = () => {
    reintento = null
    ultimaSenal = Date.now()
    es = new EventSource(`/api/vivo?canales=${encodeURIComponent(clave)}`)
    es.addEventListener('hola', () => {
      fallos = 0
      vida()
    })
    es.addEventListener('latido', vida)
    es.addEventListener('evento', (m) => {
      vida()
      try {
        al.recibir(JSON.parse((m as MessageEvent).data))
      } catch {
        /* evento mal formado */
      }
    })
    es.onerror = () => {
      al.conexion?.(false)
      es?.close()
      if (cerrado) return
      // ¿Sigue la sesión? Si no, el 401 avisa y esta pantalla se desmonta (cleanup de abajo).
      void api('/api/auth/yo').catch(() => {})
      reintento = setTimeout(abrir, esperaReintento(fallos++))
    }
  }
  abrir()
  // Un corte que no llega como error (un proxy que deja la conexión abierta, la red que se cae a medias): se reabre.
  const vigia = setInterval(() => {
    if (cerrado || reintento || Date.now() - ultimaSenal < CONEXION_COLGADA_MS) return
    al.conexion?.(false)
    es?.close()
    abrir()
  }, 10_000)
  return () => {
    cerrado = true
    clearInterval(vigia)
    if (reintento) clearTimeout(reintento)
    es?.close()
  }
}

// ── La central: una conexión por pestaña ─────────────────────────────────────────────────────────

/** Cuánto se espera para juntar los cambios de suscripciones (al cambiar de pantalla se van unas piezas y vienen otras). */
export const DEMORA_JUNTAR_MS = 40
/** Después de cambiar de conexión, durante cuánto se descarta lo que llega repetido por la vieja y la nueva. */
export const VENTANA_REPETIDOS_MS = 3_000
/** Cuánto se espera a que la conexión nueva salude antes de cerrar la vieja de todos modos. */
export const PLAZO_TRASPASO_MS = 1_500

type Fuente = { id: number; clave: string; cerrar: () => void; saludo: boolean; abierta: boolean }
type Suscriptor = { canales: ReadonlySet<string>; al: AlVivo }

export type CentralVivo = {
  /** Se suscribe a esos canales; devuelve cómo desuscribirse. */
  suscribir: (canales: string[], al: AlVivo) => () => void
  /** Cierra la conexión (la página se va o queda guardada en el bfcache). */
  pausar: () => void
  /** La vuelve a abrir (la página volvió). */
  reanudar: () => void
  /** Para los tests y para mirar desde la consola: los canales de la conexión abierta y cuántas hay. */
  estado: () => { clave: string | null; conexiones: number; pausada: boolean }
}

export function crearCentralVivo({ conectar = conectarVivo, demoraMs = DEMORA_JUNTAR_MS } = {}): CentralVivo {
  const suscriptores = new Set<Suscriptor>()
  const cuenta = new Map<string, number>()
  let actual: Fuente | null = null
  /** La conexión anterior, mientras la nueva todavía no saludó. */
  let saliente: Fuente | null = null
  let pausada = false
  let programada: ReturnType<typeof setTimeout> | null = null
  let plazoTraspaso: ReturnType<typeof setTimeout> | null = null
  let ids = 0
  /** Lo que llegó durante un cambio de conexión, para no repartirlo dos veces. */
  let repetidos: { vistos: Map<string, number>; hasta: number } | null = null

  const avisar = (abierta: boolean) => {
    for (const s of [...suscriptores]) s.al.conexion?.(abierta)
  }

  const repartir = (f: Fuente, e: EventoVivo) => {
    if (repetidos) {
      if (!saliente && Date.now() > repetidos.hasta) repetidos = null
      else {
        const k = JSON.stringify(e)
        const de = repetidos.vistos.get(k)
        if (de != null && de !== f.id) {
          repetidos.vistos.delete(k)
          return
        }
        repetidos.vistos.set(k, f.id)
      }
    }
    for (const s of [...suscriptores]) if (s.canales.has(e.canal) && suscriptores.has(s)) s.al.recibir(e)
  }

  const cerrarSaliente = () => {
    if (plazoTraspaso) clearTimeout(plazoTraspaso)
    plazoTraspaso = null
    if (!saliente) return
    saliente.cerrar()
    saliente = null
    if (repetidos) repetidos.hasta = Date.now() + VENTANA_REPETIDOS_MS
  }

  const abrir = (clave: string): Fuente => {
    const f: Fuente = { id: ++ids, clave, cerrar: () => {}, saludo: false, abierta: false }
    f.cerrar = conectar(clave, {
      recibir: (e) => repartir(f, e),
      conexion: (abierta) => {
        f.abierta = abierta
        if (f === actual) {
          if (abierta && !f.saludo) {
            f.saludo = true
            cerrarSaliente()
          }
          // Si la nueva todavía no anda pero la vieja sí, no se avisa que se cortó.
          if (abierta || !saliente?.abierta) avisar(abierta)
        } else if (f === saliente) {
          if (abierta) avisar(true)
          else cerrarSaliente()
        }
      },
    })
    return f
  }

  const cerrarTodo = () => {
    const habia = !!(actual?.abierta || saliente?.abierta)
    actual?.cerrar()
    actual = null
    cerrarSaliente()
    repetidos = null
    if (habia) avisar(false)
  }

  const revisar = () => {
    programada = null
    const canales = [...cuenta.keys()].sort()
    const clave = canales.join(',')
    if (pausada || !clave) return cerrarTodo()
    if (actual?.clave === clave) return
    if (canales.length > MAX_CANALES) console.warn(`En vivo: ${canales.length} canales en una conexión; el servidor atiende ${MAX_CANALES}.`)
    // La que andaba queda hasta que la nueva salude; una que nunca llegó a andar se cierra ya.
    if (actual?.saludo) {
      cerrarSaliente()
      saliente = actual
      repetidos = { vistos: new Map(), hasta: Infinity }
      plazoTraspaso = setTimeout(cerrarSaliente, PLAZO_TRASPASO_MS)
    } else actual?.cerrar()
    actual = abrir(clave)
  }

  const programar = () => {
    if (programada) return
    programada = setTimeout(revisar, demoraMs)
  }

  return {
    suscribir(canales, al) {
      const s: Suscriptor = { canales: new Set(canales.filter(Boolean)), al }
      suscriptores.add(s)
      let cambia = false
      for (const c of s.canales) {
        const n = cuenta.get(c) ?? 0
        cuenta.set(c, n + 1)
        if (!n) cambia = true
      }
      if (cambia) programar()
      // La conexión ya está andando con estos canales: está en directo desde ya.
      else if (actual?.abierta && !pausada) al.conexion?.(true)
      return () => {
        if (!suscriptores.delete(s)) return
        for (const c of s.canales) {
          const n = (cuenta.get(c) ?? 1) - 1
          if (n > 0) cuenta.set(c, n)
          else {
            cuenta.delete(c)
            programar()
          }
        }
      }
    },
    pausar() {
      pausada = true
      if (programada) clearTimeout(programada)
      programada = null
      cerrarTodo()
    },
    reanudar() {
      if (!pausada) return
      pausada = false
      revisar()
    },
    estado: () => ({ clave: actual?.clave ?? null, conexiones: (actual ? 1 : 0) + (saliente ? 1 : 0), pausada }),
  }
}

let central: CentralVivo | null = null

/** La central de esta pestaña (se crea con la primera suscripción y escucha pagehide/pageshow). */
export function centralVivo(): CentralVivo {
  if (central) return central
  const c = (central = crearCentralVivo())
  if (typeof window !== 'undefined') {
    // pagehide: se va de la página, o queda en el bfcache (Atrás/Adelante) con sus conexiones: se cierran.
    window.addEventListener('pagehide', () => c.pausar())
    window.addEventListener('pageshow', () => c.reanudar())
    // Chrome congela las pestañas de fondo (ahorro de energía): congelada no recibe nada, mejor cerrarla.
    document.addEventListener('freeze', () => c.pausar())
    document.addEventListener('resume', () => c.reanudar())
  }
  return c
}

/** Sin React: suscribe esta pieza a esos canales en la conexión única de la pestaña. */
export function suscribirVivo(canales: string[], al: AlVivo): () => void {
  return centralVivo().suscribir(canales, al)
}
