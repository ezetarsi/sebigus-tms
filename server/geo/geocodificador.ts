/**
 * Dirección → punto. Primero el caché (tabla geocache), después Georef (API del Estado argentino,
 * gratis, muy buena con calles de AMBA), después Nominatim (OpenStreetMap, 1 consulta por segundo).
 * El pin manual del analista no pasa por acá: se guarda directo en el destino y manda siempre.
 *
 * Cómo se busca (ver direcciones.ts para cómo se lee la dirección):
 *  1. La zona: CABA (y su comuna si nombra un barrio), el partido del conurbano, o la localidad
 *     buscada en Georef. El CP manda sobre "Provincia de Buenos Aires"; la localidad manda sobre el
 *     CP ("JUAN MANUEL DE ROSAS 5158, 1174, SAN JUSTO" es La Matanza, no CABA).
 *  2. La calle, de la forma más fiel a la más suelta: sin "Av."/"Calle C.", sin títulos ("Int.",
 *     "Tte. Gral."), sin iniciales, y por último sólo el apellido. Lo que devuelve Georef tiene que
 *     ser esa calle (mismaCalle): "GRL PIRAN" por "Gral. José María Pirán" sí; otra calle que sólo
 *     comparte una palabra ("1ro de Mayo" por "25 de Mayo", "Martín Fierro" por "San Martín") nunca.
 *     Si ninguna se llama como la pedida y hay más de una calle que la contiene ("PERON": "PRESIDENTE
 *     PERON" y "EVA PERON"), no se elige: queda dudosa con las dos.
 *  3. Dudas: sin altura (sólo la calle), adivinando la zona, entre varias calles, fuera del AMBA. Lo
 *     adivinado nunca sale como seguro: las dudosas las revisa una persona en Destinos.
 */
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { geocache } from '../db/schema'
import type { Logger } from '../log'
import { ABREVIATURAS, enCifras, partirDireccion as partir, plano, PROVINCIAS, TITULOS, variantesCalle, type DireccionPartida } from './direcciones'
import type { CandidatoGeo, DireccionGeo, Geocodificador, LatLng, PrecisionGeo, ResultadoGeo } from './tipos'
import { metrosEntre } from './motores'

/** Un lugar posible y cómo lo llama el proveedor. */
type Alternativa = LatLng & { normalizada?: string }

/**
 * Lo que devuelve un proveedor: además, los otros lugares posibles (para la segunda opinión) y si la
 * duda es entre calles distintas (entonces Nominatim no la resuelve: también busca por el nombre corto).
 */
type ResultadoInterno = ResultadoGeo & { alternativas?: Alternativa[]; entreCalles?: boolean }

export { plano } from './direcciones'

/** Versión de las reglas: un resultado del caché de otra versión se vuelve a calcular. */
export const VERSION_GEO = 4

/** Lo que entendemos de una dirección de Odoo (lo usa la sincronización para el destino). */
export type { DireccionPartida } from './direcciones'

/** "Av. Crovara 101, 1766, La Tablada" → { calle: 'CROVARA 101', cp: '1766', localidad: 'LA TABLADA', … }. */
export function partirDireccion(texto: string): DireccionPartida {
  return partir(texto)
}

/** Clave del caché: minúsculas, sin acentos, sin espacios dobles. */
export function normalizarClave(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ ,.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * AMBA ampliado: fuera de esto, un resultado es sospechoso para un reparto. Al norte llega hasta
 * Campana y Zárate (-33.90, como el recorte del mapa vial de OSRM: scripts/osrm/actualizar.sh), que
 * son partidos del AMBA (PARTIDOS_AMBA).
 */
export function dentroDeAmba(lat: number, lng: number): boolean {
  return lat > -35.4 && lat < -33.9 && lng > -59.3 && lng < -57.8
}

const NOMBRE_PROVINCIA: Record<string, string> = { '02': 'Ciudad Autónoma de Buenos Aires', '06': 'Buenos Aires' }
for (const [nombre, id] of Object.entries(PROVINCIAS)) NOMBRE_PROVINCIA[id] ??= nombre.toLowerCase().replace(/\b\w/g, (l) => l.toUpperCase())

/** Dónde buscar: provincia y, si se sabe, partido o comuna. */
export type Zona = {
  provincia: string
  departamento?: string
  /** Para los mensajes: "La Matanza", "CABA". */
  etiqueta: string
  /** Se adivinó (la dirección no lo dice). */
  adivinada?: boolean
}

type GeorefDireccion = {
  ubicacion_lat: number | null
  ubicacion_lon: number | null
  nomenclatura: string
  altura_valor: number | null
  calle_nombre: string | null
  calle_cruce_1_nombre?: string | null
  departamento_nombre: string | null
  provincia_id: string | null
  provincia_nombre: string | null
}

type GeorefLocalidad = { nombre: string; provincia_id: string; departamento_nombre: string | null }

export type NominatimLugar = {
  lat: string
  lon: string
  display_name: string
  addresstype?: string
  type?: string
  class?: string
  category?: string
  /** Con addressdetails=1: la calle y la altura que encontró. */
  address?: { road?: string; pedestrian?: string; house_number?: string }
}

/** Distancia de edición (para tolerar IRIGOYEN/YRIGOYEN). */
function lev(x: string, y: string): number {
  const d = Array.from({ length: x.length + 1 }, (_, i) => [i, ...new Array<number>(y.length).fill(0)])
  for (let j = 1; j <= y.length; j++) d[0][j] = j
  for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1))
  return d[x.length][y.length]
}

