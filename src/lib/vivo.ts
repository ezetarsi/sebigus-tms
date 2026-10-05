/**
 * Suscripción a /api/vivo (Server-Sent Events). Se reconecta sola.
 *   useVivo(['plan:2026-10-06', 'pedidos'], (e) => …)
 */
import { useEffect, useRef } from 'react'

export type EventoVivo = { canal: string; tipo: string; datos: unknown; origen?: string }

/** Identificador de esta pestaña: el servidor lo pone como `origen` para no rebotarnos lo propio. */
export const ID_PESTANA = Math.random().toString(36).slice(2, 10)

export function useVivo(canales: string[], alRecibir: (e: EventoVivo) => void): void {
  const fn = useRef(alRecibir)
  fn.current = alRecibir
  const clave = canales.join(',')
  useEffect(() => {
    if (!clave) return
    let es: EventSource | null = null
    let reintento: ReturnType<typeof setTimeout> | null = null
    let cerrado = false
    const abrir = () => {
      es = new EventSource(`/api/vivo?canales=${encodeURIComponent(clave)}`)
      es.addEventListener('evento', (m) => {
        try {
          fn.current(JSON.parse((m as MessageEvent).data))
        } catch {
          /* evento mal formado */
        }
      })
      es.onerror = () => {
        es?.close()
        if (!cerrado) reintento = setTimeout(abrir, 3000)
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
