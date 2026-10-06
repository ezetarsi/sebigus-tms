/**
 * El GPS mientras la jornada está en curso, en tiempo real.
 *  - App Android: el servicio nativo (Rastreo) toma un punto cada 3–5 s en movimiento (cada 30 s
 *    quieto), lo manda enseguida y late cada 60 s, aun con la pantalla apagada; la web sólo escucha
 *    las posiciones para dibujar "estoy acá".
 *  - Navegador: watchPosition mientras la pantalla está prendida. Cada punto se manda al toque
 *    (como mucho cada ~4 s, juntando lo que haya) directo a la API; si no hay señal va a la cola del
 *    teléfono y sale después. Más un latido cada 60 s (batería, red, GPS, pantalla).
 */
import { useEffect, useRef, useState } from 'react'
import type { PosicionChofer } from '@shared/chofer'
import { metrosEntre } from '@shared/chofer'
import { ahoraMs } from '@/lib/reloj'
import { cola } from './cola'
import { baseApi, pedir } from './conexion'
import { hastaDeJornada } from './estado'
import { esNativo, Rastreo, type EstadoRastreo } from './nativo'

export { hastaDeJornada, MARGEN_FIN_DEL_DIA_MIN } from './estado'

/**
 * `arreglar`: el cartel del error es un botón cuando el chofer lo arregla desde ahí: volver a pedir el
 * permiso (lo negó una vez) o abrir los ajustes de la app (bloqueado, o con la ubicación aproximada).
 */
export type EstadoGps = { posicion: PosicionChofer | null; error: string | null; nativo: boolean; arreglar: { boton: string; hacer: () => void } | null }

/** Cómo se arregla desde el cartel: 'pedir' vuelve a mostrar el diálogo de Android; 'ajustes' abre los de la app. */
export type ArregloGps = 'pedir' | 'ajustes'

/** En movimiento: un punto cada 4 s o cada 25 m. Quieto: cada 30 s. */
const MOVIMIENTO_MS = 4_000
const MOVIMIENTO_M = 25
const QUIETO_MS = 30_000
/** Envío: enseguida, pero no más de una vez cada 2 s; y un barrido cada 5 s por las dudas. */
const ENVIO_MIN_MS = 2_000
const ENVIO_CADA_MS = 5_000
const LATIDO_MS = 60_000

type Bateria = { level: number; charging: boolean }

/** Lo que hay que decirle al chofer según el estado del GPS nativo (null = nada) y cómo se arregla desde el cartel. */
export function avisoDelRastreo(est: Pick<EstadoRastreo, 'permiso' | 'fin'>): { texto: string; arreglo: ArregloGps | null } | null {
  if (est.fin === 'fin_del_dia') return { texto: 'Ya cerró el día de esta jornada y el GPS dejó de registrar. Si terminaste, tocá Terminé.', arreglo: null }
  if (est.fin === 'codigo_vencido') return { texto: 'Tu código venció: volvé a ingresarlo para que logística vea por dónde vas.', arreglo: null }
  switch (est.permiso) {
    case 'concedido':
      return null
    case 'aproximada':
      return { texto: 'Activá "Ubicación precisa" para la app: con la aproximada logística no ve por dónde vas.', arreglo: 'ajustes' }
    case 'denegado':
      return { texto: 'La ubicación de la app está bloqueada: permitila en los ajustes ("mientras se usa la app").', arreglo: 'ajustes' }
    default:
      // Lo negó una vez (o todavía no contestó): Android todavía muestra el diálogo, que tiene "Mientras se usa la app".
      return { texto: 'Logística no ve por dónde vas: la app no tiene permiso de ubicación.', arreglo: 'pedir' }
  }
}

/** Lo que dice el botón del cartel. */
export const BOTON_ARREGLO: Record<ArregloGps, string> = { pedir: 'Permitir ubicación', ajustes: 'Abrir ajustes' }

const abrirAjustes = () => void Rastreo.abrirAjustes().catch(() => {})

/** Los puntos del recorrido que el GPS de la app todavía tiene en el teléfono (null en el navegador). */
export function usePuntosSinMandar(mirar: boolean): number | null {
  const [n, setN] = useState<number | null>(null)
  useEffect(() => {
    if (!esNativo() || !mirar) return
    let vivo = true
    const leer = () => void Rastreo.estado().then((e) => vivo && setN(e.pendientes), () => {})
    leer()
    const t = setInterval(leer, 5_000)
    return () => {
      vivo = false
      clearInterval(t)
    }
  }, [mirar])
  return n
}