/** Cómo suena (para que IRIGOYEN = YRIGOYEN o BALINA = VALINA, pero PARACAS ≠ CARACAS). */
function fonetico(x: string): string {
  return x
    .replace(/H/g, '')
    .replace(/Y/g, 'I')
    .replace(/V/g, 'B')
    .replace(/Z/g, 'S')
    .replace(/C([EI])/g, 'S$1')
    .replace(/QU/g, 'K')
    .replace(/C/g, 'K')
    .replace(/LL/g, 'I')
    .replace(/(.)\1/g, '$1')
}

/** Dos palabras son la misma: iguales, una abrevia a la otra (INT/INTENDENTE) o suenan igual. */
function mismaPalabra(x: string, y: string): boolean {
  if (x === y) return true
  if (/^\d+$/.test(x) || /^\d+$/.test(y)) return false
  if (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x))) return true
  return x.length >= 4 && fonetico(x) === fonetico(y)
}

/** Parecido entre dos nombres de lugar (0..1, por palabras). */
function parecido(a: string, b: string): number {
  const ta = plano(a).split(' ').filter((x) => x.length > 1)
  const tb = plano(b).split(' ').filter((x) => x.length > 1)
  if (!ta.length || !tb.length) return 0
  const hechas = ta.filter((x) => tb.some((y) => x === y || (x.length > 4 && (fonetico(x) === fonetico(y) || (x.length > 7 && lev(x, y) <= 1))))).length
  return hechas / Math.max(ta.length, tb.length)
}

const IGNORAR = new Set(['AV', 'CALLE', 'PJE', 'DIAG', 'BV', 'DE', 'DEL', 'LA', 'LOS', 'LAS', 'EL'])
const TIPOS_VIA = new Set(['AV', 'CALLE', 'PJE', 'DIAG', 'BV'])

/**
 * Las palabras de un nombre de calle para compararlo: sin lo que va entre paréntesis ("OSCAR BONAVENA
 * (EX ELIA)"), el tipo de vía ni los artículos, y con las abreviaturas enteras ("STA" → "SANTA").
 * Los números, en cifras ("1RO DE MAYO", "PRIMERO DE MAYO" → "1 DE MAYO"; "NUEVE DE JULIO" → "9 DE
 * JULIO"). `propias` además sin el código que Georef antepone a algunas ("947 1RO DE MAYO", "CALLE
 * 54 MITRE"); un número seguido de "DE" no es código, es el nombre ("25 DE MAYO").
 */
function palabrasDeCalle(nombre: string): { todas: string[]; propias: string[] } {
  let t = enCifras(plano(nombre.replace(/\([^)]*\)/g, ' ')).split(' ').filter(Boolean))
  while (t.length > 1 && TIPOS_VIA.has(t[0])) t = t.slice(1)
  const codigo = t.length > 1 && /^\d+$/.test(t[0]) && t[1] !== 'DE' && t[1] !== 'DEL'
  const utiles = (xs: string[]) => xs.filter((x) => !IGNORAR.has(x)).map((x) => ABREVIATURAS[x] ?? x)
  return { todas: utiles(t), propias: utiles(codigo ? t.slice(1) : t) }
}

