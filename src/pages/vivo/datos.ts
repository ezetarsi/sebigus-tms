/**
 * Los datos de En vivo: el estado del día, el detalle de cada jornada (recorridos, hitos, estados) y
 * todo lo que llega por SSE al instante (posiciones, seguimiento recalculado, ruta por las calles,
 * hitos nuevos, cambiados y borrados, latidos, alertas). El feed de alertas se arma con eso (feed.ts),
 * no se acumula. También mide la latencia de punta a punta: hora del punto en el teléfono → llegada acá.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { get } from '@/lib/api'
import { useDatos } from '@/lib/useDatos'
import { ahoraMs } from '@/lib/reloj'
import { useVivo, type EventoVivo } from '@/lib/vivo'
import type { DetalleJornada, EstadoVivo, JornadaVivo, NivelAlerta, ProximaVivo, ResumenLiviano } from '@shared/chofer'
import type { HitoSeguimiento, LatidoGps } from '@shared/seguimiento'
import { armarFeed, conAlertaDelEvento, conAlertaEnJornada, conAlertasDelEstado, type AlertasVivas } from './feed'

export type { Aviso } from './feed'

export type Objetivo = { lat: number; lng: number; rumbo: number | null; ts: number }

/** El servidor manda un latido cada 25 s: sin ninguna señal en 40 s, ya no está "en directo". */
export const SIN_SENAL_VIVO_MS = 40_000

/** ¿Llegan los datos al instante? Sólo si la conexión está abierta y el servidor dio señales hace poco. */
export function enDirecto(ultimaSenal: number | null, caida: boolean, ahora: number): boolean {
  return !caida && ultimaSenal != null && ahora - ultimaSenal < SIN_SENAL_VIVO_MS
}

type EventoPosicion = {
  jornadaId: number
  lat: number
  lng: number
  ts: string
  velocidad: number | null
  rumbo: number | null
  precision: number | null
  bateria?: number | null
  /** De dónde viene (las del teléfono no lo dicen). */
  fuente?: 'rastreador' | 'telefono'
  /** Cuándo llegó al servidor. */
  recibido?: string
}

/** Un hito que llegó por el SSE (nuevo o que empezó/terminó), metido en el detalle de su jornada. */
export function conHito(d: DetalleJornada, h: HitoSeguimiento): DetalleJornada {
  const nuevo = { ...h, ts: new Date(h.ts).toISOString(), hasta: h.hasta != null ? new Date(h.hasta).toISOString() : null, origen: 'auto' }
  const hitos = d.hitos.some((x) => x.clave === h.clave) ? d.hitos.map((x) => (x.clave === h.clave ? { ...x, ...nuevo } : x)) : [...d.hitos, nuevo]
  return { ...d, hitos: hitos.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)) }
}

/** Los hitos que el servidor borró (llegaron puntos atrasados y no pasaron), afuera del detalle: del feed y del mapa. */
export function sinHitos(d: DetalleJornada, claves: string[]): DetalleJornada {
  const fuera = new Set(claves)
  return d.hitos.some((h) => fuera.has(h.clave)) ? { ...d, hitos: d.hitos.filter((h) => !fuera.has(h.clave)) } : d
}

/** Latencias medidas (ms): punto en el teléfono → evento en esta pantalla. */
export const latencias: number[] = []

