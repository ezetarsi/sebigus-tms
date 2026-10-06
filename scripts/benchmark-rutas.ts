/**
 * Benchmark contra la realidad: para cada día real con hojas de ruta de reparto (Producción), lo
 * que pasó (camiones, horas, extra pagada, costo) contra lo que propone el optimizador con los
 * MISMOS remitos, en tres miradas:
 *
 *  1. El modelo con las rutas reales: los mismos camiones y vueltas (el orden dentro de cada vuelta
 *     no está en Odoo: se usa el mejor orden). Comparado con la hora real de regreso dice cuánto
 *     se equivoca el modelo de tiempos (calibración).
 *  2. Optimizado con fin en el depósito (la regla de hoy): el ahorro de rutear mejor.
 *  3. Optimizado con fin en la última entrega (la regla nueva): el ahorro de no pagar el regreso.
 *
 * Y lo mismo con el modelo CALIBRADO (minutos de más por parada para que el modelo reproduzca, en
 * promedio, las horas reales): ese es el número honesto.
 *
 * Uso:  npx tsx scripts/benchmark-rutas.ts
 * Lee  ODOO_SNAPSHOT (C:/tms/data/snapshot-odoo.json) y DESTINOS_GEO (C:/tms/data/destinos-geo.json).
 * Cachea la matriz de OSRM en data/matriz-cache.json y la geocodificación que falte en
 * data/geo-benchmark-cache.json (dentro del repo, fuera de git). Escribe docs/benchmark.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { evaluarJornada, redondearExtra } from '../shared/optimizador/evaluar'
import { iteracionesPorDefecto } from '../shared/optimizador/alns'
import { optimizar, optimizarOrden } from '../shared/optimizador/optimizar'
import type { AsignacionManual, JornadaOpt, JornadaPlan, Matriz, ParadaOpt, ProblemaRuteo, RedondeoExtra, SolucionRuteo } from '../shared/optimizador/tipos'
import { hhmm } from '../shared/tiempo'
import { dentroDeAmba, normalizarClave, partirDireccion } from '../server/geo/geocodificador'
import { MotorOsrm, OSRM_DEMO, metrosEntre } from '../server/geo/motores'
import type { LatLng } from '../server/geo/tipos'
import { silentLogger, type Logger } from '../server/log'
import { PARAMETROS_POR_DEFECTO, atencionEstimada } from '../server/parametros'

// ─── Supuestos (todos a la vista) ──────────────────────────────────────────────────────────────

/** El depósito sembrado en server/server.ts: Carlos Pellegrini 1101, Dock Sud (el punto de la calle; el portón exacto se ajusta en Configuración). */
const DEPOSITO: LatLng = { lat: -34.6383, lng: -58.3547 }
/** Capacidad por vuelta: el máximo que se vio cargado en una vuelta de reparto (189 bultos). */
const CAPACIDAD = 190
const VUELTAS_MAX = 3
/** Extra máxima que se le permite al optimizador (lo real llegó a 2 h 45). */
const EXTRA_MAX = 180
/** Lo que se pagó en Odoo: hora cercana con mínimo una hora apenas pasa (10 min de extra se pagaron como 1 h). */
const REDONDEO_REAL: RedondeoExtra = { tipo: 'hora_cercana', toleranciaMin: 0 }
const P = PARAMETROS_POR_DEFECTO
/** Calibración del modelo de tiempos: minutos de más por parada y minutos de carga por bulto. */
type Cal = { porParada: number; porBulto: number }
const SIN_CALIBRAR: Cal = { porParada: 0, porBulto: P.cargaMinPorBulto }
const SNAPSHOT = process.env.ODOO_SNAPSHOT ?? 'C:/tms/data/snapshot-odoo.json'
const GEO = process.env.DESTINOS_GEO ?? 'C:/tms/data/destinos-geo.json'
const CACHE_MATRIZ = path.resolve('data/matriz-cache.json')
const CACHE_GEO = path.resolve('data/geo-benchmark-cache.json')
const SALIDA = path.resolve('docs/benchmark.md')

// ─── Datos de Odoo ─────────────────────────────────────────────────────────────────────────────

type Citacion = {
  id: number
  name: string
  date: string
  transport_id: number
  service_id: number
  hour_citation: number
  hour_arrival: number | null
  extra_hours: number | null
  amount_service: number | null
  amount_extra_hours: number | null
  amount_total: number | null
}
type Hoja = { id: number; name: string; citation_id: number; transport_id: number; date: string }
type Linea = {
  id: number
  roadmap_id: number
  partner_id: number | null
  tms_stock_picking_id: number | null
  in_ruta: string
  direction: string | null
  type_roadmap: string
  bulk_defendant: number
}
type Remito = { id: number; direccion_entrega: string | null; cantidad_bultos: number }
type Contacto = { id: number; display_name: string; street: string | null; city: string | null }
type Foto = { pickings: Remito[]; partners: Contacto[]; citaciones: Citacion[]; hojas_ruta: Hoja[]; hojas_ruta_lineas: Linea[] }
type DestinoGeo = { clave: string; odooPartnerId: number | null; nombre: string; direccion: string; lat: number | null; lng: number | null; esExpreso: boolean; geoPrecision: string | null }

const foto = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) as Foto
const destinos = (JSON.parse(fs.readFileSync(GEO, 'utf8')) as { destino: DestinoGeo }[]).map((x) => x.destino)

// ─── Geocodificación de cada renglón ───────────────────────────────────────────────────────────

type Precision = 'exacta' | 'calle' | 'localidad'
type Punto = LatLng & { clave: string; nombre: string; esExpreso: boolean; fuente: string; precision: Precision }
type Geo = { lat: number; lng: number; normalizada: string; fuente: string; precision: Precision }

