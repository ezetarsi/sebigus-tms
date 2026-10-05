/**
 * El GPS mientras la jornada está en curso.
 *  - App Android: el servicio nativo (Rastreo) graba y manda solo, aun con la pantalla apagada; la
 *    web sólo escucha las posiciones para dibujar "estoy acá".
 *  - Navegador: watchPosition mientras la pantalla está prendida; los puntos van a la cola.
 */
import { useEffect, useRef, useState } from 'react'
import type { PosicionChofer } from '@shared/chofer'
import { metrosEntre } from '@shared/chofer'
import { cola } from './cola'
import { baseApi } from './conexion'
import { esNativo, Rastreo } from './nativo'

export type EstadoGps = { posicion: PosicionChofer | null; error: string | null; nativo: boolean }

/** Cada cuánto se guarda un punto: 10 s o 40 m, lo que pase primero. */
const MIN_MS = 10_000
const MIN_M = 40
/** Cada cuánto se pasan los puntos juntados a la cola. */
const LOTE_MS = 30_000

export function useGps(activo: boolean, sesion: { token: string; jornadaId: number } | null): EstadoGps {
  const [estado, setEstado] = useState<EstadoGps>({ posicion: null, error: null, nativo: esNativo() })
  const buffer = useRef<PosicionChofer[]>([])
  const ultimo = useRef<PosicionChofer | null>(null)
  const token = sesion?.token ?? null
  const jornadaId = sesion?.jornadaId ?? null

  // ── App Android: el servicio nativo
  useEffect(() => {
    if (!esNativo() || !token || jornadaId == null) return
    let quitar: (() => void) | null = null
    let vivo = true
    void (async () => {
      try {
        if (activo) {
          const permiso = await Rastreo.pedirPermisos()
          if (permiso.ubicacion !== 'concedido') setEstado((e) => ({ ...e, error: 'Activá la ubicación de la app (permitir "siempre" o "mientras se usa").' }))
          const est = await Rastreo.iniciar({ api: baseApi(), token, jornadaId, intervaloSeg: 15 })
          if (est.ultimaPosicion && vivo) setEstado((e) => ({ ...e, posicion: est.ultimaPosicion }))
          const h = await Rastreo.addListener('posicion', (p) => vivo && setEstado((e) => ({ ...e, posicion: p, error: null })))
          quitar = () => void h.remove()
        } else {
          await Rastreo.detener()
        }
      } catch (err) {
        if (vivo) setEstado((e) => ({ ...e, error: `GPS: ${(err as Error).message}` }))
      }
    })()
    return () => {
      vivo = false
      quitar?.()
    }
  }, [activo, token, jornadaId])

  // ── Navegador: watchPosition
  useEffect(() => {
    if (esNativo() || !activo || !('geolocation' in navigator)) return
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const p: PosicionChofer = {
          ts: pos.timestamp || Date.now(),
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          precision: Math.round(pos.coords.accuracy),
          velocidad: pos.coords.speed,
          rumbo: pos.coords.heading,
        }
        setEstado((e) => ({ ...e, posicion: p, error: null }))
        const u = ultimo.current
        if (!u || p.ts - u.ts >= MIN_MS || metrosEntre(u, p) >= MIN_M) {
          ultimo.current = p
          buffer.current.push(p)
        }
      },
      (err) => setEstado((e) => ({ ...e, error: err.code === err.PERMISSION_DENIED ? 'Activá la ubicación para que logística vea por dónde vas.' : 'Buscando señal de GPS…' })),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    )
    const vaciar = () => {
      const ps = buffer.current.splice(0)
      if (ps.length) void cola.agregarPosiciones(ps)
    }
    const t = setInterval(vaciar, LOTE_MS)
    return () => {
      navigator.geolocation.clearWatch(id)
      clearInterval(t)
      vaciar()
    }
  }, [activo])

  // ── Pantalla prendida mientras maneja (si el navegador lo permite): el GPS de la web sólo anda así.
  useEffect(() => {
    if (esNativo() || !activo || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    const pedir = () => {
      if (document.visibilityState === 'visible') void navigator.wakeLock.request('screen').then((l) => (lock = l)).catch(() => {})
    }
    pedir()
    document.addEventListener('visibilitychange', pedir)
    return () => {
      document.removeEventListener('visibilitychange', pedir)
      void lock?.release().catch(() => {})
    }
  }, [activo])

  return estado
}