export function useEnVivo(fecha: string) {
  const { datos: estado, setDatos, recargar, cargando, error } = useDatos<EstadoVivo>(`/api/vivo/estado?fecha=${fecha}`)
  const [detalles, setDetalles] = useState<Map<number, DetalleJornada>>(new Map())
  const [objetivos, setObjetivos] = useState<Map<number, Objetivo>>(new Map())
  const [rutas, setRutas] = useState<Map<number, [number, number][]>>(new Map())
  const [vivas, setVivas] = useState<AlertasVivas>(new Map())
  const [conectado, setConectado] = useState(false)
  const [huboConexion, setHuboConexion] = useState(false)
  const ultimaSenal = useRef<number | null>(null)
  const caida = useRef(false)
  const revisarConexion = useCallback(() => setConectado(enDirecto(ultimaSenal.current, caida.current, Date.now())), [])
  const [latencia, setLatencia] = useState<{ p50: number; p95: number; n: number } | null>(null)
  const jornadas = useMemo(() => estado?.jornadas ?? [], [estado])
  const porId = useMemo(() => new Map(jornadas.map((j) => [j.id, j])), [jornadas])
  const porIdRef = useRef(porId)
  porIdRef.current = porId

  // Si se piden dos detalles de la misma jornada seguidos, vale el último pedido (el viejo puede volver
  // después y traer un hito que ya se borró).
  const pedidos = useRef(new Map<number, number>())
  const cargarDetalle = useCallback(async (id: number) => {
    const n = (pedidos.current.get(id) ?? 0) + 1
    pedidos.current.set(id, n)
    try {
      const d = await get<DetalleJornada>(`/api/vivo/jornadas/${id}`)
      if (pedidos.current.get(id) !== n) return
      recordarNombres(d)
      setDetalles((m) => new Map(m).set(id, d))
    } catch {
      /* con la próxima actualización */
    }
  }, [])

  const ids = jornadas.map((j) => j.id).join(',')
  useEffect(() => {
    setDetalles(new Map())
    setObjetivos(new Map())
    setRutas(new Map())
    setVivas(new Map())
  }, [fecha])
  useEffect(() => {
    for (const id of ids ? ids.split(',').map(Number) : []) void cargarDetalle(id)
  }, [ids, cargarDetalle])

  // La ruta por las calles de cada camión: una vez al abrir (el estado de cada 20 s no la trae);
  // después la mantienen los eventos 'ruta-viva'.
  useEffect(() => {
    if (!ids) return
    let vigente = true
    get<{ rutas: { jornadaId: number; geometria: [number, number][] }[] }>(`/api/vivo/rutas?fecha=${fecha}`)
      .then((r) => {
        if (!vigente) return
        setRutas((prev) => {
          const m = new Map(prev)
          for (const x of r.rutas) if (!m.has(x.jornadaId)) m.set(x.jornadaId, x.geometria)
          return m
        })
      })
      .catch(() => {})
    return () => {
      vigente = false
    }
  }, [fecha, ids])

  // El estado se vuelve a pedir cada 20 s (alertas que dependen de la hora); los detalles cada 90 s.
  useEffect(() => {
    const t = setInterval(() => void recargar(), 20_000)
    const d = setInterval(() => {
      for (const id of porIdRef.current.keys()) void cargarDetalle(id)
    }, 90_000)
    return () => {
      clearInterval(t)
      clearInterval(d)
    }
  }, [recargar, cargarDetalle])

  // Posición inicial y ruta viva de cada camión (de la API; después, de los eventos).
  useEffect(() => {
    setObjetivos((prev) => {
      const m = new Map(prev)
      for (const j of jornadas) {
        const u = j.ultimaPosicion
        const ya = m.get(j.id)
        if (u && (!ya || Date.parse(u.ts) > ya.ts)) m.set(j.id, { lat: u.lat, lng: u.lng, rumbo: u.rumbo, ts: Date.parse(u.ts) })
      }
      for (const id of [...m.keys()]) if (!jornadas.some((j) => j.id === id)) m.delete(id)
      return m
    })
    setRutas((prev) => {
      const m = new Map(prev)
      for (const j of jornadas) if (j.rutaViva && !m.has(j.id)) m.set(j.id, j.rutaViva)
      for (const j of jornadas) if (j.estado === 'terminada') m.delete(j.id)
      return m
    })
    // Las alertas de cada camión: al día con el estado (resueltas cuando ya no las trae).
    setVivas((v) => conAlertasDelEstado(v, jornadas, estado?.ahora ?? null, ahoraMs()))
  }, [jornadas, estado?.ahora])

  // El feed se arma con lo que hay (los hitos de los detalles y las alertas): igual después de recargar.
  const feed = useMemo(() => armarFeed(detalles.values(), vivas), [detalles, vivas])

  const recarga = useRef<ReturnType<typeof setTimeout> | null>(null)
  const programarRecarga = useCallback(() => {
    if (recarga.current) clearTimeout(recarga.current)
    recarga.current = setTimeout(() => void recargar(), 500)
  }, [recargar])

  const cambiarJornada = useCallback(
    (id: number, fn: (j: JornadaVivo) => JornadaVivo) => setDatos((est) => (est ? { ...est, jornadas: est.jornadas.map((j) => (j.id === id ? fn(j) : j)) } : est)),
    [setDatos],
  )

  const alEvento = (e: EventoVivo) => {
    const id = (e.datos as { jornadaId?: number }).jornadaId
    if (id == null || !porIdRef.current.has(id)) return
    if (e.tipo === 'posicion') {
      const p = e.datos as EventoPosicion
      const ts = Date.parse(p.ts)
      latencias.push(ahoraMs() - ts)
      if (latencias.length > 200) latencias.shift()
      setObjetivos((m) => {
        const ya = m.get(id)
        if (ya && ya.ts > ts) return m
        return new Map(m).set(id, { lat: p.lat, lng: p.lng, rumbo: p.rumbo, ts })
      })
      setDetalles((m) => {
        const d = m.get(id)
        if (!d) return m
        return new Map(m).set(id, { ...d, recorrido: [...d.recorrido, [p.lng, p.lat, ts]] })
      })
      cambiarJornada(id, (j) => ({
        ...j,
        ultimaPosicion: { lat: p.lat, lng: p.lng, ts: p.ts, velocidad: p.velocidad, rumbo: p.rumbo, precision: p.precision, bateria: p.bateria ?? null, fuente: p.fuente ?? 'telefono' },
        // Del rastreador: su señal y su batería, al día (sin esperar el estado de cada 20 s).
        rastreador:
          p.fuente === 'rastreador' && j.rastreador && !j.rastreador.hasta
            ? { ...j.rastreador, ultimaSenal: p.recibido ?? p.ts, ultimaPosicion: p.ts, bateria: p.bateria ?? j.rastreador.bateria, quieto: (p.velocidad ?? 0) < 1 }
            : j.rastreador,
      }))
    } else if (e.tipo === 'seguimiento') {
      const { resumen } = e.datos as { resumen: ResumenLiviano }
      cambiarJornada(id, (j) => conSeguimiento(j, resumen))
    } else if (e.tipo === 'ruta-viva') {
      const { geometria } = e.datos as { geometria: [number, number][] }
      setRutas((m) => new Map(m).set(id, geometria))
    } else if (e.tipo === 'latido') {
      const l = e.datos as LatidoGps & { ts: string }
      cambiarJornada(id, (j) => (j.seguimiento ? { ...j, seguimiento: { ...j.seguimiento, ultimoLatido: { ...l, ts: Date.parse(l.ts) }, ultimaSenal: Math.max(j.seguimiento.ultimaSenal ?? 0, Date.parse(l.ts)) } } : j))
    } else if (e.tipo === 'hito') {
      // Nuevo, o empezó/terminó: al detalle ya (el feed y el mapa lo muestran) y después el detalle entero.
      const { hito } = e.datos as { hito: HitoSeguimiento }
      setDetalles((m) => {
        const d = m.get(id)
        return d ? new Map(m).set(id, conHito(d, hito)) : m
      })
      void cargarDetalle(id)
    } else if (e.tipo === 'hitos-borrados') {
      // No pasaron (llegaron los puntos de un corte de señal): afuera del feed y del mapa.
      const { claves } = e.datos as { claves: string[] }
      setDetalles((m) => {
        const d = m.get(id)
        const sin = d ? sinHitos(d, claves) : d
        return d && sin !== d ? new Map(m).set(id, sin!) : m
      })
      void cargarDetalle(id)
    } else if (e.tipo === 'parada' || e.tipo === 'jornada') {
      programarRecarga()
      void cargarDetalle(id)
    } else if (e.tipo === 'alerta') {
      const a = e.datos as { nivel: NivelAlerta; texto: string; ts: string; clave?: string; tipo?: string; desde?: string }
      setVivas((v) => conAlertaDelEvento(v, id, a))
      // La tarjeta del camión, a la vez que el aviso y el feed (no con el estado de cada 20 s).
      cambiarJornada(id, (j) => conAlertaEnJornada(j, a))
      if (a.nivel !== 'info') toast.warning(a.texto, { description: porIdRef.current.get(id)?.vehiculo, duration: 6000 })
    }
  }
  useVivo(['vivo'], alEvento, (abierta) => {
    caida.current = !abierta
    if (abierta) {
      ultimaSenal.current = Date.now()
      setHuboConexion(true)
    }
    revisarConexion()
  })

  // Si deja de llegar el latido del servidor (red cortada, sesión vencida), ya no dice "en directo".
  useEffect(() => {
    const t = setInterval(revisarConexion, 5_000)
    return () => clearInterval(t)
  }, [revisarConexion])

  // Latencia: la mediana y el p95 de los últimos puntos.
  useEffect(() => {
    const t = setInterval(() => {
      if (!latencias.length) return
      const s = [...latencias].slice(-60).sort((a, b) => a - b)
      setLatencia({ p50: s[Math.floor(s.length / 2)], p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], n: latencias.length })
    }, 2_000)
    return () => clearInterval(t)
  }, [])

  return { estado, jornadas, porId, detalles, objetivos, rutas, feed, conectado, huboConexion, latencia, cargando, error, recargar, cargarDetalle }
}