/** Dos palabras de un nombre coinciden: la misma, o una es la inicial de la otra ("D" = "DOMINGO"). */
function coincide(x: string, y: string): boolean {
  if (mismaPalabra(x, y)) return true
  const inicial = (a: string, b: string) => a.length === 1 && /[A-Z]/.test(a) && b.startsWith(a)
  return inicial(x, y) || inicial(y, x)
}

const todasEn = (as: string[], bs: string[]) => as.every((a) => bs.some((b) => coincide(a, b)))
const numeros = (xs: string[]) => xs.filter((x) => /\d/.test(x))

/** "BRIG JUAN M DE ROSAS RUTA NAC 3": la ruta que Georef le agrega al nombre es aparte (también sin ella). */
function sinRuta(xs: string[]): string[] | null {
  const i = xs.indexOf('RUTA')
  if (i <= 0) return null
  const resto = xs.slice(i + 1)
  return resto.length <= 2 && resto.some((x) => /^\d+$/.test(x)) ? xs.slice(0, i) : null
}

function mismaCalleCon(o: string[], g: { todas: string[]; propias: string[] }): boolean {
  if (!g.propias.length) return false
  if (!todasEn(numeros(o), g.todas) || !todasEn(numeros(g.propias), o)) return false
  const sinTitulos = g.propias.filter((x) => !TITULOS.has(x))
  return (sinTitulos.length > 0 && todasEn(sinTitulos, o)) || todasEn(o, g.todas)
}

/**
 * ¿La calle que encontró Georef es la que dice la dirección, o es otra que comparte una palabra?
 * Es la misma si el nombre de Georef está contenido en el pedido (Georef lo tiene más corto: "GRL
 * PIRAN" por "GRAL JOSE MARIA PIRAN", "H YRIGOYEN" por "HIPOLITO IRIGOYEN") o el pedido está
 * contenido en el de Georef, títulos incluidos ("DOCTOR PEDRO BALINA" en "DR PEDRO LUIS BALINA").
 * Los números tienen que estar en los dos: "25 DE MAYO" no es "1RO DE MAYO" ni "AV DE MAYO"; "SAN
 * MARTIN" no es "MARTIN FIERRO" ni "PRESIDENTE PERON" es "EVA PERON".
 */
export function mismaCalle(buscada: string, encontrada: string): boolean {
  const o = palabrasDeCalle(buscada).todas
  if (!o.length) return true
  const g = palabrasDeCalle(encontrada)
  if (mismaCalleCon(o, g)) return true
  const todas = sinRuta(g.todas)
  const propias = sinRuta(g.propias)
  return !!todas && !!propias && mismaCalleCon(o, { todas, propias })
}

/**
 * ¿Georef la llama igual que la dirección? Las mismas palabras de los dos lados (con abreviaturas,
 * iniciales y números en cifras), sin el tipo de vía ni el código de Georef: "AV SAN MARTIN" es "SAN
 * MARTIN" y "947 1RO DE MAYO" es "1 DE MAYO"; "SAN MARTIN DE TOURS" o "PRESIDENTE PERON" (por "PERON")
 * la contienen, pero no son iguales.
 */
export function igualCalle(buscada: string, encontrada: string): boolean {
  const o = palabrasDeCalle(buscada).todas
  const g = palabrasDeCalle(encontrada).propias
  return o.length > 0 && g.length > 0 && todasEn(o, g) && todasEn(g, o)
}

/**
 * Qué tan bien el nombre de calle de Georef corresponde a lo buscado: cuántas palabras buscadas
 * aparecen (las de más restan un poco). null = no es esa calle (Georef a veces devuelve parecidas:
 * ROLON → COLON).
 */
function puntajeCalle(buscada: string, encontrada: string, suelta: boolean): number | null {
  const q = enCifras(plano(buscada).split(' ')).filter((x) => x && !IGNORAR.has(x))
  const c = enCifras(plano(encontrada).split(' ')).filter((x) => x && !IGNORAR.has(x))
  if (!q.length) return 0
  // También pegadas de a dos: "D ONOFRIO" = "DONOFRIO".
  const pegadas = c.slice(1).map((y, i) => c[i] + y)
  const hechas = q.filter((x) => c.some((y) => mismaPalabra(x, y)) || pegadas.includes(x)).length
  if (suelta ? hechas < q.length : hechas / q.length < 0.5) return null
  return hechas - 0.25 * Math.max(0, c.length - hechas)
}

export class GeocodificadorEncadenado implements Geocodificador {
  private colaNominatim: Promise<unknown> = Promise.resolve()
  private zonasCache = new Map<string, Zona[]>()

