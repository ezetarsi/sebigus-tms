/**
 * El regreso al depósito de las jornadas históricas de Odoo, estimado con la matriz.
 *
 * Odoo no dice en qué orden se hicieron las paradas: de la última vuelta sabemos a dónde fue pero
 * no cuál fue la última. El estimado es el promedio del manejo de cada parada de esa vuelta hasta el
 * depósito (con el tráfico de la hora en que volvía), y se guarda también el rango (la más cercana y
 * la más lejana). Si no se pueden ubicar las paradas en el mapa: "sin dato", no se inventa.
 *
 * Corre en segundo plano (geocodifica, pide la matriz) y sólo recalcula lo que cambió: la firma
 * guarda dónde estaba cada parada, el depósito, el tráfico y el motor con los que se calculó. Si OSRM
 * no respondió, la matriz es la estimación en línea recta (ver esEstimada): se guarda como tal (motor
 * 'distancia') y se recalcula cuando OSRM vuelva; si ya había una de estos mismos datos, queda ésa.
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { Contexto } from '../contexto'
import type { Executor } from '../db/client'
import { depositos, destinos, geocache, jornadas, odooHojasRuta, odooHojasRutaLineas, pedidos, vehiculos } from '../db/schema'
import { dentroDeAmba, normalizarClave } from '../geo/geocodificador'
import { esEstimada } from '../geo/motores'
import type { LatLng } from '../geo/tipos'
import { leerParametros } from '../parametros'
import { seEstaCerrando, unaPorBase } from '../trabajos'
import { factorTrafico } from '../../shared/optimizador/evaluar'
import { deHoraOdoo } from '../../shared/tiempo'
import type { PuntoParada, RegresoEstimado } from '../../shared/costos'
import { claveDireccion } from './consultas'

/** Una estimación a la vez por base (la real y la de la demo, cada una la suya). */
const corriendo = new WeakMap<object, Promise<number>>()

export async function depositoPrincipal(db: Executor) {
  const [d] = await db.select().from(depositos).orderBy(desc(depositos.principal), depositos.id).limit(1)
  return d ?? null
}

/**
 * Un punto conocido. `manual`: lo marcó el analista en Destinos (no se discute). `duda`: el geocodificador dudó de DÓNDE
 * es (más de una calle con ese nombre, la localidad o el partido adivinados), no sólo de la altura.
 */
type Punto = LatLng & { manual?: boolean; duda?: boolean }

/** Para la firma: el punto, si lo marcó el analista y si el geocodificador dudó (al corregirlo o confirmarlo, cambia). */
const punto5 = (p: Punto | null | undefined) => (p ? `${p.lat.toFixed(5)},${p.lng.toFixed(5)}${p.manual ? 'm' : p.duda ? 'd' : ''}` : '?')

/**
 * El geocodificador dudó del lugar y no sólo de la altura: encontró la altura ('exacta') y aun así la dejó para revisar
 * ("PERON 2278, CABA": ¿la Av. Eva Perón o Tte. Gral. Juan D. Perón?). Si sólo encontró la calle ('calle': "Georef no
 * tiene la altura 2430"), la calle y la localidad son ésas: el punto se puede correr unas cuadras, no irse de barrio.
 */
export const dudaDeLugar = (dudosa: boolean | null | undefined, precision: string | null | undefined) => !!dudosa && precision === 'exacta'

type DestinoGeo = { lat: number | null; lng: number | null; geoFuente: string | null; geoRevisar: boolean; geoPrecision: string | null }

const deDestino = (d: DestinoGeo | undefined): Punto | null =>
  d?.lat != null && d.lng != null
    ? { lat: d.lat, lng: d.lng, ...(d.geoFuente === 'manual' ? { manual: true } : dudaDeLugar(d.geoRevisar, d.geoPrecision) ? { duda: true } : {}) }
    : null

