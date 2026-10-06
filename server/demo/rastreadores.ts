/**
 * Los rastreadores GPS de la demo: tres equipos de Sebigus (dos Teltonika y un Queclink) y lo que manda cada uno
 * mientras lo lleva un camión, para que En vivo muestre las dos fuentes (el rastreador manda la posición y el teléfono
 * cubre sus huecos). El simulador (simulador.ts) los manda por el MISMO camino que los de verdad: los mensajes de
 * Traccar a /api/rastreo/traccar y los de OsmAnd a /api/rastreo/osmand, con la clave de la base de la demo.
 */
import { count } from 'drizzle-orm'
import { ahoraDe, type Contexto } from '../contexto'
import { depositos, rastreadores } from '../db/schema'
import type { ViaRastreo } from '../../shared/rastreo'
import type { Azar } from './azar'
import type { CamionSim, PuntoSim } from './simulador'

/** Los de la demo: el "GPS 3" queda en el depósito, cargando (para mostrar uno libre y poder asignarlo a mano). */
export const RASTREADORES_DEMO: { nombre: string; identificador: string; modelo: string; via: ViaRastreo; protocolo: string | null }[] = [
  { nombre: 'GPS 1', identificador: '352093089100011', modelo: 'Teltonika TMT250', via: 'traccar', protocolo: 'teltonika' },
  { nombre: 'GPS 2', identificador: '862061049200022', modelo: 'Queclink GL320MG', via: 'osmand', protocolo: null },
  { nombre: 'GPS 3', identificador: '352093089100033', modelo: 'Teltonika TMT250', via: 'traccar', protocolo: 'teltonika' },
]

/** Da de alta los rastreadores de la demo si no hay ninguno, en el depósito y cargando (como quedan a la noche). */
export async function asegurarRastreadoresDemo(ctx: Contexto): Promise<void> {
  const db = ctx.database.db
  const [{ n }] = await db.select({ n: count() }).from(rastreadores)
  if (n > 0) return
  const deps = await db.select().from(depositos)
  const dep = deps.find((d) => d.principal) ?? deps[0]
  const ahora = ahoraDe(ctx)
  await db.insert(rastreadores).values(
    RASTREADORES_DEMO.map((r, i) => ({
      identificador: r.identificador,
      nombre: r.nombre,
      modelo: r.modelo,
      nota: i === 2 ? 'El de repuesto: queda en el depósito, cargando.' : null,
      ...(dep ? { ultimaTs: new Date(ahora.getTime() - (3 + i) * 60_000), ultimaLat: dep.lat + 0.00008 * (i - 1), ultimaLng: dep.lng + 0.00006, ultimaVelocidad: 0, ultimaPrecision: 6 } : {}),
      bateria: 100,
      cargando: true,
      ultimaSenal: new Date(ahora.getTime() - (2 + i) * 60_000),
      ultimoProtocolo: r.protocolo ? `${r.via} · ${r.protocolo}` : r.via,
    })),
  )
}

/** Cada cuánto manda un rastreador andando y quieto (lo que se le configura al equipo: ver docs/rastreadores.md). */
const CADA_ANDANDO_MS = 30_000
const CADA_QUIETO_MS = 120_000

/**
 * Lo que manda el rastreador de un camión desde que se lo dan al cargar (`desde`): el mismo recorrido que el teléfono,
 * como lo mandaría un equipo de verdad (un punto cada ~30 s andando y cada ~2 min quieto; uno apenas arranca), unos
 * metros corrido y con su propia batería (cargado a la noche, baja ~3 % por hora). Con `apagaEn` se queda sin batería a
 * esa hora: la batería llega a casi nada y deja de mandar.
 */
export function armarRastreador(c: Pick<CamionSim, 'puntos' | 'fin'>, o: { desde: number; apagaEn?: number | null }, azar: Azar): PuntoSim[] {
  const hasta = Math.min(c.fin, o.apagaEn ?? Infinity)
  const horas = Math.max(0.5, (hasta - o.desde) / 3_600_000)
  const bat0 = o.apagaEn ? azar.entre(46, 58) : azar.entre(93, 100)
  const consumo = o.apagaEn ? (bat0 - 2) / horas : azar.real(2.4, 3.6)
  const bateria = (ts: number) => Math.max(1, Math.round(bat0 - (consumo * (ts - o.desde)) / 3_600_000))
  const out: PuntoSim[] = []
  let ultimo: PuntoSim | null = null
  for (const p of c.puntos) {
    const [ts, lat, lng, vel, rumbo] = p
    if (ts < o.desde || ts > hasta) continue
    const anda = vel >= 1
    const arranco = ultimo != null && ultimo[3] < 1 && anda
    if (ultimo && !arranco && ts - ultimo[0] < (anda ? CADA_ANDANDO_MS : CADA_QUIETO_MS)) continue
    const r = (azar() - 0.5) * 0.00004
    ultimo = [ts + azar.entre(200, 1800), Math.round((lat + r) * 1e6) / 1e6, Math.round((lng - r) * 1e6) / 1e6, vel, rumbo, azar.entre(3, 8), bateria(ts)]
    out.push(ultimo)
  }
  return out
}

/** El "position forwarding" de Traccar en JSON (lo que manda Traccar al TMS por cada posición). */
export function mensajeTraccar(r: { identificador: string; nombre: string; protocolo: string | null }, p: PuntoSim, idTraccar: number) {
  const [ts, lat, lng, vel, rumbo, precision, bateria] = p
  const iso = new Date(ts).toISOString().replace('Z', '+00:00')
  return {
    position: {
      id: idTraccar,
      deviceId: 1,
      protocol: r.protocolo ?? 'teltonika',
      serverTime: iso,
      deviceTime: iso,
      fixTime: iso,
      outdated: false,
      valid: true,
      latitude: lat,
      longitude: lng,
      altitude: 18,
      // Traccar la manda en nudos.
      speed: Math.round((vel / 0.514444) * 100) / 100,
      course: rumbo,
      address: null,
      accuracy: 0,
      network: null,
      attributes: { batteryLevel: bateria, motion: vel >= 1, hdop: Math.round((precision / 5) * 10) / 10, sat: 10 },
    },
    device: { id: 1, name: r.nombre, uniqueId: r.identificador, status: 'online', lastUpdate: iso, model: 'TMT250' },
  }
}

/** La URL de OsmAnd (lo que manda un equipo o la Traccar Client): segundos, nudos y la batería en %. */
export function urlOsmand(r: { identificador: string }, p: PuntoSim, clave: string): string {
  const [ts, lat, lng, vel, rumbo, precision, bateria] = p
  const q = new URLSearchParams({
    id: r.identificador,
    timestamp: String(Math.round(ts / 1000)),
    lat: String(lat),
    lon: String(lng),
    speed: String(Math.round((vel / 0.514444) * 100) / 100),
    bearing: String(rumbo),
    altitude: '18',
    accuracy: String(precision),
    batt: String(bateria),
    clave,
  })
  return `/api/rastreo/osmand?${q}`
}