const plano = (t: string | null | undefined) =>
  (t ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ ,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** "Av. San Pedrito 2770, C1437…" → "san pedrito 2770" (para comparar direcciones escritas distinto). */
function calleNumero(t: string | null | undefined): string {
  return plano((t ?? '').split(',')[0])
    .replace(/,/g, ' ')
    .replace(/\b(av|avda|avenida|calle|c|gral|general|tte|dr|pje|pasaje)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const BARRIOS = [
  'agronomia', 'almagro', 'balvanera', 'barracas', 'belgrano', 'boedo', 'caballito', 'chacarita', 'coghlan', 'colegiales', 'constitucion',
  'flores', 'floresta', 'la boca', 'paternal', 'liniers', 'mataderos', 'monte castro', 'monserrat', 'montserrat', 'pompeya', 'nunez',
  'palermo', 'parque avellaneda', 'parque chacabuco', 'parque chas', 'parque patricios', 'puerto madero', 'recoleta', 'retiro', 'saavedra',
  'san cristobal', 'san nicolas', 'san telmo', 'velez sarsfield', 'versalles', 'villa crespo', 'villa del parque', 'villa devoto',
  'villa general mitre', 'villa lugano', 'villa luro', 'villa ortuzar', 'villa pueyrredon', 'villa real', 'villa riachuelo',
  'villa santa rita', 'villa soldati', 'villa urquiza', 'once', 'abasto', 'microcentro',
]

/** Lo que dice el texto después de la calle, sin códigos postales ni guiones: la localidad o el barrio. */
function localidadDe(texto: string): string {
  const partes = texto
    .split(',')
    .slice(1)
    .map((x) => plano(x).replace(/\b[a-z]?\d{4}[a-z]{0,3}\b/g, '').replace(/\b0\b/g, '').trim())
    .filter((x) => /[a-z]/.test(x))
  return partes.at(-1) ?? ''
}

/** Zona que dice el texto: CABA (lo dice, o un barrio porteño, o un CP porteño) o el resto del AMBA. */
function zonaDe(texto: string): 'caba' | 'amba' {
  if (partirDireccion(texto).esCaba) return 'caba'
  const loc = localidadDe(texto)
  return BARRIOS.some((b) => loc === b || loc.endsWith(` ${b}`) || loc.startsWith(`${b} `)) ? 'caba' : 'amba'
}

/** Un punto creíble para lo que dice el texto: en CABA si es porteño; si no, en el AMBA y a menos de 90 km. */
function creible(p: LatLng, texto: string): boolean {
  if (zonaDe(texto) === 'caba') return p.lat > -34.71 && p.lat < -34.52 && p.lng > -58.54 && p.lng < -58.33
  return dentroDeAmba(p.lat, p.lng) && metrosEntre(DEPOSITO, p) < 90_000
}

const claveLugar = (texto: string) => `${calleNumero(texto)}|${zonaDe(texto) === 'caba' ? 'caba' : localidadDe(texto)}`
const conCoordenadas = destinos.filter((d) => d.lat != null && d.lng != null)
const porClave = new Map(conCoordenadas.map((d) => [d.clave, d]))
const porContacto = new Map(conCoordenadas.filter((d) => d.odooPartnerId).map((d) => [d.odooPartnerId!, d]))
const porLugar = new Map(conCoordenadas.filter((d) => creible({ lat: d.lat!, lng: d.lng! }, d.direccion)).map((d) => [claveLugar(d.direccion), d]))
const remitos = new Map(foto.pickings.map((p) => [p.id, p]))
const contactos = new Map(foto.partners.map((p) => [p.id, p]))

type GeoCache = Record<string, Geo | null>
const geoCache: GeoCache = fs.existsSync(CACHE_GEO) ? JSON.parse(fs.readFileSync(CACHE_GEO, 'utf8')) : {}
let ultimaNominatim = 0

async function pedirJson<T>(url: string, nominatim = false): Promise<T | null> {
  try {
    if (nominatim) {
      // Política de Nominatim: una consulta por segundo y un User-Agent que diga quién es.
      const espera = ultimaNominatim + 1100 - Date.now()
      if (espera > 0) await new Promise((ok) => setTimeout(ok, espera))
      ultimaNominatim = Date.now()
    }
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'TMS-Sebigus/0.1 (benchmark del optimizador)' } })
    return r.ok ? ((await r.json()) as T) : null
  } catch {
    return null
  }
}

/** Georef (calle y altura; después la localidad), Nominatim y, último recurso, el centro de la localidad. Todo validado. */
async function geocodificar(texto: string): Promise<Geo | null> {
  const clave = `v2:${normalizarClave(texto)}`
  if (clave in geoCache) return geoCache[clave]
  const zona = zonaDe(texto)
  const loc = localidadDe(texto)
  // "RIVADAVIA 230/232" → "RIVADAVIA 230".
  const calle = partirDireccion(texto).calle.replace(/(\d+)\s*\/\s*\d+/, '$1')
  const intentos: Record<string, string>[] =
    zona === 'caba'
      ? [{ direccion: calle, provincia: '02' }]
      : [
          ...(loc ? [{ direccion: calle, localidad: loc, provincia: '06' }, { direccion: calle, departamento: loc, provincia: '06' }] : []),
          { direccion: calle, provincia: '06' },
        ]
  let r: Geo | null = null
  for (const params of intentos) {
    const j = await pedirJson<{ direcciones?: { ubicacion_lat: number | null; ubicacion_lon: number | null; nomenclatura: string; altura_valor: number | null }[] }>(
      `https://apis.datos.gob.ar/georef/api/direcciones?${new URLSearchParams({ ...params, max: '10', aplanar: 'true', campos: 'completo' })}`,
    )
    const g = j?.direcciones?.find((d) => d.ubicacion_lat != null && d.ubicacion_lon != null && creible({ lat: d.ubicacion_lat, lng: d.ubicacion_lon }, texto))
    if (g) {
      r = { lat: g.ubicacion_lat!, lng: g.ubicacion_lon!, normalizada: g.nomenclatura, fuente: 'georef', precision: g.altura_valor != null && (loc || zona === 'caba') && !('provincia' in params && Object.keys(params).length === 2 && zona !== 'caba') ? 'exacta' : 'calle' }
      break
    }
  }
  if (!r) {
    const q = [calle, zona === 'caba' ? 'Ciudad Autónoma de Buenos Aires' : `${loc}, Buenos Aires`, 'Argentina'].filter(Boolean).join(', ')
    const j = await pedirJson<{ lat: string; lon: string; display_name: string; type?: string }[]>(
      `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'jsonv2', limit: '5', countrycodes: 'ar' })}`,
      true,
    )
    const g = j?.find((x) => creible({ lat: Number(x.lat), lng: Number(x.lon) }, texto))
    if (g) r = { lat: Number(g.lat), lng: Number(g.lon), normalizada: g.display_name, fuente: 'nominatim', precision: g.type === 'house' ? 'exacta' : 'calle' }
  }
  if (!r && zona === 'amba' && loc) {
    const j = await pedirJson<{ localidades?: { centroide_lat: number; centroide_lon: number; nombre: string }[] }>(
      `https://apis.datos.gob.ar/georef/api/localidades?${new URLSearchParams({ nombre: loc, provincia: '06', max: '10', aplanar: 'true' })}`,
    )
    const g = j?.localidades?.find((x) => creible({ lat: x.centroide_lat, lng: x.centroide_lon }, texto))
    if (g) r = { lat: g.centroide_lat, lng: g.centroide_lon, normalizada: `centro de ${g.nombre}`, fuente: 'georef-localidad', precision: 'localidad' }
  }
  geoCache[clave] = r
  return r
}

/** ¿Expreso? Como al sincronizar: la dirección de entrega no es la calle del cliente. */
function pareceExpreso(l: Linea): boolean {
  const c = l.partner_id ? contactos.get(l.partner_id) : undefined
  const calleCliente = calleNumero(c?.street)
  return !!c && calleCliente !== '' && !calleNumero(l.direction).startsWith(calleCliente)
}

