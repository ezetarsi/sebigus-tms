/**
 * Lo que mandan los rastreadores, en limpio (MensajeRastreador), desde los dos formatos que recibe el TMS:
 *
 *  - Traccar, "position forwarding" en JSON (traccar.xml: forward.url + forward.type=json / forward.json=true): un POST
 *    por posición con `{ position, device }`. De `device` sale el identificador (`uniqueId`, el IMEI); de `position`,
 *    la hora (`fixTime`, o `deviceTime`/`serverTime`), `latitude`, `longitude`, `speed` (en NUDOS), `course`,
 *    `altitude`, `accuracy` (m, 0 = no se sabe), `valid` y `attributes` (`batteryLevel` en %, `charge`, `motion`,
 *    `ignition`, `hdop`). Las fechas vienen en ISO 8601 ("2026-10-06T12:34:56.000+00:00") o en milisegundos.
 *  - OsmAnd (lo que mandan la app "Traccar Client" y algunos equipos): parámetros en la URL o en un formulario (`id`,
 *    `lat`, `lon`, `timestamp` en segundos o milisegundos o ISO, `speed` en NUDOS, `bearing`, `altitude`, `accuracy`,
 *    `batt` en %, `charge`, `hdop`), o el JSON de la Traccar Client nueva (`{ device_id, location: { timestamp,
 *    coords: { latitude, longitude, speed en m/s, heading, accuracy, altitude }, battery: { level 0–1, is_charging },
 *    is_moving } }`, una o una lista).
 *
 * Es puro: sin base ni red (se prueba solo, ver protocolos.test.ts).
 */
import type { ViaRastreo } from '../../shared/rastreo'

export type MensajeRastreador = {
  /** El IMEI / uniqueId del equipo. */
  identificador: string
  /** Hora del punto (la del GPS) en ms; null si el mensaje no la trae (se usa la de llegada). */
  ts: number | null
  lat: number | null
  lng: number | null
  /** m/s */
  velocidad: number | null
  rumbo: number | null
  /** m */
  precision: number | null
  altitud: number | null
  /** % */
  bateria: number | null
  cargando: boolean | null
  /** El equipo tiene posición del GPS en este mensaje (si no, sirve como "sigue vivo", no como punto). */
  valida: boolean
  via: ViaRastreo
  /** El protocolo del equipo en Traccar ('teltonika', 'gl200'…), si se sabe. */
  protocolo: string | null
}

/** 1 nudo en m/s. */
export const NUDO_MS = 0.514444

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

const bool = (v: unknown): boolean | null => {
  if (typeof v === 'boolean') return v
  if (v == null || v === '') return null
  const s = String(v).trim().toLowerCase()
  if (['1', 'true', 'si', 'sí', 'yes', 'on'].includes(s)) return true
  if (['0', 'false', 'no', 'off'].includes(s)) return false
  return null
}

/**
 * Una hora en ms: un número (segundos si es chico, como OsmAnd; si no, milisegundos), ISO 8601 o "aaaa-mm-dd hh:mm:ss"
 * (sin zona: se toma como UTC, que es como la mandan los equipos).
 */
export function leerHora(v: unknown): number | null {
  if (v == null || v === '') return null
  if (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v).trim())) {
    const n = Number(v)
    if (!Number.isFinite(n) || n <= 0) return null
    return Math.round(n < 2 ** 31 ? n * 1000 : n)
  }
  const s = String(v).trim()
  const sinZona = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)
  const ms = Date.parse(sinZona ? `${s.replace(' ', 'T')}Z` : s)
  return Number.isFinite(ms) ? ms : null
}

/** Latitud y longitud que sirven (en rango y no el 0,0 de un GPS sin posición). */
function coordenadas(lat: number | null, lng: number | null): { lat: number; lng: number } | null {
  if (lat == null || lng == null) return null
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  if (lat === 0 && lng === 0) return null
  return { lat, lng }
}

/** El identificador del equipo: el IMEI suele llegar como número; sin espacios y con un largo razonable. */
function identificador(v: unknown): string | null {
  if (v == null) return null
  const s = String(v).trim()
  return s && s.length <= 64 && /^[\w.:@-]+$/.test(s) ? s : null
}

/** Precisión en metros: la que dice el equipo (0 = no la sabe) o, si no, una estimación con el HDOP. */
function precisionDe(accuracy: number | null, hdop: number | null): number | null {
  if (accuracy != null && accuracy > 0) return accuracy
  if (hdop != null && hdop > 0) return Math.round(hdop * 5 * 10) / 10
  return null
}

const porcentaje = (v: number | null) => (v == null || v < 0 ? null : Math.min(100, v))

export type Leido = { ok: true; mensajes: MensajeRastreador[] } | { ok: false; error: string }

