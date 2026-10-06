/**
 * El regreso al depósito de las jornadas históricas de Odoo, estimado con la matriz.
 *
 * Odoo no dice en qué orden se hicieron las paradas: de la última vuelta sabemos a dónde fue pero
 * no cuál fue la última. El estimado es el promedio del manejo de cada parada de esa vuelta hasta el
 * depósito (con el tráfico de la hora en que volvía), y se guarda también el rango (la más cercana y
 * la más lejana). Si no se pueden ubicar las paradas en el mapa: "sin dato", no se inventa.
 *
 * Corre en segundo plano (geocodifica, pide la matriz) y sólo recalcula lo que cambió: la firma
 * guarda dónde estaba cada parada, el depósito, el tráfico y el motor con los que se calculó (el que se
 * usó de verdad: si OSRM no respondió y se estimó en línea recta, se recalcula cuando vuelva).
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { Contexto } from '../contexto'
import type { Executor } from '../db/client'
import { depositos, destinos, geocache, jornadas, odooHojasRuta, odooHojasRutaLineas, pedidos, vehiculos } from '../db/schema'
import { dentroDeAmba, normalizarClave } from '../geo/geocodificador'
import { MotorDistancia, usoRespaldo } from '../geo/motores'
import type { LatLng, MotorRuteo } from '../geo/tipos'
import { leerParametros } from '../parametros'
import { seEstaCerrando } from '../trabajos'
import { factorTrafico } from '../../shared/optimizador/evaluar'
import { deHoraOdoo } from '../../shared/tiempo'
import type { PuntoParada, RegresoEstimado } from '../../shared/costos'
import { claveDireccion } from './consultas'


let corriendo: Promise<number> | null = null

export async function depositoPrincipal(db: Executor) {
  const [d] = await db.select().from(depositos).orderBy(desc(depositos.principal), depositos.id).limit(1)
  return d ?? null
}

const punto5 = (p: LatLng | null | undefined) => (p ? `${p.lat.toFixed(5)},${p.lng.toFixed(5)}` : '?')

/** Busca el punto de una dirección sin salir a internet: destinos y caché de geocodificación. */
async function puntoConocido(db: Executor, l: { remitoOdooId: number | null; direccion: string | null; partnerOdooId: number | null }): Promise<LatLng | null> {
  if (l.remitoOdooId) {
    const [d] = await db
      .select({ lat: destinos.lat, lng: destinos.lng })
      .from(pedidos)
      .innerJoin(destinos, eq(destinos.id, pedidos.destinoId))
      .where(eq(pedidos.odooId, l.remitoOdooId))
    if (d?.lat != null && d.lng != null) return { lat: d.lat, lng: d.lng }
  }
  if (l.direccion) {
    const clave = normalizarClave(l.direccion)
    const [d] = await db.select({ lat: destinos.lat, lng: destinos.lng }).from(destinos).where(eq(destinos.clave, `dir:${clave}`))
    if (d?.lat != null && d.lng != null) return { lat: d.lat, lng: d.lng }
    const [g] = await db.select({ lat: geocache.lat, lng: geocache.lng }).from(geocache).where(eq(geocache.clave, clave))
    if (g?.lat != null && g.lng != null) return { lat: g.lat, lng: g.lng }
  }
  if (l.partnerOdooId) {
    const [d] = await db
      .select({ lat: destinos.lat, lng: destinos.lng })
      .from(destinos)
      .where(and(eq(destinos.odooPartnerId, l.partnerOdooId), eq(destinos.esExpreso, false), sql`${destinos.lat} is not null`))
      .limit(1)
    if (d?.lat != null && d.lng != null) return { lat: d.lat, lng: d.lng }
  }
  return null
}