/** Mete el resumen del seguimiento en la jornada y recalcula lo que depende de él (próxima, fin, extra). */
function conSeguimiento(j: JornadaVivo, s: ResumenLiviano): JornadaVivo {
  const eta = j.estado === 'terminada' ? null : s.eta
  const actual = s.paradaActualId != null ? { id: s.paradaActualId, nombre: j.actual?.id === s.paradaActualId ? j.actual.nombre : nombreDe(j, s.paradaActualId) } : s.estado === 'en_cliente' ? j.actual : null
  const sig = eta?.paradas.find((p) => p.id !== actual?.id) ?? null
  let proximaVivo: ProximaVivo | null = j.proximaVivo
  if (sig) {
    const conocida = j.proximaVivo?.id === sig.id ? j.proximaVivo : null
    proximaVivo = { id: sig.id, nombre: conocida?.nombre ?? nombreDe(j, sig.id), lat: conocida?.lat ?? null, lng: conocida?.lng ?? null, etaPlan: conocida?.etaPlan ?? null, etaVivo: sig.llegada, atrasoMin: sig.atrasoMin, fueraDeVentana: sig.fueraDeVentana }
  }
  return {
    ...j,
    seguimiento: s,
    actual,
    proximaVivo,
    finProyectado: eta?.finMin ?? j.finProyectado,
    extraProyectadaMin: eta?.extraMin ?? j.extraProyectadaMin,
    extraPagaProyectadaMin: eta?.extraPagaMin ?? j.extraPagaProyectadaMin,
    costoExtraProyectado: eta?.costoExtra ?? j.costoExtraProyectado,
    atrasoMin: eta ? (eta.paradas[0]?.atrasoMin ?? j.atrasoMin) : j.atrasoMin,
  }
}

/** Nombres de las paradas que el cliente ya conoce (los completa el detalle). */
const nombres = new Map<number, string>()
export function recordarNombres(d: DetalleJornada) {
  for (const p of d.paradas) nombres.set(p.id, p.nombre)
}
function nombreDe(j: JornadaVivo, id: number): string {
  return nombres.get(id) ?? (j.proxima?.id === id ? j.proxima.nombre : j.proximaVivo?.id === id ? j.proximaVivo.nombre : '…')
}

/** Reloj que avanza solo (para "hace 4 s" y las cuentas regresivas). Con el modo demo, el de la demo (lib/reloj). */
export function useAhora(cadaMs = 1000): number {
  const [ahora, setAhora] = useState(ahoraMs)
  useEffect(() => {
    const t = setInterval(() => setAhora(ahoraMs()), cadaMs)
    return () => clearInterval(t)
  }, [cadaMs])
  return ahora
}
