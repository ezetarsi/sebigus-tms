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
    let es: EventSource | null = null
    let reintento: ReturnType<typeof setTimeout> | null = null
    let cerrado = false
    let fallos = 0
    const abrir = () => {
      es = new EventSource(`/api/vivo?canales=${encodeURIComponent(clave)}`)
      es.addEventListener('hola', () => {
        fallos = 0
        conexion.current?.(true)
      })
      es.addEventListener('latido', () => conexion.current?.(true))
      es.addEventListener('evento', (m) => {
        conexion.current?.(true)
        try {
          fn.current(JSON.parse((m as MessageEvent).data))
        } catch {
          /* evento mal formado */
        }
      })
      es.onerror = () => {
        conexion.current?.(false)
        es?.close()
        if (cerrado) return
        // ¿Sigue la sesión? Si no, el 401 avisa y esta pantalla se desmonta (cleanup de abajo).
        void api('/api/auth/yo').catch(() => {})
        reintento = setTimeout(abrir, esperaReintento(fallos++))
      }
    }
    abrir()
    return () => {
      cerrado = true
      if (reintento) clearTimeout(reintento)
      es?.close()
    }
  }, [clave])
}