const correcciones: { texto: string; antes: LatLng; despues: Geo | null }[] = []

async function ubicar(l: Linea): Promise<Punto | null> {
  // Un destino conocido, si su punto es creíble; si no, se vuelve a geocodificar su dirección.
  const desdeDestino = async (d: DestinoGeo, fuente: string): Promise<Punto | null> => {
    if (creible({ lat: d.lat!, lng: d.lng! }, d.direccion)) {
      return { lat: d.lat!, lng: d.lng!, clave: d.clave, nombre: d.nombre, esExpreso: d.esExpreso, fuente, precision: d.geoPrecision === 'exacta' ? 'exacta' : 'calle' }
    }
    const g = await geocodificar(d.direccion)
    correcciones.push({ texto: d.direccion, antes: { lat: d.lat!, lng: d.lng! }, despues: g })
    return g ? { lat: g.lat, lng: g.lng, clave: d.clave, nombre: d.nombre, esExpreso: d.esExpreso, fuente: `${fuente} (corregido: ${g.fuente})`, precision: g.precision } : null
  }
  if (l.tms_stock_picking_id) {
    const r = remitos.get(l.tms_stock_picking_id)
    const d = r?.direccion_entrega ? porClave.get(`dir:${normalizarClave(r.direccion_entrega)}`) : undefined
    if (d) return desdeDestino(d, 'remito')
  }
  if (l.direction) {
    const d = porLugar.get(claveLugar(l.direction))
    if (d) return desdeDestino(d, 'misma dirección')
    const g = await geocodificar(l.direction)
    if (!g) return null
    const c = l.partner_id ? contactos.get(l.partner_id) : undefined
    return { lat: g.lat, lng: g.lng, clave: `geo:${normalizarClave(l.direction)}`, nombre: c?.display_name ?? l.direction, esExpreso: pareceExpreso(l), fuente: g.fuente, precision: g.precision }
  }
  const d = l.partner_id ? porContacto.get(l.partner_id) : undefined
  return d ? desdeDestino(d, 'contacto') : null
}

// ─── Matriz (OSRM público, con caché; si no responde, distancia × rodeo) ──────────────────────

type MatrizCache = Record<string, Matriz & { motor: string }>
const matrizCache: MatrizCache = fs.existsSync(CACHE_MATRIZ) ? JSON.parse(fs.readFileSync(CACHE_MATRIZ, 'utf8')) : {}

async function matrizDe(puntos: LatLng[]): Promise<Matriz & { motor: string }> {
  const clave = puntos.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';')
  if (matrizCache[clave]) return matrizCache[clave]
  let fallo = false
  const log: Logger = { ...silentLogger, warn: () => (fallo = true) }
  // OSRM_URL (el propio, p. ej. el local de scripts/osrm/local.ps1) o el público de demostración.
  const m = await (process.env.OSRM_URL ? new MotorOsrm(process.env.OSRM_URL, log) : new MotorOsrm(OSRM_DEMO, log, { demo: true })).matriz(puntos)
  const r = { ...m, motor: fallo ? 'distancia' : 'osrm' }
  if (!fallo) {
    matrizCache[clave] = r
    fs.mkdirSync(path.dirname(CACHE_MATRIZ), { recursive: true })
    fs.writeFileSync(CACHE_MATRIZ, JSON.stringify(matrizCache))
  }
  return r
}

// ─── Armado de cada día ────────────────────────────────────────────────────────────────────────

type Visita = { citacion: Citacion; vuelta: number; punto: Punto; bultos: number; bultosRetiro: number; renglones: number }

type Dia = {
  fecha: string
  citaciones: Citacion[]
  visitas: Visita[]
  sinUbicar: { direccion: string; bultos: number }[]
}

function horaExtraRealMin(c: Citacion): number {
  return Math.max(0, ((c.hour_arrival ?? 0) - c.hour_citation) * 60 - P.pagasMin)
}

function extraPagadaReal(c: Citacion): { pesos: number; estimada: boolean } {
  if (c.amount_extra_hours != null) return { pesos: c.amount_extra_hours, estimada: false }
  const min = redondearExtra(horaExtraRealMin(c), REDONDEO_REAL)
  return { pesos: (min / 60) * (c.amount_service ?? 0) * (P.pctHoraExtra / 100), estimada: true }
}

async function armarDias(): Promise<{ dias: Dia[]; excluidas: { c: Citacion; motivo: string }[] }> {
  const hojasPorCitacion = new Map<number, Hoja[]>()
  for (const h of foto.hojas_ruta) hojasPorCitacion.set(h.citation_id, [...(hojasPorCitacion.get(h.citation_id) ?? []), h])
  const lineasPorHoja = new Map<number, Linea[]>()
  for (const l of foto.hojas_ruta_lineas) lineasPorHoja.set(l.roadmap_id, [...(lineasPorHoja.get(l.roadmap_id) ?? []), l])
  const dias = new Map<string, Dia>()
  const excluidas: { c: Citacion; motivo: string }[] = []
  const citaciones = foto.citaciones.slice().sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
  for (const c of citaciones) {
    const lineas = (hojasPorCitacion.get(c.id) ?? []).flatMap((h) => lineasPorHoja.get(h.id) ?? [])
    const direcciones = new Set(lineas.map((l) => calleNumero(l.direction)))
    if (c.service_id !== 10) {
      excluidas.push({ c, motivo: 'no es reparto de pedidos generales (Grandes Cadenas / Millán: viaje dedicado a un solo destino)' })
      continue
    }
    if (!c.amount_service) {
      excluidas.push({ c, motivo: `sin costo de servicio cargado (${lineas.reduce((a, l) => a + l.bulk_defendant, 0)} bultos, ${direcciones.size} destino/s)` })
      continue
    }
    if (direcciones.size < 2) {
      excluidas.push({ c, motivo: 'un solo destino: no hay nada que rutear' })
      continue
    }
    const retiro = lineas.filter((l) => l.type_roadmap === 'pickup').reduce((a, l) => a + l.bulk_defendant, 0)
    const total = lineas.reduce((a, l) => a + l.bulk_defendant, 0)
    if (retiro > total / 2) {
      excluidas.push({ c, motivo: `recorrido de retiros (${Math.round(retiro)} de ${Math.round(total)} bultos se traen al depósito): el optimizador todavía no modela retiros` })
      continue
    }
    const dia = dias.get(c.date) ?? { fecha: c.date, citaciones: [], visitas: [], sinUbicar: [] }
    dias.set(c.date, dia)
    dia.citaciones.push(c)
    const visitas = new Map<string, Visita>()
    for (const l of lineas) {
      const punto = await ubicar(l)
      const esRetiro = l.type_roadmap === 'pickup'
      if (!punto) {
        dia.sinUbicar.push({ direccion: l.direction ?? '(sin dirección)', bultos: l.bulk_defendant })
        continue
      }
      const vuelta = Math.max(1, Number(l.in_ruta) || 1)
      const k = `${vuelta}|${punto.lat.toFixed(5)},${punto.lng.toFixed(5)}`
      const v = visitas.get(k) ?? { citacion: c, vuelta, punto, bultos: 0, bultosRetiro: 0, renglones: 0 }
      if (esRetiro) v.bultosRetiro += l.bulk_defendant
      else v.bultos += l.bulk_defendant
      v.renglones++
      visitas.set(k, v)
    }
    dia.visitas.push(...visitas.values())
  }
  fs.mkdirSync(path.dirname(CACHE_GEO), { recursive: true })
  fs.writeFileSync(CACHE_GEO, JSON.stringify(geoCache, null, 1))
  return { dias: [...dias.values()], excluidas }
}