  constructor(
    private db: Db,
    private log: Logger,
    private opciones: { orden: string[]; nominatimEmail?: string; fetch?: typeof fetch; georefUrl?: string; nominatimUrl?: string; pausaNominatimMs?: number },
  ) {}

  private get f() {
    return this.opciones.fetch ?? fetch
  }
  private get georefUrl() {
    return this.opciones.georefUrl ?? 'https://apis.datos.gob.ar/georef/api'
  }

  async geocodificar(d: DireccionGeo, opciones: { sinCache?: boolean; estricto?: boolean } = {}): Promise<ResultadoGeo | null> {
    const clave = normalizarClave(d.texto)
    if (!clave) return null
    if (!opciones.sinCache) {
      const [hit] = await this.db.select().from(geocache).where(eq(geocache.clave, clave))
      const guardado = hit?.respuesta as (ResultadoGeo & { v?: number }) | null
      if (hit && hit.lat != null && hit.lng != null && guardado?.v === VERSION_GEO) {
        const { v: _v, ...r } = guardado
        return r
      }
      // Un "no encontrado" reciente también se cachea (24 h) para no martillar a los proveedores
      // (si es de estas reglas: con las nuevas quizás aparece).
      const versionNinguno = (hit?.respuesta as { v?: number } | null)?.v
      if (hit && hit.lat == null && hit.fuente === 'ninguno' && versionNinguno === VERSION_GEO && Date.now() - hit.creado.getTime() < 24 * 3600_000) return null
    }

    const p = partir(d.texto)
    if (!p.localidad && !p.partido && !p.esCaba && d.localidad && !/^[\d\s,.-]*$/.test(d.localidad)) p.localidad = plano(d.localidad)
    let r: ResultadoInterno | null = null
    let fallo = false
    for (const proveedor of this.opciones.orden) {
      try {
        if (proveedor === 'georef') r = await this.georef(p)
        else if (proveedor === 'nominatim') r = await this.nominatim(p)
      } catch (err) {
        fallo = true
        this.log.warn(`Geocodificación con ${proveedor} falló para "${d.texto}"`, (err as Error).message)
      }
      if (r && !r.dudosa) break
      // Dudó entre calles distintas ("PERON": la de Eva o la de Juan D.): Nominatim también adivinaría
      // con el mismo nombre corto ("PERON 2282, CABA" lo manda a Eva Perón y el CP dice Balvanera).
      if (r?.entreCalles) break
      // Georef dudó: Nominatim de segunda opinión. Si Georef sólo tenía la calle y Nominatim la casa,
      // gana Nominatim; si Georef dudaba entre varios lugares y Nominatim cae en uno, es ése.
      if (r?.dudosa && proveedor === 'georef' && this.opciones.orden.includes('nominatim')) {
        let n: ResultadoGeo | null = null
        try {
          n = await this.nominatim(p)
        } catch (err) {
          this.log.warn(`Geocodificación con nominatim falló para "${d.texto}"`, (err as Error).message)
        }
        if (n && !n.dudosa) {
          const confirmada = (r.alternativas ?? [r]).find((a) => metrosEntre(a, n) < 400)
          if (r.precision !== 'exacta') r = n
          else if (confirmada) r = { ...r, lat: confirmada.lat, lng: confirmada.lng, normalizada: confirmada.normalizada ?? r.normalizada, dudosa: false, motivo: (r.alternativas?.length ?? 0) > 1 ? 'Georef la encontraba en más de un lugar; Nominatim confirmó éste.' : 'Nominatim confirmó el punto de Georef.' }
        }
        break
      }
    }
    if (r) {
      delete r.alternativas
      delete r.entreCalles
    }
    if (r && !dentroDeAmba(r.lat, r.lng) && !r.dudosa) r = { ...r, dudosa: true, motivo: 'Queda fuera del AMBA: ¿es una entrega por expreso?' }
    if (fallo && opciones.estricto) throw new Error(`Un proveedor no respondió para "${d.texto}"`)
    if (r || !fallo) {
      const fuente = r?.fuente ?? 'ninguno'
      const respuesta = r ? { ...r, v: VERSION_GEO } : { v: VERSION_GEO }
      await this.db
        .insert(geocache)
        .values({ clave, lat: r?.lat ?? null, lng: r?.lng ?? null, fuente, precision: r?.precision ?? null, respuesta })
        .onConflictDoUpdate({ target: geocache.clave, set: { lat: r?.lat ?? null, lng: r?.lng ?? null, fuente, precision: r?.precision ?? null, respuesta, creado: new Date() } })
    }
    return r
  }