/** Estima (o recalcula) el regreso de las jornadas de Odoo que no lo tienen al día. Devuelve cuántas calculó. */
export function estimarRegresos(ctx: Contexto, opciones: { geocodificar?: boolean } = {}): Promise<number> {
  corriendo ??= (async () => {
    try {
      return await estimar(ctx, opciones.geocodificar ?? true)
    } finally {
      corriendo = null
    }
  })()
  return corriendo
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
  const cache = new Map<string, LatLng | null>()
  const geocodificadas = new Set<string>()
  let calculadas = 0
  let avisoGeo = false
  // Si OSRM no responde, la matriz sale en línea recta: se firma con el motor que se usó de verdad (así
  // se recalcula cuando OSRM vuelva) y, por el resto de esta pasada, no se lo vuelve a esperar.
  let motor: MotorRuteo = ctx.motor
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

    // Los puntos que ya se conocen (el pin de Destinos, que corrige el analista, o el caché).
    for (const l of paradas) {
      const k = claveDe(l)
      if (!cache.has(k)) cache.set(k, await puntoConocido(db, l))
    }
    // La firma es todo lo que cambia el resultado: el motor, el depósito, el tráfico de la hora en que
    // volvía y dónde está cada parada. Si cambia algo (se corrige un pin, se cambian las franjas), se recalcula.
    const datos = () =>
      [dep.lat.toFixed(5), dep.lng.toFixed(5), `x${factor.toFixed(3)}`, ...[...unicas.entries()].map(([k, l]) => `${k}@${punto5(cache.get(claveDe(l)))}`).sort()].join(';')
    const previo = j.odoo.regreso as RegresoEstimado | undefined
    const antes = datos()
    if (previo?.firma === `${ctx.motor.nombre};${antes}` && 'medioMin' in previo) continue
    // OSRM se cayó en esta pasada: lo ya calculado con los mismos datos queda hasta que vuelva.
    if (motor !== ctx.motor && previo && 'medioMin' in previo && previo.firma?.endsWith(`;${antes}`)) continue
    // Un "sin dato" se reintenta si ahora se puede geocodificar (o si cambió algo).
    if (previo?.firma === `${ctx.motor.nombre};${antes}` && !geocodificar) continue

    const puntos: PuntoParada[] = []
    for (const l of paradas) {
      const k = claveDe(l)
      let punto = cache.get(k) ?? null
      if (!punto && geocodificar && l.direccion && !geocodificadas.has(k)) {
        geocodificadas.add(k)
        try {
          const r = await ctx.geocodificador.geocodificar({ texto: l.direccion })
          punto = r ? { lat: r.lat, lng: r.lng } : null
        } catch (err) {
          if (!avisoGeo) ctx.log.warn('Regresos: no pude geocodificar', (err as Error).message)
          avisoGeo = true
          punto = null
        }
        cache.set(k, punto)
      }
      if (punto && dentroDeAmba(punto.lat, punto.lng)) puntos.push({ vuelta: l.vuelta, direccion: l.direccion ?? '', lat: punto.lat, lng: punto.lng })
    }

    const ultimas = puntos.filter((x) => x.vuelta === ultimaVuelta)
    const totalUltima = paradas.filter((l) => l.vuelta === ultimaVuelta).length
    const calculado = new Date().toISOString()
    let regreso: RegresoEstimado
    if (!paradas.length) {
      regreso = { sinDato: 'La citación no tiene renglones en su hoja de ruta.', deposito: dep, calculado, firma: `${ctx.motor.nombre};${datos()}` }
    } else if (!ultimas.length) {
      regreso = { sinDato: 'No se pudieron ubicar en el mapa las paradas de la última vuelta.', deposito: dep, calculado, firma: `${ctx.motor.nombre};${datos()}`, paradas: puntos }
    } else {
      const m = await motor.matriz([dep, ...ultimas])
      // OSRM no respondió: la matriz es la de línea recta (el respaldo). Se firma con ese motor.
      if (usoRespaldo(m)) motor = new MotorDistancia()
      const usado = motor.nombre
      const libres = ultimas.map((_, i) => m.duracion[i + 1][0] / 60)
      const mins = libres.map((x) => x * factor)
      regreso = {
        medioMin: Math.round(mins.reduce((a, b) => a + b, 0) / mins.length),
        minMin: Math.round(Math.min(...mins)),
        maxMin: Math.round(Math.max(...mins)),
        conPunto: ultimas.length,
        total: totalUltima,
        motor: usado,
        deposito: dep,
        calculado,
        firma: `${usado};${datos()}`,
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