/**
 * `activo`: si la jornada tiene que estar midiendo (`estado.ts → rastreoActivo`). null = todavía no se
 * sabe (la ruta no cargó): no se toca el GPS nativo (al abrir la app no hay que apagarlo para prenderlo
 * un segundo después). `fecha`: la del plan, para el tope del día del servicio nativo.
 */
export function useGps(activo: boolean | null, sesion: { token: string; jornadaId: number } | null, fecha?: string | null): EstadoGps {
  const [estado, setEstado] = useState<EstadoGps>({ posicion: null, error: null, nativo: esNativo(), arreglar: null })
  const buffer = useRef<PosicionChofer[]>([])
  const ultimo = useRef<PosicionChofer | null>(null)
  const ultimoFix = useRef(0)
  const gpsOk = useRef<boolean | null>(null)
  const enviando = useRef(false)
  const ultimoEnvio = useRef(0)
  const token = sesion?.token ?? null
  /** Si el permiso estaba denegado, se vuelve a intentar cada tanto (el chofer puede prenderlo después). */
  const [intento, setIntento] = useState(0)
  const jornadaId = sesion?.jornadaId ?? null
  const hasta = fecha ? hastaDeJornada(fecha) : undefined

  // ── App Android: el servicio nativo
  useEffect(() => {
    if (!esNativo() || !token || jornadaId == null || activo == null) return
    const quitar: (() => void)[] = []
    let vivo = true
    const fallo = (err: unknown) => vivo && setEstado((e) => ({ ...e, error: `GPS: ${(err as Error).message}` }))
    /** Pide el permiso (el diálogo de Android) y prende el GPS: al entrar y desde el botón del cartel. */
    const pedirEIniciar = async () => {
      await Rastreo.pedirPermisos()
      const est = await Rastreo.iniciar({ api: baseApi(), token, jornadaId, intervaloSeg: 4, hasta })
      mostrar(est)
      return est
    }
    const arreglos: Record<ArregloGps, () => void> = { pedir: () => void pedirEIniciar().catch(fallo), ajustes: abrirAjustes }
    const mostrar = (est: EstadoRastreo) => {
      if (!vivo) return
      const aviso = avisoDelRastreo(est)
      const arreglo = aviso?.arreglo
      setEstado((e) => ({ ...e, error: aviso?.texto ?? null, arreglar: arreglo ? { boton: BOTON_ARREGLO[arreglo], hacer: arreglos[arreglo] } : null }))
    }
    void (async () => {
      try {
        if (activo) {
          // Primero se escucha: si iniciar() falla (Android no deja prender el servicio con la app atrás),
          // al volver a la app el plugin lo prende solo y avisa con 'estado', que saca el cartel; y los
          // puntos se ven en el mapa.
          const h = await Rastreo.addListener('posicion', (p) => vivo && setEstado((e) => ({ ...e, posicion: p, error: null, arreglar: null })))
          const h2 = await Rastreo.addListener('estado', mostrar)
          quitar.push(() => void h.remove(), () => void h2.remove())
          if (!vivo) return void quitar.splice(0).forEach((q) => q())
          const est = await pedirEIniciar()
          if (est.ultimaPosicion && vivo) setEstado((e) => ({ ...e, posicion: est.ultimaPosicion }))
        } else {
          // Deja de medir; lo que quedó en el teléfono se manda igual (ya, o cuando vuelva la señal).
          await Rastreo.detener()
        }
      } catch (err) {
        fallo(err)
      }
    })()
    return () => {
      vivo = false
      quitar.splice(0).forEach((q) => q())
    }
  }, [activo, token, jornadaId, hasta])

  // ── Navegador: watchPosition + envío directo
  useEffect(() => {
    if (esNativo() || !activo || !token || jornadaId == null || !('geolocation' in navigator)) return
    // Lo que no sale directo va a la cola con esta jornada y este token: los últimos puntos llegan al cerrar
    // la pantalla (al Salir la cola ya no tiene jornada) y se tienen que mandar igual.
    const de = { jornadaId, token }
    const enviar = async () => {
      if (enviando.current || !buffer.current.length) return
      if (Date.now() - ultimoEnvio.current < ENVIO_MIN_MS) return
      const lote = buffer.current.splice(0)
      if (!navigator.onLine) {
        void cola.agregarPosiciones(lote, de)
        return
      }
      enviando.current = true
      ultimoEnvio.current = Date.now()
      try {
        await pedir('/api/chofer/posiciones', { cuerpo: { posiciones: lote }, token, ms: 8_000 })
      } catch {
        // Sin señal o el servidor no respondió: a la cola del teléfono (se manda sola después).
        void cola.agregarPosiciones(lote, de)
      } finally {
        enviando.current = false
      }
    }
    let reintento: ReturnType<typeof setTimeout> | null = null
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const p: PosicionChofer = {
          // La hora del punto (con una jornada de la demo, en el reloj de la demo: relojDemo.ts).
          ts: ahoraMs(pos.timestamp || Date.now()),
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          precision: Math.round(pos.coords.accuracy),
          velocidad: pos.coords.speed,
          rumbo: pos.coords.heading,
        }
        gpsOk.current = true
        ultimoFix.current = Date.now()
        setEstado((e) => ({ ...e, posicion: p, error: null }))
        const u = ultimo.current
        const movido = u ? metrosEntre(u, p) : Infinity
        const quieto = (p.velocidad ?? 0) < 1 && movido < 15
        const espera = quieto ? QUIETO_MS : MOVIMIENTO_MS
        if (!u || p.ts - u.ts >= espera || (!quieto && movido >= MOVIMIENTO_M)) {
          ultimo.current = p
          buffer.current.push(p)
          void enviar()
        }
      },
      (err) => {
        gpsOk.current = false
        setEstado((e) => ({ ...e, error: err.code === err.PERMISSION_DENIED ? 'Activá la ubicación para que logística vea por dónde vas.' : 'Buscando señal de GPS…' }))
        if (err.code === err.PERMISSION_DENIED) reintento = setTimeout(() => setIntento((n) => n + 1), 10_000)
      },
      { enableHighAccuracy: true, maximumAge: 2_000, timeout: 30_000 },
    )
    const t = setInterval(() => void enviar(), ENVIO_CADA_MS)
    return () => {
      navigator.geolocation.clearWatch(id)
      clearInterval(t)
      if (reintento) clearTimeout(reintento)
      const resto = buffer.current.splice(0)
      if (resto.length) void cola.agregarPosiciones(resto, de)
    }
  }, [activo, token, jornadaId, intento])

  // ── Navegador: latido cada 60 s (y al ir o volver de segundo plano)
  useEffect(() => {
    if (esNativo() || !activo || !token) return
    let bateria: Bateria | null = null
    const nav = navigator as Navigator & { getBattery?: () => Promise<Bateria>; connection?: { effectiveType?: string } }
    void nav.getBattery?.().then((b) => (bateria = b)).catch(() => {})
    const latir = () => {
      if (!navigator.onLine) return
      const gps = gpsOk.current === false ? false : Date.now() - ultimoFix.current < 120_000 ? true : gpsOk.current
      void pedir('/api/chofer/latido', {
        token,
        ms: 8_000,
        cuerpo: {
          ts: ahoraMs(),
          bateria: bateria ? Math.round(bateria.level * 100) : null,
          cargando: bateria?.charging ?? null,
          red: nav.connection?.effectiveType ?? (navigator.onLine ? 'si' : 'ninguna'),
          gps,
          primerPlano: document.visibilityState === 'visible',
          app: 'web',
        },
      }).catch(() => {})
    }
    latir()
    const t = setInterval(latir, LATIDO_MS)
    document.addEventListener('visibilitychange', latir)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', latir)
    }
  }, [activo, token])

  // ── Pantalla prendida mientras maneja (si el navegador lo permite): el GPS de la web sólo anda así.
  useEffect(() => {
    if (esNativo() || !activo || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    const pedirLock = () => {
      if (document.visibilityState === 'visible') void navigator.wakeLock.request('screen').then((l) => (lock = l)).catch(() => {})
    }
    pedirLock()
    document.addEventListener('visibilitychange', pedirLock)
    return () => {
      document.removeEventListener('visibilitychange', pedirLock)
      void lock?.release().catch(() => {})
    }
  }, [activo])

  return estado
}