  // ───────────────────────────── Zonas ─────────────────────────────

  /** Las localidades de Georef que se llaman así (las del AMBA primero). */
  private async localidadesGeoref(nombre: string, provincia?: string | null): Promise<GeorefLocalidad[]> {
    const params = new URLSearchParams({ nombre, max: '10', aplanar: 'true', campos: 'nombre,provincia.id,departamento.nombre' })
    if (provincia) params.set('provincia', provincia)
    const r = await this.f(`${this.georefUrl}/localidades?${params}`, { signal: AbortSignal.timeout(15_000) })
    if (!r.ok) throw new Error(`Georef ${r.status}`)
    const j = (await r.json()) as { localidades?: GeorefLocalidad[] }
    return (j.localidades ?? []).filter((l) => parecido(nombre, l.nombre) >= 0.99 || parecido(l.nombre, nombre) >= 0.99)
  }

  async zonas(p: DireccionPartida): Promise<Zona[]> {
    if (p.esCaba) {
      const z: Zona[] = []
      if (p.comuna) z.push({ provincia: '02', departamento: `Comuna ${p.comuna}`, etiqueta: `CABA (Comuna ${p.comuna})` })
      z.push({ provincia: '02', etiqueta: 'CABA' })
      return z
    }
    if (p.partido) return [{ provincia: '06', departamento: p.partido, etiqueta: p.partido }]
    if (p.localidad) {
      const clave = `${p.localidad}|${p.provincia ?? ''}`
      const ya = this.zonasCache.get(clave)
      if (ya) return ya
      let encontradas = await this.localidadesGeoref(p.localidad, p.provincia ?? '06')
      if (!encontradas.length && !p.provincia) encontradas = await this.localidadesGeoref(p.localidad)
      const z: Zona[] = []
      for (const l of encontradas) {
        if (!l.departamento_nombre || z.some((x) => x.provincia === l.provincia_id && x.departamento === l.departamento_nombre)) continue
        z.push({ provincia: l.provincia_id, departamento: l.departamento_nombre, etiqueta: l.provincia_id === '06' || l.provincia_id === '02' ? l.departamento_nombre : `${l.departamento_nombre}, ${NOMBRE_PROVINCIA[l.provincia_id] ?? l.provincia_id}` })
      }
      if (z.length) {
        this.zonasCache.set(clave, z)
        return z
      }
    }
    if (p.provincia) return [{ provincia: p.provincia, etiqueta: NOMBRE_PROVINCIA[p.provincia] ?? p.provincia, adivinada: p.provincia === '06' }]
    // No dice nada: CABA o provincia. Si aparece en las dos, se duda.
    return [
      { provincia: '02', etiqueta: 'CABA', adivinada: true },
      { provincia: '06', etiqueta: 'provincia de Buenos Aires', adivinada: true },
    ]
  }

  // ───────────────────────────── Georef ─────────────────────────────

  private async direccionesGeoref(direccion: string, zona: Zona | null, max = 5): Promise<GeorefDireccion[]> {
    const params = new URLSearchParams({ direccion, max: String(max), aplanar: 'true', campos: 'completo' })
    if (zona?.provincia) params.set('provincia', zona.provincia)
    if (zona?.departamento) params.set('departamento', zona.departamento)
    const r = await this.f(`${this.georefUrl}/direcciones?${params}`, { signal: AbortSignal.timeout(15_000) })
    if (!r.ok) throw new Error(`Georef ${r.status}`)
    const j = (await r.json()) as { direcciones?: GeorefDireccion[] }
    return (j.direcciones ?? []).filter((g) => g.ubicacion_lat != null && g.ubicacion_lon != null)
  }

  /** Los textos que entiende Georef: "CALLE 1234", "CALLE entre A y B" (y si no, "CALLE y A", "CALLE y B"). */
  private consultas(variante: string, p: DireccionPartida): string[] {
    if (p.entre) {
      const [a, b] = p.entre
      return [b ? `${variante} entre ${a} y ${b}` : '', `${variante} y ${a}`, b ? `${variante} y ${b}` : ''].filter(Boolean)
    }
    return [p.altura != null ? `${variante} ${p.altura}` : variante]
  }