/** El cuerpo de un "position forwarding" de Traccar en JSON. */
export function deTraccar(cuerpo: unknown): Leido {
  if (!cuerpo || typeof cuerpo !== 'object') return { ok: false, error: 'Se esperaba un JSON con position y device (forward.type=json en Traccar).' }
  const c = cuerpo as { position?: Record<string, unknown>; device?: Record<string, unknown>; uniqueId?: unknown }
  const p = c.position
  if (!p || typeof p !== 'object') return { ok: false, error: 'Falta position: configurá Traccar con forward.type=json (y forward.json=true en las versiones viejas).' }
  const id = identificador(c.device?.uniqueId ?? c.uniqueId)
  if (!id) return { ok: false, error: 'Falta device.uniqueId (el identificador del equipo).' }
  const at = (p.attributes && typeof p.attributes === 'object' ? p.attributes : {}) as Record<string, unknown>
  const ll = coordenadas(num(p.latitude), num(p.longitude))
  const velocidadNudos = num(p.speed)
  const movimiento = bool(at.motion)
  // `outdated`: Traccar repite la última posición conocida en un mensaje sin GPS (un estado, una alarma): no es un punto nuevo.
  const valida = ll != null && p.valid !== false && p.outdated !== true
  return {
    ok: true,
    mensajes: [
      {
        identificador: id,
        ts: leerHora(p.fixTime) ?? leerHora(p.deviceTime) ?? leerHora(p.serverTime),
        lat: ll?.lat ?? null,
        lng: ll?.lng ?? null,
        velocidad: velocidadNudos != null && velocidadNudos >= 0 ? Math.round(velocidadNudos * NUDO_MS * 100) / 100 : movimiento === false ? 0 : null,
        rumbo: num(p.course),
        precision: precisionDe(num(p.accuracy), num(at.hdop)),
        altitud: num(p.altitude),
        bateria: porcentaje(num(at.batteryLevel)),
        cargando: bool(at.charge),
        valida,
        via: 'traccar',
        protocolo: typeof p.protocol === 'string' ? p.protocol.slice(0, 30) : null,
      },
    ],
  }
}

/** Los parámetros de OsmAnd (de la URL o de un formulario), en minúsculas. */
export function deOsmand(params: Record<string, string | undefined>): Leido {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(params)) if (v != null) q[k.toLowerCase()] = v
  const id = identificador(q.id ?? q.deviceid)
  if (!id) return { ok: false, error: 'Falta id (el identificador del equipo).' }
  let lat = num(q.lat ?? q.latitude)
  let lng = num(q.lon ?? q.lng ?? q.longitude)
  if ((lat == null || lng == null) && q.location) {
    const [a, b] = q.location.split(',')
    lat = num(a)
    lng = num(b)
  }
  const ll = coordenadas(lat, lng)
  const nudos = num(q.speed)
  return {
    ok: true,
    mensajes: [
      {
        identificador: id,
        ts: leerHora(q.timestamp),
        lat: ll?.lat ?? null,
        lng: ll?.lng ?? null,
        velocidad: nudos != null && nudos >= 0 ? Math.round(nudos * NUDO_MS * 100) / 100 : null,
        rumbo: num(q.bearing ?? q.heading),
        precision: precisionDe(num(q.accuracy), num(q.hdop)),
        altitud: num(q.altitude),
        bateria: porcentaje(num(q.batt ?? q.battery)),
        cargando: bool(q.charge),
        valida: ll != null && bool(q.valid) !== false,
        via: 'osmand',
        protocolo: null,
      },
    ],
  }
}

/** El JSON de la Traccar Client nueva (OsmAnd en JSON): una ubicación o una lista. */
export function deOsmandJson(cuerpo: unknown): Leido {
  if (!cuerpo || typeof cuerpo !== 'object') return { ok: false, error: 'Se esperaba un JSON con device_id y location.' }
  const c = cuerpo as { device_id?: unknown; location?: unknown }
  const id = identificador(c.device_id)
  if (!id) return { ok: false, error: 'Falta device_id (el identificador del equipo).' }
  const lista = Array.isArray(c.location) ? c.location : c.location ? [c.location] : []
  if (!lista.length) return { ok: false, error: 'Falta location.' }
  const mensajes: MensajeRastreador[] = []
  for (const l of lista.slice(0, 500)) {
    if (!l || typeof l !== 'object') continue
    const x = l as { timestamp?: unknown; coords?: Record<string, unknown>; battery?: { level?: unknown; is_charging?: unknown }; is_moving?: unknown }
    const co = x.coords ?? {}
    const ll = coordenadas(num(co.latitude), num(co.longitude))
    const ms = num(co.speed)
    const nivel = num(x.battery?.level)
    mensajes.push({
      identificador: id,
      ts: leerHora(x.timestamp),
      lat: ll?.lat ?? null,
      lng: ll?.lng ?? null,
      // En este formato la velocidad viene en m/s (−1 = no se sabe).
      velocidad: ms != null && ms >= 0 ? Math.round(ms * 100) / 100 : x.is_moving === false ? 0 : null,
      rumbo: (() => {
        const h = num(co.heading)
        return h != null && h >= 0 ? h : null
      })(),
      precision: precisionDe(num(co.accuracy), null),
      altitud: num(co.altitude),
      bateria: nivel == null || nivel < 0 ? null : porcentaje(nivel <= 1 ? Math.round(nivel * 100) : nivel),
      cargando: bool(x.battery?.is_charging),
      valida: ll != null,
      via: 'osmand',
      protocolo: null,
    })
  }
  return mensajes.length ? { ok: true, mensajes } : { ok: false, error: 'location no trae ubicaciones.' }
}