/** Busca el punto de una dirección sin salir a internet: destinos y caché de geocodificación. */
async function puntoConocido(db: Executor, l: { remitoOdooId: number | null; direccion: string | null; partnerOdooId: number | null }): Promise<Punto | null> {
  const columnas = { lat: destinos.lat, lng: destinos.lng, geoFuente: destinos.geoFuente, geoRevisar: destinos.geoRevisar, geoPrecision: destinos.geoPrecision }
  if (l.remitoOdooId) {
    const [d] = await db.select(columnas).from(pedidos).innerJoin(destinos, eq(destinos.id, pedidos.destinoId)).where(eq(pedidos.odooId, l.remitoOdooId))
    if (deDestino(d)) return deDestino(d)
  }
  if (l.direccion) {
    const clave = normalizarClave(l.direccion)
    const [d] = await db.select(columnas).from(destinos).where(eq(destinos.clave, `dir:${clave}`))
    if (deDestino(d)) return deDestino(d)
    const [g] = await db.select({ lat: geocache.lat, lng: geocache.lng, respuesta: geocache.respuesta }).from(geocache).where(eq(geocache.clave, clave))
    const r = g?.respuesta as { dudosa?: boolean; precision?: string } | null | undefined
    if (g?.lat != null && g.lng != null) return { lat: g.lat, lng: g.lng, ...(dudaDeLugar(r?.dudosa, r?.precision) ? { duda: true } : {}) }
  }
  if (l.partnerOdooId) {
    const [d] = await db
      .select(columnas)
      .from(destinos)
      .where(and(eq(destinos.odooPartnerId, l.partnerOdooId), eq(destinos.esExpreso, false), sql`${destinos.lat} is not null`))
      .limit(1)
    if (deDestino(d)) return deDestino(d)
  }
  return null
}

/** Más que esto fuera del recorrido de la vuelta (y mucho más que las demás), una parada dudosa parece mal ubicada. */
export const KM_FUERA_DEL_RECORRIDO = 4.5

const mediana = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Km de un punto al tramo a–b (plano local: alcanza para distancias de una ciudad). */
function kmAlTramo(p: LatLng, a: LatLng, b: LatLng): number {
  const kx = 111.32 * Math.cos((a.lat * Math.PI) / 180)
  const ky = 110.57
  const [px, py, bx, by] = [(p.lng - a.lng) * kx, (p.lat - a.lat) * ky, (b.lng - a.lng) * kx, (b.lat - a.lat) * ky]
  const l2 = bx * bx + by * by
  const t = l2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / l2)) : 0
  return Math.hypot(px - t * bx, py - t * by)
}

/**
 * Las paradas de una vuelta que parecen mal ubicadas: el geocodificador dudó de dónde es (ver dudaDeLugar) y el punto que
 * eligió queda muy lejos del recorrido de la vuelta (el tramo del depósito al centro de las otras paradas), mucho más que
 * ellas. Pasa con las calles homónimas: "PERON 2278, CABA" cae en la Av. Eva Perón, en Flores, cuando la jornada repartió
 * en Balvanera. Una parada en el camino (Barracas, saliendo de Dock Sud) no lo es aunque quede lejos del centro, y una
 * lejos pero sin esa duda tampoco ("MONTEAGUDO 2430, FLORENCIO VARELA" saliendo a Quilmes: el camión fue hasta ahí).
 * Un pin marcado a mano no se discute. Sin otras paradas contra las que comparar, no se marca nada.
 */
export function fueraDelRecorrido(deposito: LatLng, puntos: Punto[]): boolean[] {
  const dudosa = (p: Punto) => !!p.duda && !p.manual
  const referencia = puntos.filter((p) => !dudosa(p))
  if (!referencia.length || referencia.length === puntos.length) return puntos.map(() => false)
  const centro = { lat: mediana(referencia.map((p) => p.lat)), lng: mediana(referencia.map((p) => p.lng)) }
  const km = (p: LatLng) => kmAlTramo(p, deposito, centro)
  const tope = Math.max(KM_FUERA_DEL_RECORRIDO, 3 * mediana(referencia.map(km)))
  return puntos.map((p) => dudosa(p) && km(p) > tope)
}