  private async georef(p: DireccionPartida): Promise<ResultadoInterno | null> {
    if (!p.nombreCalle) return null
    const zonas = await this.zonas(p)
    const variantes = variantesCalle(p.nombreCalle)
    /** `calles`: si ninguna se llama como la pedida, las distintas que la contienen (más de una = no se sabe cuál). */
    type Hallazgo = { g: GeorefDireccion; zona: Zona; varias: boolean; calles: string[]; puntaje: number; alternativas: Alternativa[] }
    const conAltura: Hallazgo[] = []

    // Con altura (o entre calles): por zona, de la variante más fiel a la más suelta. Sin altura no se
    // busca acá: Georef devuelve un tramo cualquiera de la calle y eso no es "exacta" (ver abajo).
    // Una calle que sólo comparte una palabra con la pedida no sirve (ver mismaCalle).
    for (const zona of p.altura != null || p.entre ? zonas : []) {
      for (const v of variantes) {
        let lista: GeorefDireccion[] = []
        for (const c of this.consultas(v.texto, p)) {
          lista = await this.direccionesGeoref(c, zona)
          if (lista.length) break
        }
        const buenos = p.altura != null && !p.entre ? lista.filter((g) => g.altura_valor != null) : lista
        const ordenados = buenos
          .filter((g) => mismaCalle(p.nombreCalle, g.calle_nombre ?? ''))
          .map((g) => ({ g, puntaje: puntajeCalle(v.texto, g.calle_nombre ?? '', v.suelta) }))
          .filter((o): o is { g: GeorefDireccion; puntaje: number } => o.puntaje != null)
          .sort((a, b) => b.puntaje - a.puntaje)
        if (!ordenados.length) continue
        // La que se llama como la pedida manda sobre las que sólo la contienen: "AV SAN MARTIN" y no
        // "SAN MARTIN DE TOURS" ni "R DE ESCALADA DE SAN MARTIN" (las tres tienen el 2900 en CABA).
        const iguales = ordenados.filter((o) => igualCalle(p.nombreCalle, o.g.calle_nombre ?? ''))
        const elegibles = iguales.length ? iguales : ordenados
        const mejor = elegibles[0]
        const lejos = (o: { g: GeorefDireccion }) => metrosEntre(punto(o.g), punto(mejor.g)) > 300
        // ¿La misma calle, igual de parecida, en otro lugar? Entonces no se sabe cuál es.
        // (Georef a veces repite el mismo punto o los dos lados de la calle: eso está a metros.)
        const parejos = elegibles.filter((o) => o.puntaje >= mejor.puntaje - 0.01)
        const varias = parejos.some(lejos)
        // Ninguna se llama como la pedida y otra calle que también la contiene está en otro lado
        // ("PERON 1200": "PRESIDENTE PERON" y "AV 125 EVA PERON"): elegir una sería adivinar.
        const otras = iguales.length ? [] : ordenados.filter(lejos)
        const calles = [...new Set([mejor, ...otras].map((o) => o.g.calle_nombre ?? ''))]
        const posibles = calles.length > 1 ? [mejor, ...otras] : parejos
        conAltura.push({ g: mejor.g, zona, varias, calles, puntaje: mejor.puntaje, alternativas: posibles.map((o) => ({ ...punto(o.g), normalizada: o.g.nomenclatura })) })
        break
      }
      // Con la zona dicha por la dirección alcanza el primero; si se adivinó, se prueban todas.
      if (conAltura.length && !zona.adivinada) break
    }

    if (conAltura.length) {
      const h = conAltura[0]
      const r = resultado(h.g, p.entre ? 'calle' : 'exacta')
      if (conAltura.length > 1 && metrosEntre(punto(conAltura[0].g), punto(conAltura[1].g)) > 500) {
        return {
          ...r,
          dudosa: true,
          motivo: `La dirección no dice la localidad y existe en ${conAltura.map((c) => c.zona.etiqueta).join(' y en ')}.`,
          alternativas: conAltura.flatMap((c) => c.alternativas),
        }
      }
      if (h.calles.length > 1) return { ...r, dudosa: true, entreCalles: true, motivo: `Hay más de una calle que puede ser "${p.nombreCalle}" (${h.calles.join(', ')}): confirmá cuál es.`, alternativas: h.alternativas }
      if (h.varias) return { ...r, dudosa: true, motivo: 'Georef la encuentra en más de un lugar: confirmá cuál es.', alternativas: h.alternativas }
      if (h.zona.adivinada && h.zona.provincia === '06') return { ...r, dudosa: true, motivo: 'La dirección no dice el partido.' }
      if (p.entre) return { ...r, dudosa: false, motivo: `Ubicada en la esquina (${h.g.nomenclatura}).` }
      return r
    }

    // Sin altura (o Georef no la tiene): al menos la calle (queda dudosa).
    for (const zona of zonas) {
      for (const v of variantes.filter((x) => !x.suelta)) {
        const lista = (await this.direccionesGeoref(v.texto, zona, 3)).filter((g) => mismaCalle(p.nombreCalle, g.calle_nombre ?? '') && puntajeCalle(v.texto, g.calle_nombre ?? '', false) != null)
        if (!lista.length) continue
        const g = lista[Math.floor(lista.length / 2)]
        return { ...resultado(g, 'calle'), dudosa: true, motivo: p.altura != null ? `Georef no tiene la altura ${p.altura}: sólo la calle.` : 'La dirección no tiene altura: sólo la calle.' }
      }
    }
    return null
  }

