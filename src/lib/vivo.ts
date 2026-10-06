/**
 * Suscripción a /api/vivo (Server-Sent Events). Se reconecta sola.
 *   useVivo(['plan:2026-10-06', 'pedidos'], (e) => …)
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
    return conectarVivo(clave, { recibir: (e) => fn.current(e), conexion: (abierta) => conexion.current?.(abierta) })
  }, [clave])
}

/** La conexión en sí (sin React): abre el stream, lo reabre si se corta o se cuelga, y devuelve cómo cerrarlo. */
export function conectarVivo(clave: string, al: { recibir: (e: EventoVivo) => void; conexion?: (abierta: boolean) => void }): () => void {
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