/** Estima (o recalcula) el regreso de las jornadas de Odoo que no lo tienen al día. Devuelve cuántas calculó. */
export function estimarRegresos(ctx: Contexto, opciones: { geocodificar?: boolean } = {}): Promise<number> {
  return unaPorBase(corriendo, ctx.database, () => estimar(ctx, opciones.geocodificar ?? true))
}

async function estimar(ctx: Contexto, geocodificar: boolean): Promise<number> {
  const db = ctx.database.db
  const deposito = await depositoPrincipal(db)
  if (!deposito) return 0
  const p = await leerParametros(db)
  const js = await db
    .select({ id: jornadas.id, odoo: jornadas.odoo })
    .from(jornadas)
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .where(and(eq(jornadas.origen, 'odoo'), eq(jornadas.estado, 'terminada'), eq(vehiculos.esRetiro, false)))
  if (!js.length) return 0
  const lineas = await db
    .select({ jornadaId: odooHojasRuta.jornadaId, l: odooHojasRutaLineas })
    .from(odooHojasRutaLineas)
    .innerJoin(odooHojasRuta, eq(odooHojasRuta.id, odooHojasRutaLineas.hojaRutaId))
    .where(and(inArray(odooHojasRuta.jornadaId, js.map((j) => j.id)), eq(odooHojasRutaLineas.cancelada, false)))
  const deJornada = new Map<number, (typeof lineas)[number]['l'][]>()
  for (const { jornadaId, l } of lineas) deJornada.set(jornadaId!, [...(deJornada.get(jornadaId!) ?? []), l])

  const dep = { lat: deposito.lat, lng: deposito.lng }
  const cache = new Map<string, Punto | null>()
  const geocodificadas = new Set<string>()
  let calculadas = 0
  let avisoGeo = false
  const claveDe = (l: { direccion: string | null; partnerOdooId: number | null }) => claveDireccion(l.direccion) || `p${l.partnerOdooId}`

  for (const j of js) {
    // Al apagarse el servidor: lo que falta se calcula en el próximo arranque (sólo recalcula lo que no está al día).
    if (seEstaCerrando(ctx)) break
    if (!j.odoo) continue
    const ls = deJornada.get(j.id) ?? []
    // Una parada por dirección y vuelta.
    const unicas = new Map<string, (typeof ls)[number]>()
    for (const l of ls) {
      const k = `${l.vuelta}|${claveDe(l)}`
      if (!unicas.has(k)) unicas.set(k, l)
    }
    const paradas = [...unicas.values()]
    const ultimaVuelta = Math.max(0, ...paradas.map((l) => l.vuelta))
    // Volvía cerca de la hora de llegada: el tráfico de esa franja.
    const llegada = j.odoo.llegadaPorDefecto ? null : deHoraOdoo(j.odoo.horaLlegada)
    const factor = factorTrafico(p.trafico, (llegada ?? 16 * 60) - 30)

    // Dónde está cada parada: el pin de Destinos (que corrige el analista) o el caché de direcciones; si
    // no se sabe, se geocodifica (una vez por pasada). Antes de comparar la firma, así se compara lo mismo
    // con que se firmó.
    for (const l of paradas) {
      const k = claveDe(l)
      if (!cache.has(k)) cache.set(k, await puntoConocido(db, l))
      if (cache.get(k) || !geocodificar || !l.direccion || geocodificadas.has(k)) continue
      geocodificadas.add(k)
      try {
        const r = await ctx.geocodificador.geocodificar({ texto: l.direccion })
        cache.set(k, r ? { lat: r.lat, lng: r.lng, ...(dudaDeLugar(r.dudosa, r.precision) ? { duda: true } : {}) } : null)
      } catch (err) {
        if (!avisoGeo) ctx.log.warn('Regresos: no pude geocodificar', (err as Error).message)
        avisoGeo = true
      }
    }
    // La firma es todo lo que cambia el resultado: el motor, el depósito, el tráfico de la hora en que
    // volvía y dónde está cada parada. Si cambia algo (se corrige un pin, se cambian las franjas), se recalcula.
    // (v2: las paradas que parecen mal ubicadas no cuentan para el regreso; v3: sólo si el geocodificador dudó del lugar.)
    const datos = ['v3', dep.lat.toFixed(5), dep.lng.toFixed(5), `x${factor.toFixed(3)}`, ...[...unicas.entries()].map(([k, l]) => `${k}@${punto5(cache.get(claveDe(l)))}`).sort()].join(';')
    const firma = (motor: string) => `${motor};${datos}`
    const previo = j.odoo.regreso as RegresoEstimado | undefined
    if (previo?.firma === firma(ctx.motor.nombre)) continue

    const puntos: PuntoParada[] = []
    const conocidos: Punto[] = []
    for (const l of paradas) {
      const punto = cache.get(claveDe(l))
      if (punto && dentroDeAmba(punto.lat, punto.lng)) {
        puntos.push({ vuelta: l.vuelta, direccion: l.direccion ?? '', lat: punto.lat, lng: punto.lng })
        conocidos.push(punto)
      }
    }
    // Cada vuelta es un viaje: se mira contra su propio recorrido.
    for (const v of new Set(puntos.map((x) => x.vuelta))) {
      const idx = puntos.flatMap((x, i) => (x.vuelta === v ? [i] : []))
      fueraDelRecorrido(dep, idx.map((i) => conocidos[i])).forEach((dudoso, k) => {
        if (dudoso) puntos[idx[k]].dudoso = true
      })
    }

    // Las que parecen mal ubicadas no cuentan para el regreso (salvo que no quede otra en la última vuelta).
    const deLaUltima = puntos.filter((x) => x.vuelta === ultimaVuelta)
    const ultimas = deLaUltima.some((x) => !x.dudoso) ? deLaUltima.filter((x) => !x.dudoso) : deLaUltima
    const dudosas = deLaUltima.length - ultimas.length
    const totalUltima = paradas.filter((l) => l.vuelta === ultimaVuelta).length
    const calculado = new Date().toISOString()
    let regreso: RegresoEstimado
    if (!paradas.length) {
      regreso = { sinDato: 'La citación no tiene renglones en su hoja de ruta.', deposito: dep, calculado, firma: firma(ctx.motor.nombre) }
    } else if (!ultimas.length) {
      regreso = { sinDato: 'No se pudieron ubicar en el mapa las paradas de la última vuelta.', deposito: dep, calculado, firma: firma(ctx.motor.nombre), paradas: puntos }
    } else {
      const m = await ctx.motor.matriz([dep, ...ultimas])
      // OSRM no respondió: es la estimación en línea recta. Si ya hay un regreso de estos mismos datos
      // (estimado o de OSRM), queda ése; si no, se guarda éste firmado 'distancia' (se recalcula cuando vuelva).
      const estimado = esEstimada(m)
      if (estimado && previo && 'medioMin' in previo && previo.firma?.endsWith(`;${datos}`)) continue
      const usado = estimado ? 'distancia' : ctx.motor.nombre
      const libres = ultimas.map((_, i) => m.duracion[i + 1][0] / 60)
      const mins = libres.map((x) => x * factor)
      regreso = {
        medioMin: Math.round(mins.reduce((a, b) => a + b, 0) / mins.length),
        minMin: Math.round(Math.min(...mins)),
        maxMin: Math.round(Math.max(...mins)),
        conPunto: ultimas.length,
        ...(dudosas ? { dudosas } : {}),
        total: totalUltima,
        motor: usado,
        deposito: dep,
        calculado,
        firma: firma(usado),
        paradas: puntos,
      }
    }
    await db
      .update(jornadas)
      .set({ odoo: sql`jsonb_set(${jornadas.odoo}, '{regreso}', ${JSON.stringify(regreso)}::jsonb)` })
      .where(eq(jornadas.id, j.id))
    calculadas++
  }
  if (calculadas) ctx.log.info(`Costos: estimé el regreso al depósito de ${calculadas} jornada(s) de Odoo.`)
  return calculadas
}