// ─── Problemas de ruteo ────────────────────────────────────────────────────────────────────────

const claveNodo = (p: LatLng) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`

function jornadaDe(c: Citacion | null, servicio: number, finModo: JornadaOpt['finModo'], id: string, cal: Cal): JornadaOpt {
  return {
    id,
    inicio: Math.round((c?.hour_citation ?? 7) * 60),
    cargaMin: P.cargaMin,
    cargaMinPorBulto: cal.porBulto,
    pagasMin: P.pagasMin,
    extraMaxMin: EXTRA_MAX,
    capacidadBultos: CAPACIDAD,
    vueltasMax: VUELTAS_MAX,
    finModo,
    costoServicio: servicio,
    costoHoraExtra: servicio * (P.pctHoraExtra / 100),
    redondeoExtra: REDONDEO_REAL,
    costoRegresoOperario: finModo === 'ultima_entrega' ? P.costoRegresoOperario : 0,
    costoKm: 0,
    citada: false,
    habilidades: [],
  }
}

function atencion(bultos: number, esExpreso: boolean, extraPorParada: number): number {
  return Math.max(1, atencionEstimada(P, bultos, esExpreso) + extraPorParada)
}

type Base = { nodos: Punto[]; indice: Map<string, number>; matriz: Matriz; motor: string }

async function baseDelDia(dia: Dia): Promise<Base> {
  const nodos: Punto[] = [{ ...DEPOSITO, clave: 'deposito', nombre: 'Depósito', esExpreso: false, fuente: 'server.ts', precision: 'exacta' }]
  const indice = new Map<string, number>()
  for (const v of dia.visitas) {
    const k = claveNodo(v.punto)
    if (!indice.has(k)) {
      indice.set(k, nodos.length)
      nodos.push(v.punto)
    }
  }
  const m = await matrizDe(nodos)
  return { nodos, indice, matriz: { duracion: m.duracion, distancia: m.distancia }, motor: m.motor }
}

function problemaBase(b: Base, jornadas: JornadaOpt[], paradas: ParadaOpt[]): ProblemaRuteo {
  return {
    jornadas,
    paradas,
    matriz: b.matriz,
    trafico: P.trafico,
    objetivo: { penalidadSinAsignar: 1e9, pesoKm: 0, pesoBalance: 0 },
    tiempoLimiteMs: 20_000,
    semilla: 1,
  }
}

/** Las rutas reales en el modelo: mismo camión, misma vuelta, el mejor orden dentro de cada vuelta. */
function modeloDeLoReal(b: Base, dia: Dia, cal: Cal): { planes: { c: Citacion; plan: JornadaPlan }[] } {
  const paradas: ParadaOpt[] = dia.visitas.map((v, i) => ({
    id: `r${i}`,
    nodo: b.indice.get(claveNodo(v.punto))!,
    bultos: v.bultos + v.bultosRetiro,
    atencionMin: atencion(v.bultos + v.bultosRetiro, v.punto.esExpreso, cal.porParada),
    ventanas: [],
    requiere: [],
    prioridad: 1,
  }))
  const jornadas = dia.citaciones.map((c) => jornadaDe(c, c.amount_service ?? 0, 'deposito', c.name, cal))
  const prob = problemaBase(b, jornadas, paradas)
  const planes = dia.citaciones.map((c, ci) => {
    const vueltas: string[][] = []
    dia.visitas.forEach((v, i) => {
      if (v.citacion !== c) return
      while (vueltas.length < v.vuelta) vueltas.push([])
      vueltas[v.vuelta - 1].push(`r${i}`)
    })
    const asignacion: AsignacionManual = { jornadaId: c.name, vueltas: vueltas.filter((x) => x.length) }
    const ordenada = optimizarOrden(prob, asignacion)
    const porId = new Map(paradas.map((p) => [p.id, p]))
    return { c, plan: evaluarJornada(prob, jornadas[ci], ordenada.vueltas.map((v) => v.map((id) => porId.get(id)!))) }
  })
  return { planes }
}

/** Las paradas del día para el optimizador: una por punto (si no entra en una vuelta, partida). */
function paradasDelDia(b: Base, dia: Dia, cal: Cal): ParadaOpt[] {
  const porNodo = new Map<number, { bultos: number; retiro: number; esExpreso: boolean }>()
  for (const v of dia.visitas) {
    const n = b.indice.get(claveNodo(v.punto))!
    const a = porNodo.get(n) ?? { bultos: 0, retiro: 0, esExpreso: false }
    // Los retiros ocupan lugar en el camión igual que las entregas (supuesto conservador).
    a.bultos += v.bultos + v.bultosRetiro
    a.retiro += v.bultosRetiro
    a.esExpreso ||= v.punto.esExpreso
    porNodo.set(n, a)
  }
  const paradas: ParadaOpt[] = []
  for (const [nodo, a] of [...porNodo.entries()].sort((x, y) => x[0] - y[0])) {
    const partes = Math.max(1, Math.ceil(a.bultos / CAPACIDAD))
    for (let k = 0; k < partes; k++) {
      const bultos = a.bultos / partes
      paradas.push({
        id: partes > 1 ? `n${nodo}-${k + 1}` : `n${nodo}`,
        nodo,
        bultos,
        atencionMin: atencion(bultos, a.esExpreso, cal.porParada),
        ventanas: [],
        requiere: [],
        prioridad: 1,
      })
    }
  }
  return paradas
}

function problemaOptimizado(b: Base, dia: Dia, finModo: JornadaOpt['finModo'], cal: Cal): ProblemaRuteo {
  const medio = dia.citaciones.reduce((s, c) => s + (c.amount_service ?? 0), 0) / dia.citaciones.length
  // Los mismos camiones que se citaron, más uno de reserva: el optimizador decide cuántos usa.
  const jornadas = [...dia.citaciones.map((c) => jornadaDe(c, c.amount_service ?? 0, finModo, c.name, cal)), jornadaDe(null, Math.round(medio), finModo, 'reserva', cal)]
  const prob = problemaBase(b, jornadas, paradasDelDia(b, dia, cal))
  if (process.env.VOLCAR) {
    fs.mkdirSync('data/problemas', { recursive: true })
    fs.writeFileSync(`data/problemas/${dia.fecha}-${finModo}-${cal === SIN_CALIBRAR ? 'sin' : 'cal'}.json`, JSON.stringify(prob))
  }
  return prob
}

function optimizado(b: Base, dia: Dia, finModo: JornadaOpt['finModo'], cal: Cal): SolucionRuteo {
  return optimizar(problemaOptimizado(b, dia, finModo, cal))
}

/** ¿Cuánto deja sobre la mesa la corrida por defecto? Lo mejor de 3 semillas más con 5 veces las iteraciones. */
function mejorConMasTiempo(prob: ProblemaRuteo): number {
  let mejor = Infinity
  for (const semilla of [2, 3, 4]) {
    mejor = Math.min(mejor, optimizar({ ...prob, semilla, iteracionesMax: iteracionesPorDefecto(prob.paradas.length) * 5, tiempoLimiteMs: 60_000 }).costoTotal)
  }
  return mejor
}

// ─── Corrida ───────────────────────────────────────────────────────────────────────────────────

type Resumen = { camiones: number; horas: number[]; extraPagaH: number; costo: number; sinAsignar: number; ms: number; iteraciones: number; regresoAhorradoMin: number }
type ResumenReal = { horas: number[]; costo: number; extraPagaH: number; paradas: number[]; bultos: number[] }
type Escenario = { modeloReal: ResumenReal; dep: Resumen; ult: Resumen }
type Fila = {
  fecha: string
  motor: string
  paradas: number
  bultos: number
  sinUbicar: number
  real: { camiones: number; horas: number[]; extraPagaH: number; costo: number; estimada: boolean }
  sin: Escenario
  cal: Escenario
}

function resumir(s: SolucionRuteo): Resumen {
  const usadas = s.jornadas.filter((j) => j.paradas > 0)
  return {
    camiones: usadas.length,
    horas: usadas.map((j) => j.pagoMin / 60),
    extraPagaH: usadas.reduce((a, j) => a + j.extraPagaMin, 0) / 60,
    costo: s.costoTotal,
    sinAsignar: s.sinAsignar.length,
    ms: s.ms,
    iteraciones: s.iteraciones,
    regresoAhorradoMin: usadas.reduce((a, j) => a + j.regresoNoPagoMin, 0),
  }
}

function escenario(b: Base, dia: Dia, cal: Cal): Escenario {
  const mr = modeloDeLoReal(b, dia, cal)
  return {
    modeloReal: {
      horas: mr.planes.map((x) => x.plan.pagoMin / 60),
      costo: mr.planes.reduce((a, x) => a + x.plan.costo.total, 0),
      extraPagaH: mr.planes.reduce((a, x) => a + x.plan.extraPagaMin, 0) / 60,
      paradas: mr.planes.map((x) => x.plan.paradas),
      bultos: mr.planes.map((x) => x.plan.bultos),
    },
    dep: resumir(optimizado(b, dia, 'deposito', cal)),
    ult: resumir(optimizado(b, dia, 'ultima_entrega', cal)),
  }
}

/** Diferencias (real − modelo) por camión-día, en minutos. */
function diferencias(filas: Fila[], cual: 'sin' | 'cal'): { gap: number; paradas: number; bultos: number }[] {
  return filas.flatMap((f) =>
    f.real.horas.map((h, i) => ({ gap: h * 60 - f[cual].modeloReal.horas[i] * 60, paradas: f[cual].modeloReal.paradas[i], bultos: f[cual].modeloReal.bultos[i] })),
  )
}

/** Mínimos cuadrados (sin ordenada, coeficientes ≥ 0): gap ≈ a·paradas + b·bultos. */
function ajustar(ps: { gap: number; paradas: number; bultos: number }[]): Cal {
  let ss = 0
  let sb = 0
  let bb = 0
  let gs = 0
  let gb = 0
  for (const p of ps) {
    ss += p.paradas ** 2
    sb += p.paradas * p.bultos
    bb += p.bultos ** 2
    gs += p.gap * p.paradas
    gb += p.gap * p.bultos
  }
  const det = ss * bb - sb * sb
  let a = (gs * bb - gb * sb) / det
  let k = (ss * gb - sb * gs) / det
  if (a < 0) {
    a = 0
    k = Math.max(0, gb / bb)
  } else if (k < 0) {
    k = 0
    a = Math.max(0, gs / ss)
  }
  return { porParada: Math.round(a * 10) / 10, porBulto: Math.round(k * 100) / 100 }
}

const pesos = (n: number) => '$ ' + Math.round(n).toLocaleString('es-AR')
const miles = (n: number) => `$${Math.round(n / 1000).toLocaleString('es-AR')}k`
const h1 = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })
const pct = (a: number, b: number) => (b ? `${Math.round(((b - a) / b) * 100)} %` : '–')
const horasTxt = (hs: number[]) => hs.map((h) => hhmm(h * 60)).join(' · ')
const afuera = (x: Resumen) => (x.sinAsignar ? ` · **${x.sinAsignar} sin asignar**` : '')
const mejorRegla = (e: Escenario) => (e.ult.costo < e.dep.costo ? e.ult : e.dep)

function robustezTxt(rs: { fecha: string; finModo: string; base: number; mejor: number }[]): string {
  const peor = rs.reduce((a, r) => ((r.base - r.mejor) / r.mejor > (a.base - a.mejor) / a.mejor ? r : a), rs[0])
  const total = rs.reduce((a, r) => a + r.base - r.mejor, 0)
  if (!peor || total < 1) return 'Con 3 semillas más y 5 veces las iteraciones no se encontró nada mejor en ningún día: la corrida por defecto ya da lo mejor que encuentra el algoritmo.'
  const iguales = rs.filter((r) => r.base - r.mejor < 1).length
  return `Con 3 semillas más y 5 veces las iteraciones, ${iguales} de ${rs.length} corridas no mejoran; la que más mejora es el ${peor.fecha} (${peor.finModo === 'deposito' ? 'fin en el depósito' : 'fin en la última entrega'}): ${pct(peor.mejor, peor.base)} (${pesos(peor.base - peor.mejor)}). O sea que el ahorro de arriba es, si algo, un piso.`
}

async function main() {
  const t0 = Date.now()
  const { dias, excluidas } = await armarDias()
  console.log(`${dias.length} días de reparto, ${excluidas.length} citaciones afuera`)
  const bases = new Map<string, Base>()
  const filas: Fila[] = []
  for (const dia of dias) {
    const b = await baseDelDia(dia)
    bases.set(dia.fecha, b)
    const real = dia.citaciones.map((c) => ({ c, extra: extraPagadaReal(c) }))
    const sin = escenario(b, dia, SIN_CALIBRAR)
    filas.push({
      fecha: dia.fecha,
      motor: b.motor,
      paradas: new Set(dia.visitas.map((v) => claveNodo(v.punto))).size,
      bultos: dia.visitas.reduce((a, v) => a + v.bultos + v.bultosRetiro, 0),
      sinUbicar: dia.sinUbicar.length,
      real: {
        camiones: dia.citaciones.length,
        horas: dia.citaciones.map((c) => (c.hour_arrival ?? 0) - c.hour_citation),
        extraPagaH: real.reduce((a, r) => a + r.extra.pesos / ((r.c.amount_service ?? 1) * (P.pctHoraExtra / 100)), 0),
        costo: real.reduce((a, r) => a + (r.c.amount_service ?? 0) + r.extra.pesos, 0),
        estimada: real.some((r) => r.extra.estimada),
      },
      sin,
      cal: sin,
    })
  }
  // Calibración: dos parámetros del modelo (atención de más por parada y carga por bulto) para que
  // las rutas reales, armadas en el modelo, tarden lo que tardaron.
  const cal = ajustar(diferencias(filas, 'sin'))
  console.log(`Calibración: +${cal.porParada} min por parada y ${cal.porBulto} min de carga por bulto`)
  for (const dia of dias) {
    const fila = filas.find((f) => f.fecha === dia.fecha)!
    fila.cal = escenario(bases.get(dia.fecha)!, dia, cal)
    const e = fila.cal
    console.log(`${dia.fecha}: real ${pesos(fila.real.costo)} · rutas reales ${pesos(e.modeloReal.costo)} · depósito ${pesos(e.dep.costo)} · última entrega ${pesos(e.ult.costo)}`)
  }
  // Robustez: lo mismo, con más búsqueda.
  const robustez: { fecha: string; finModo: string; base: number; mejor: number }[] = []
  for (const dia of dias) {
    const fila = filas.find((f) => f.fecha === dia.fecha)!
    for (const finModo of ['deposito', 'ultima_entrega'] as const) {
      const base = finModo === 'deposito' ? fila.cal.dep.costo : fila.cal.ult.costo
      const mejor = Math.min(base, mejorConMasTiempo(problemaOptimizado(bases.get(dia.fecha)!, dia, finModo, cal)))
      robustez.push({ fecha: dia.fecha, finModo, base, mejor })
    }
  }
  console.log(`Robustez: la corrida por defecto queda a ${(Math.max(...robustez.map((r) => (r.base - r.mejor) / r.mejor)) * 100).toFixed(1)} % como mucho`)
  escribir(filas, excluidas, dias, cal, robustez)
  console.log(`Listo: ${path.relative(process.cwd(), SALIDA)} (${Math.round((Date.now() - t0) / 1000)} s)`)
}

function escribir(filas: Fila[], excluidas: { c: Citacion; motivo: string }[], dias: Dia[], cal: Cal, robustez: { fecha: string; finModo: string; base: number; mejor: number }[]) {
  const n = filas.length
  const suma = (f: (x: Fila) => number) => filas.reduce((a, x) => a + f(x), 0)
  const totales = (cual: 'sin' | 'cal') => {
    const e = (x: Fila) => x[cual]
    return {
      mr: suma((f) => e(f).modeloReal.costo),
      mrExtra: suma((f) => e(f).modeloReal.extraPagaH),
      mrHoras: suma((f) => e(f).modeloReal.horas.reduce((a, h) => a + h, 0)),
      dep: suma((f) => e(f).dep.costo),
      depCam: suma((f) => e(f).dep.camiones),
      depExtra: suma((f) => e(f).dep.extraPagaH),
      depHoras: suma((f) => e(f).dep.horas.reduce((a, h) => a + h, 0)),
      ult: suma((f) => e(f).ult.costo),
      ultCam: suma((f) => e(f).ult.camiones),
      ultExtra: suma((f) => e(f).ult.extraPagaH),
      ultHoras: suma((f) => e(f).ult.horas.reduce((a, h) => a + h, 0)),
      ultRegreso: suma((f) => e(f).ult.regresoAhorradoMin),
      mej: suma((f) => mejorRegla(e(f)).costo),
      mejCam: suma((f) => mejorRegla(e(f)).camiones),
      mejExtra: suma((f) => mejorRegla(e(f)).extraPagaH),
      mejHoras: suma((f) => mejorRegla(e(f)).horas.reduce((a, h) => a + h, 0)),
      diasUlt: filas.filter((f) => e(f).ult.costo < e(f).dep.costo).length,
      sinAsignar: suma((f) => e(f).dep.sinAsignar + e(f).ult.sinAsignar),
    }
  }
  const real = { costo: suma((f) => f.real.costo), cam: suma((f) => f.real.camiones), extra: suma((f) => f.real.extraPagaH), horas: suma((f) => f.real.horas.reduce((a, h) => a + h, 0)) }
  const T = totales('cal')
  const S = totales('sin')
  const difSin = diferencias(filas, 'sin')
  const difCal = diferencias(filas, 'cal')
  const media = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)
  const sesgoSin = media(difSin.map((d) => d.gap))
  const errorSin = media(difSin.map((d) => Math.abs(d.gap)))
  const sesgoCal = media(difCal.map((d) => d.gap))
  const errorCal = media(difCal.map((d) => Math.abs(d.gap)))
  const motores = [...new Set(filas.map((f) => f.motor))]
  const estimadas = filas.filter((f) => f.real.estimada).length
  const ms = filas.flatMap((f) => [f.sin.dep, f.sin.ult, f.cal.dep, f.cal.ult].map((x) => x.ms))
  const its = filas.flatMap((f) => [f.cal.dep, f.cal.ult].map((x) => x.iteraciones))
  const lineas: string[] = []
  const w = (x = '') => lineas.push(x)

  w('# Benchmark del optimizador contra lo que pasó')
  w()
  w(`> Generado por \`scripts/benchmark-rutas.ts\` (\`npx tsx scripts/benchmark-rutas.ts\`) con la foto de Producción de Odoo y los destinos geocodificados: ${n} días de reparto entre el ${filas[0]?.fecha} y el ${filas.at(-1)?.fecha}, ${real.cam} camiones-día. Matriz de tiempos: ${motores.join(' + ')}. Todo con el modelo de costos de \`evaluarJornada\`.`)
  w()
  w('## En pocas palabras')
  w()
  w(`- **Lo que pasó**: ${real.cam} camiones-día, ${h1(real.extra)} h extra pagadas, **${pesos(real.costo)}** (${pesos(real.costo / n)} por día).`)
  w(`- **El modelo, calibrado con esas horas**, arma las mismas rutas en ${h1(T.mrHoras)} h contra ${h1(real.horas)} h reales (error medio por camión: ${Math.round(errorCal)} min). Con esa vara, las rutas que se hicieron cuestan ${pesos(T.mr)}.`)
  w(`- **Rutear todo el día junto** (misma regla de hoy, fin en el depósito): ${T.depCam} camiones-día y ${h1(T.depExtra)} h extra: **${pesos(T.dep)}, ${pct(T.dep, T.mr)} menos que las mismas rutas en el modelo** (${pesos((T.mr - T.dep) / n)} por día). Es el ahorro que se puede atribuir al ruteo, con el mismo modelo de los dos lados.`)
  w(
    `- **Liberar en la última entrega todos los días**: ${h1(T.ultExtra)} h extra y ${h1(T.ultRegreso / 60)} h de regreso que no se pagan, pero ${T.ultCam} Uber de ${pesos(P.costoRegresoOperario)}: **${pesos(T.ult)}** (${T.ult <= T.dep ? `${pesos(T.dep - T.ult)} menos` : `${pesos(T.ult - T.dep)} más`} que con fin en el depósito). El depósito está cerca de los expresos y el regreso es corto (${Math.round(T.ultRegreso / Math.max(1, T.ultCam))} min por camión en promedio): sólo conviene el día que ahorra una hora extra entera.`,
  )
  w(`- **Eligiendo cada día la regla que conviene** (la nueva en ${T.diasUlt} de ${n} días): **${pesos(T.mej)}**, ${pct(T.mej, T.mr)} menos que las rutas reales en el modelo y **${pct(T.mej, real.costo)} menos que lo que se pagó** (${pesos((real.costo - T.mej) / n)} por día).`)
  w()
  w('**Ojo con lo que no sabemos** (detalle abajo): el punto del depósito es el de su calle (falta ajustarlo al portón), la capacidad por vuelta es un supuesto, no hay ventanas horarias reales, no sabemos en qué orden se entregó y el modelo, aun calibrado, erra bastante camión por camión. Tomalo como orden de magnitud, no como promesa.')
  w()
  w('## Total (modelo calibrado)')
  w()
  w('| | Camiones-día | Horas pagas | Extra pagada | Costo | Contra las rutas reales en el modelo | Contra lo pagado |')
  w('|---|---:|---:|---:|---:|---:|---:|')
  w(`| **Lo que pasó** (Odoo) | ${real.cam} | ${h1(real.horas)} h | ${h1(real.extra)} h | ${pesos(real.costo)} | | |`)
  w(`| Las mismas rutas, en el modelo | ${real.cam} | ${h1(T.mrHoras)} h | ${h1(T.mrExtra)} h | ${pesos(T.mr)} | | ${pct(T.mr, real.costo)} |`)
  w(`| **Optimizado, fin en el depósito** | ${T.depCam} | ${h1(T.depHoras)} h | ${h1(T.depExtra)} h | ${pesos(T.dep)} | ${pct(T.dep, T.mr)} | ${pct(T.dep, real.costo)} |`)
  w(`| Optimizado, fin en la última entrega | ${T.ultCam} | ${h1(T.ultHoras)} h | ${h1(T.ultExtra)} h | ${pesos(T.ult)} | ${pct(T.ult, T.mr)} | ${pct(T.ult, real.costo)} |`)
  w(`| **Optimizado, la regla que conviene cada día** | ${T.mejCam} | ${h1(T.mejHoras)} h | ${h1(T.mejExtra)} h | ${pesos(T.mej)} | ${pct(T.mej, T.mr)} | ${pct(T.mej, real.costo)} |`)
  w()
  w(`Sin calibrar (los parámetros por defecto del TMS, que se quedan cortos) los números son más optimistas: las mismas rutas ${pesos(S.mr)}, optimizado con fin en el depósito ${pesos(S.dep)} (${pct(S.dep, S.mr)}), con la regla que conviene ${pesos(S.mej)} (${pct(S.mej, S.mr)}; ${pct(S.mej, real.costo)} contra lo pagado).`)
  w()
  w('## Día por día (modelo calibrado)')
  w()
  w('Camiones · horas de cada uno (de la citación a que se libera; lo real, a que volvió al depósito) · extra pagada · costo.')
  w()
  w('| Día | Paradas · bultos | Lo que pasó | Las mismas rutas, en el modelo | Optimizado, fin en el depósito | Optimizado, fin en la última entrega | Ahorro (mejor regla) contra las rutas en el modelo |')
  w('|---|---|---|---|---|---|---:|')
  for (const f of filas) {
    const e = f.cal
    w(
      `| ${f.fecha} | ${f.paradas} · ${Math.round(f.bultos)} | ${f.real.camiones} · ${horasTxt(f.real.horas)} · ${h1(f.real.extraPagaH)} h · ${miles(f.real.costo)} | ${horasTxt(e.modeloReal.horas)} · ${h1(e.modeloReal.extraPagaH)} h · ${miles(e.modeloReal.costo)} | ${e.dep.camiones} · ${horasTxt(e.dep.horas)} · ${h1(e.dep.extraPagaH)} h · ${miles(e.dep.costo)}${afuera(e.dep)} | ${e.ult.camiones} · ${horasTxt(e.ult.horas)} · ${h1(e.ult.extraPagaH)} h · ${miles(e.ult.costo)}${afuera(e.ult)} | ${pct(mejorRegla(e).costo, e.modeloReal.costo)} |`,
    )
  }
  w()
  w('## Qué tan bien reproduce el modelo lo que pasó (calibración)')
  w()
  w(
    `Cada camión real se armó en el modelo (mismas paradas, misma vuelta; dentro de cada vuelta, el mejor orden, porque Odoo no guarda el real) con fin en el depósito, y se comparó con la hora real de regreso. **Con los parámetros por defecto el modelo ${sesgoSin >= 0 ? 'se queda corto' : 'se pasa'}: ${Math.abs(Math.round(sesgoSin))} min por camión en promedio** (error medio ${Math.round(errorSin)} min). Lo que más falta es en los días con muchos bultos y pocas paradas: la carga no tarda ${P.cargaMin} min fijos por vuelta, crece con los bultos.`,
  )
  w()
  w(
    `Calibración (mínimos cuadrados sobre los ${real.cam} camiones-día, dos parámetros que ya existen en Configuración): **+${h1(cal.porParada)} min de atención por parada** y **${cal.porBulto.toLocaleString('es-AR')} min de carga por bulto** (\`cargaMinPorBulto\`, hoy en ${P.cargaMinPorBulto}). Calibrado queda con sesgo ${Math.round(sesgoCal)} min y error medio ${Math.round(errorCal)} min por camión: en promedio anda, camión por camión erra bastante (hay cosas que el modelo no ve: fila en los expresos, almuerzo, papeles, desvíos, un camión más lento que un auto).`,
  )
  w()
  w('| Día | Horas reales | Modelo por defecto | Modelo calibrado |')
  w('|---|---|---|---|')
  for (const f of filas) w(`| ${f.fecha} | ${horasTxt(f.real.horas)} | ${horasTxt(f.sin.modeloReal.horas)} | ${horasTxt(f.cal.modeloReal.horas)} |`)
  w()
  w('## Supuestos')
  w()
  w(`- **Días**: citaciones de *Pedidos generales* con costo de servicio cargado, al menos dos destinos y que no sean un recorrido de retiros. El día es la fecha de la citación.`)
  w(`- **Afuera** (${excluidas.length} citaciones):`)
  for (const e of excluidas) w(`  - ${e.c.name} (${e.c.date}): ${e.motivo}.`)
  w(
    `- **Lo que pasó**: horas de \`hour_citation\` a \`hour_arrival\` (regreso al depósito). Extra pagada: \`amount_extra_hours\` cuando está; ${estimadas ? `en ${estimadas} días (antes del 30/9) Odoo no tiene el importe y se estima` : 'se estima'} con la regla que se ve pagada: hora cercana con mínimo una hora apenas pasa (el 30/9 se pagó 1 h por 10 min de extra; el parámetro por defecto del TMS da 10 min de gracia, más generoso que lo que se pagó). \`extra_hours\` de CT/00028 dice 36 (error de carga): se usa la hora de llegada. Peajes no entran (no hay importes).`,
  )
  const puntos = new Map<string, Punto>()
  for (const d of dias) for (const v of d.visitas) puntos.set(claveNodo(v.punto), v.punto)
  const cuenta = (p: Precision) => [...puntos.values()].filter((x) => x.precision === p).length
  const corregidos = new Map(correcciones.map((c) => [c.texto, c]))
  const sinUbicar = suma((f) => f.sinUbicar)
  w(
    `- **Paradas**: los renglones de las hojas de ruta (entregas y algunos retiros) agrupados por punto. ${sinUbicar ? `${sinUbicar} renglones no se pudieron ubicar y quedan afuera de los dos lados de la comparación.` : 'Se ubicaron todos los renglones.'} Si un punto tiene más bultos que una vuelta, se parte en varias paradas. Los retiros ocupan lugar como una entrega; el optimizador todavía no sabe que una vuelta con retiros tiene que volver al depósito.`,
  )
  w(
    `- **Ubicación** de los ${puntos.size} puntos: ${cuenta('exacta')} por calle y altura, ${cuenta('calle')} aproximados, ${cuenta('localidad')} sólo por localidad. Primero el destino geocodificado del remito; si el renglón no tiene remito TMS, un destino conocido con la misma calle, altura y localidad; si no, Georef, Nominatim y el centro de la localidad. Cada punto se valida contra lo que dice el texto (un barrio porteño tiene que caer en CABA; el resto, en el AMBA a menos de 90 km del depósito).${corregidos.size ? ` El archivo de destinos tiene ${corregidos.size} ubicaciones imposibles (${[...corregidos.values()].map((c) => `${c.texto.split(',')[0]}: a ${Math.round(metrosEntre(DEPOSITO, c.antes) / 1000)} km${c.despues ? '' : ', sin corregir'}`).join('; ')}), corregidas acá: **hay que corregirlas en Destinos**.` : ''}`,
  )
  w(
    `- **Atención** por parada: \`atencionEstimada\` de los parámetros (${P.atencionBaseMin} min + ${P.atencionPorBultoMin.toLocaleString('es-AR')} min por bulto; ${P.atencionExpresoMin} min de base en los expresos, detectados como al sincronizar), más lo calibrado.`,
  )
  w(
    `- **Camiones**: los mismos que se citaron ese día (mismo servicio y hora de citación) más uno de reserva, ninguno citado de antemano: el optimizador decide cuántos usa. Capacidad **${CAPACIDAD} bultos por vuelta** (el máximo que se vio en una vuelta; Odoo no tiene capacidades), hasta ${VUELTAS_MAX} vueltas, ${P.cargaMin} min de carga por vuelta (+ lo calibrado por bulto), 8 h pagas, extra hasta ${EXTRA_MAX / 60} h al ${P.pctHoraExtra} % del servicio la hora. Con la regla nueva, ${pesos(P.costoRegresoOperario)} de Uber por camión.`,
  )
  w(`- **Depósito**: el sembrado en \`server/server.ts\` (${DEPOSITO.lat}, ${DEPOSITO.lng}): Carlos Pellegrini 1101, Dock Sud, con el punto de la calle en OpenStreetMap (Georef no tiene esa numeración). Unos cientos de metros de diferencia casi no mueven los tiempos.`)
  w(`- **Mapa**: ${motores.includes('osrm') ? 'OSRM público (calle libre, auto)' : 'estimación por distancia'} con el tráfico por franja de los parámetros (×1,45 a la mañana, ×1,3 al mediodía, ×1,5 a la tarde).`)
  w('- **Sin ventanas horarias**: no las conocemos. Si los expresos reciben sólo en ciertos horarios, el ahorro baja.')
  w('- **Orden real**: Odoo no guarda en qué orden se entregó; las rutas reales en el modelo usan el mejor orden posible de cada vuelta, o sea que lo real "en el modelo" ya sale favorecido: el ahorro de rutear es, si algo, conservador.')
  w(
    `- **Optimizador**: semilla 1, iteraciones por defecto (${Math.min(...its)}–${Math.max(...its)} por día), ${Math.round(media(ms))} ms por corrida en promedio (máximo ${Math.max(...ms)} ms). ${robustezTxt(robustez)} ${T.sinAsignar + S.sinAsignar ? `**Quedaron ${T.sinAsignar + S.sinAsignar} paradas sin asignar entre todas las corridas: revisar.**` : 'Todas las paradas quedaron asignadas en todas las corridas.'}`,
  )
  w()
  w('## Qué tan confiable es')
  w()
  w('- **El orden de magnitud, sí**: rutear todo el día junto (hoy cada camión sale con lo suyo, varios días vuelven a cargar con camiones a medio llenar) baja camiones y horas extra aun con las horas calibradas a lo real y con las rutas reales favorecidas por el mejor orden.')
  w('- **El número exacto, no**: hay ubicaciones aproximadas, la capacidad es un supuesto, no hay ventanas ni orden real, y el modelo erra mucho camión por camión. Con 12 días, un día raro pesa.')
  w('- **La regla de la última entrega** depende de dónde esté el depósito y de cuánto cueste el regreso del operario: con estos supuestos conviene decidirla por día (o por camión), no siempre.')
  w('- **Para mejorarlo**: confirmar el depósito y la capacidad de cada camión, corregir los destinos mal ubicados, cargar las ventanas de los expresos que las tengan, y volver a correr esto con las llegadas reales del GPS de la app del chofer para calibrar tráfico, carga y atención por destino.')
  w()
  fs.mkdirSync(path.dirname(SALIDA), { recursive: true })
  fs.writeFileSync(SALIDA, lineas.join('\n'))
  fs.writeFileSync(path.resolve('data/benchmark.json'), JSON.stringify({ cal, filas }, null, 1))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