  // ───────────────────────────── Nominatim ─────────────────────────────

  private nominatimPedir(q: string, limite: number): Promise<NominatimLugar[]> {
    // Política de uso: 1 consulta por segundo, User-Agent identificable.
    const tarea = this.colaNominatim.then(async () => {
      await new Promise((ok) => setTimeout(ok, this.opciones.pausaNominatimMs ?? 1100))
      const params = new URLSearchParams({ q, format: 'jsonv2', limit: String(limite), countrycodes: 'ar', addressdetails: '1' })
      if (this.opciones.nominatimEmail) params.set('email', this.opciones.nominatimEmail)
      const r = await this.f(`${this.opciones.nominatimUrl ?? 'https://nominatim.openstreetmap.org'}/search?${params}`, {
        headers: { 'User-Agent': 'TMS-Sebigus/0.1 (tms.sebigus.com.ar)' },
        signal: AbortSignal.timeout(15_000),
      })
      if (!r.ok) throw new Error(`Nominatim ${r.status}`)
      return (await r.json()) as NominatimLugar[]
    })
    this.colaNominatim = tarea.catch(() => null)
    return tarea
  }

  /** "PRESIDENTE PERON 4408, José C. Paz, Buenos Aires, Argentina" */
  private textoNominatim(p: DireccionPartida, conAltura = true): string {
    const calle = p.entre ? `${p.nombreCalle} y ${p.entre[0]}` : conAltura && p.altura != null ? `${p.nombreCalle} ${p.altura}` : p.nombreCalle
    const lugar = p.esCaba ? 'Ciudad Autónoma de Buenos Aires' : [p.localidad, p.partido && plano(p.partido) !== p.localidad ? p.partido : null, p.provincia ? NOMBRE_PROVINCIA[p.provincia] : null].filter(Boolean).join(', ')
    return [calle, lugar, 'Argentina'].filter(Boolean).join(', ')
  }

  private async nominatim(p: DireccionPartida): Promise<ResultadoGeo | null> {
    if (!p.nombreCalle) return null
    const lista = await this.nominatimPedir(this.textoNominatim(p), 1)
    return lista[0] ? juzgarNominatim(p, lista[0]) : null
  }

  // ───────────────────────────── Búsqueda ─────────────────────────────

  /** Candidatos para un texto libre: lo que tipea el analista en Destinos para corregir un punto. */
  async buscar(q: string, max = 8): Promise<CandidatoGeo[]> {
    const p = partir(q)
    if (!p.nombreCalle) return []
    const salida: CandidatoGeo[] = []
    const agregar = (c: CandidatoGeo) => {
      if (salida.some((s) => metrosEntre(s, c) < 25)) return
      salida.push(c)
    }
    if (this.opciones.orden.includes('georef')) {
      try {
        // Las zonas también le preguntan a Georef (la localidad): si está caído, queda Nominatim.
        const zonas: (Zona | null)[] = p.esCaba || p.partido || p.localidad || p.provincia ? await this.zonas(p) : [{ provincia: '02', etiqueta: 'CABA' }, { provincia: '06', etiqueta: 'provincia de Buenos Aires' }, null]
        for (const zona of zonas) {
          for (const v of variantesCalle(p.nombreCalle)) {
            const lista = await this.direccionesGeoref(this.consultas(v.texto, p)[0], zona, 10)
            for (const g of lista) {
              agregar({
                lat: g.ubicacion_lat!,
                lng: g.ubicacion_lon!,
                etiqueta: g.nomenclatura,
                precision: g.altura_valor != null ? 'exacta' : 'calle',
                fuente: 'georef',
                departamento: g.departamento_nombre ?? undefined,
                provincia: g.provincia_nombre ?? undefined,
              })
            }
            if (lista.length) break
          }
          if (salida.length >= max) break
        }
      } catch (err) {
        this.log.warn(`Búsqueda en Georef falló para "${q}"`, (err as Error).message)
      }
    }
    if (salida.length < 3 && this.opciones.orden.includes('nominatim')) {
      try {
        for (const g of await this.nominatimPedir(this.textoNominatim(p), 5)) {
          const exacta = g.addresstype === 'building' || g.addresstype === 'house' || g.type === 'house'
          agregar({ lat: Number(g.lat), lng: Number(g.lon), etiqueta: g.display_name, precision: exacta ? 'exacta' : 'calle', fuente: 'nominatim' })
        }
      } catch (err) {
        this.log.warn(`Búsqueda en Nominatim falló para "${q}"`, (err as Error).message)
      }
    }
    // Primero los del AMBA y los que tienen altura.
    return salida
      .map((c, i) => ({ c, i, peso: (dentroDeAmba(c.lat, c.lng) ? 0 : 2) + (c.precision === 'exacta' ? 0 : 1) }))
      .sort((a, b) => a.peso - b.peso || a.i - b.i)
      .slice(0, max)
      .map((x) => x.c)
  }
}

/** ¿El nombre tiene alguna palabra que no sea un número? ("CALLE 844" no: en OpenStreetMap puede figurar con su nombre). */
const conNombre = (calle: string) => palabrasDeCalle(calle).todas.some((x) => !/^\d+$/.test(x))

/**
 * Lo que devolvió Nominatim, con las mismas reglas que Georef. Nominatim busca parecido y a veces
 * devuelve otra calle con la casa ("1 DE MAYO 1500, Ciudadela" → "1, 256 - 25 de Mayo"; "Corrientes
 * 1170" → la estación Corrientes, en Av. Pueyrredón): si la calle que encontró no es la pedida
 * (mismaCalle), no sirve. Las calles numeradas no se comparan: "CALLE 844" de Solano es "José Andrés
 * López" en OpenStreetMap. Si la casa es otra altura, no es exacta.
 */
export function juzgarNominatim(p: DireccionPartida, g: NominatimLugar): ResultadoGeo | null {
  const calle = g.address?.road ?? g.address?.pedestrian
  const pedidas = [p.nombreCalle, ...(p.entre ?? [])].filter(Boolean)
  if (calle && conNombre(calle) && pedidas.every(conNombre) && !pedidas.some((c) => mismaCalle(c, calle))) return null
  const casa = g.address?.house_number
  const altura = casa ? Number(/\d+/.exec(casa)?.[0] ?? NaN) : NaN
  const otraAltura = p.altura != null && !p.entre && Number.isFinite(altura) && Math.abs(altura - p.altura) > 10
  const exacta = (g.addresstype === 'building' || g.addresstype === 'house' || g.type === 'house') && !otraAltura
  // ¿Cayó donde dice la dirección?
  const esperado = p.esCaba ? 'CIUDAD AUTONOMA DE BUENOS AIRES' : (p.partido ?? p.localidad)
  const dondeDice = !esperado || plano(g.display_name).includes(plano(esperado))
  let motivo: string | undefined
  if (otraAltura) motivo = `Nominatim no tiene la altura ${p.altura} (encontró la ${casa}): sólo la calle.`
  else if (!exacta) motivo = 'Nominatim encontró la calle pero no la altura.'
  else if (!dondeDice) motivo = `Nominatim la ubicó fuera de ${p.esCaba ? 'CABA' : (p.partido ?? p.localidad)}.`
  return { lat: Number(g.lat), lng: Number(g.lon), fuente: 'nominatim', precision: exacta ? 'exacta' : 'calle', normalizada: g.display_name, dudosa: !exacta || !dondeDice, motivo }
}

const punto = (g: GeorefDireccion) => ({ lat: g.ubicacion_lat!, lng: g.ubicacion_lon! })

function resultado(g: GeorefDireccion, precision: PrecisionGeo): ResultadoGeo {
  return {
    lat: g.ubicacion_lat!,
    lng: g.ubicacion_lon!,
    fuente: 'georef',
    precision,
    normalizada: g.nomenclatura,
    dudosa: false,
    departamento: g.departamento_nombre ?? undefined,
  }
}
