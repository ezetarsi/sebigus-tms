/**
 * Geocodifica en segundo plano los destinos que no tienen punto. Uno por vez (los proveedores
 * limitan la velocidad) y avisa por el bus a medida que avanza, así el mapa los va mostrando.
 * `reubicarDestino` es el "volver a geocodificar" de la pantalla Destinos (saltea el caché).
 *
 * `repasarConReglasNuevas` corrige lo que ya estaba ubicado cuando cambian las reglas del
 * geocodificador (VERSION_GEO): una pasada al arrancar.
 *
 * El punto marcado a mano manda: geocodificar tarda (segundos por destino, minutos la lista entera)
 * y en el medio el analista puede marcarlo. Por eso cada escritura exige que el punto siga como
 * estaba cuando se leyó; si cambió, lo del geocodificador se descarta.
 */
import { and, asc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import { config, destinos } from '../db/schema'
import type { Contexto } from '../contexto'
import { destinosSinUbicar } from '../odoo/sincronizar'
import { fueraDeZona, type ZonaReparto } from '../../shared/alcance'
import { normalizarRequisitos } from '../../shared/requisitos'
import { leerZona } from '../zona'
import { VERSION_GEO } from './geocodificador'
import { seEstaCerrando } from '../trabajos'
import type { ResultadoGeo } from './tipos'

let corriendo: Promise<number> | null = null

type Destino = typeof destinos.$inferSelect

/** Lo que se guarda en el destino según lo que devolvió el geocodificador (y si el punto cae fuera de la zona de reparto). */
export function cambiosDeGeo(d: Pick<Destino, 'geoFuente'>, r: ResultadoGeo | null, zona?: Pick<ZonaReparto, 'poligonos'>): Partial<typeof destinos.$inferInsert> {
  if (!r) return { geoRevisar: true, geoMotivo: 'No se encontró la dirección: marcá el punto a mano o buscá otra.', geoNormalizada: null, actualizado: new Date() }
  return {
    lat: r.lat,
    lng: r.lng,
    geoFuente: r.fuente === 'cache' ? (d.geoFuente ?? 'georef') : r.fuente,
    geoPrecision: r.precision,
    geoRevisar: r.dudosa,
    geoMotivo: r.dudosa ? (r.motivo ?? 'El geocodificador dudó: revisá el punto.') : null,
    geoNormalizada: r.normalizada ?? null,
    ...(zona ? { fueraDeZona: fueraDeZona(zona, r.lat, r.lng) } : {}),
    actualizado: new Date(),
  }
}

/** El destino y su punto siguen como cuando se leyó (nadie lo marcó a mano ni lo movió en el medio). */
function mismoPunto(d: Pick<Destino, 'id' | 'lat' | 'lng' | 'geoFuente'>): SQL {
  return and(
    eq(destinos.id, d.id),
    d.lat == null ? isNull(destinos.lat) : eq(destinos.lat, d.lat),
    d.lng == null ? isNull(destinos.lng) : eq(destinos.lng, d.lng),
    d.geoFuente == null ? isNull(destinos.geoFuente) : eq(destinos.geoFuente, d.geoFuente),
  )!
}

/** ¿Cambia algo de verdad? (sin contar la fecha de actualizado). */
function cambiaAlgo(d: Destino, cambios: Partial<typeof destinos.$inferInsert>): boolean {
  return Object.entries(cambios).some(([k, v]) => k !== 'actualizado' && (d[k as keyof Destino] ?? null) !== (v ?? null))
}

export function ubicarPendientes(ctx: Contexto): Promise<number> {
  corriendo ??= (async () => {
    let n = 0
    try {
      const lista = await destinosSinUbicar(ctx.database.db)
      if (lista.length) ctx.log.info(`Ubicando ${lista.length} destinos en el mapa…`)
      for (const d of lista) {
        // Al apagarse el servidor: los que faltan se ubican en el próximo arranque.
        if (seEstaCerrando(ctx)) break
        // El punto marcado a mano manda: nada automático lo pisa.
        if (d.geoFuente === 'manual') continue
        const r = await ctx.geocodificador.geocodificar({ texto: d.direccion, localidad: d.localidad, cp: d.cp, provincia: d.provincia })
        const cambios = cambiosDeGeo(d, r, await leerZona(ctx.database.db))
        // Un "no encontrado" que ya estaba no se vuelve a escribir: cambiaría `actualizado` cada vez
        // que se sincroniza y la ficha abierta de ese destino se rearmaría.
        if (!cambiaAlgo(d, cambios)) continue
        const escritos = await ctx.database.db.update(destinos).set(cambios).where(mismoPunto(d)).returning({ id: destinos.id })
        if (!r || !escritos.length) continue
        n++
        ctx.bus.publicar({ canal: 'pedidos', tipo: 'destino-ubicado', datos: { id: d.id, lat: r.lat, lng: r.lng, revisar: r.dudosa } })
      }
      if (lista.length) ctx.log.info(`Ubicados ${n} de ${lista.length} destinos.`)
    } finally {
      corriendo = null
    }
    return n
  })()
  return corriendo
}

/**
 * Vuelve a geocodificar un destino preguntándole de nuevo a los proveedores (sin caché). Un punto
 * marcado a mano no se toca salvo que se pida (`aunqueSeaManual`): el del analista manda. Si el
 * punto cambió mientras se preguntaba (lo marcaron a mano), queda el nuevo y se devuelve ése.
 */
export async function reubicarDestino(ctx: Contexto, id: number, opciones: { aunqueSeaManual?: boolean } = {}): Promise<Destino | null> {
  const db = ctx.database.db
  const [d] = await db.select().from(destinos).where(eq(destinos.id, id))
  if (!d) return null
  if (d.geoFuente === 'manual' && !opciones.aunqueSeaManual) return d
  const r = await ctx.geocodificador.geocodificar({ texto: d.direccion, localidad: d.localidad, cp: d.cp, provincia: d.provincia }, { sinCache: true })
  const cambios = cambiosDeGeo(d, r, await leerZona(db))
  // Si no lo encuentra, el punto anterior (si había) queda: mejor algo que nada, marcado para revisar.
  const [nuevo] = await db.update(destinos).set(cambios).where(mismoPunto(d)).returning()
  if (!nuevo) {
    const [ahora] = await db.select().from(destinos).where(eq(destinos.id, id))
    return ahora ?? null
  }
  ctx.bus.publicar({ canal: 'pedidos', tipo: 'destino-editado', datos: nuevo })
  return nuevo
}

// ───────────────────────────── Reglas nuevas ─────────────────────────────

/** En config: con qué versión de las reglas (VERSION_GEO) están calculados los puntos guardados. */
export const CLAVE_REGLAS_GEO = 'geo.reglas'

let repasando: Promise<number> | null = null

/** Lo que queda en el destino si con las reglas nuevas no se encuentra: el punto de antes, para revisar. */
export const MOTIVO_SIN_ENCONTRAR_REGLAS = 'Con las reglas nuevas del geocodificador no se encuentra la dirección: revisá el punto (es el de antes).'

/**
 * Los requisitos guardados, cada uno en su código ("entra_a_once" de antes → "entra_once", como las
 * habilidades de Flota). Idempotente: se corre en cada arranque. Devuelve cuántos destinos cambió.
 */
export async function normalizarRequisitosGuardados(ctx: Contexto): Promise<number> {
  const db = ctx.database.db
  const filas = await db.select({ id: destinos.id, requiere: destinos.requiere }).from(destinos).where(sql`jsonb_array_length(${destinos.requiere}) > 0`)
  let n = 0
  for (const f of filas) {
    const bien = normalizarRequisitos(f.requiere)
    if (bien.length === f.requiere.length && bien.every((x, i) => x === f.requiere[i])) continue
    // Si lo editaron en el medio, queda lo suyo (el PATCH ya lo guarda normalizado).
    const [nuevo] = await db
      .update(destinos)
      .set({ requiere: bien, actualizado: new Date() })
      .where(and(eq(destinos.id, f.id), sql`${destinos.requiere} = ${JSON.stringify(f.requiere)}::jsonb`))
      .returning()
    if (!nuevo) continue
    n++
    ctx.bus.publicar({ canal: 'pedidos', tipo: 'destino-editado', datos: nuevo })
  }
  return n
}

/**
 * Cuando cambian las reglas del geocodificador (VERSION_GEO), el caché se recalcula solo, pero los
 * destinos que ya tienen punto no: ubicarPendientes sólo mira los que no tienen. Esta pasada (una
 * por versión) vuelve a geocodificar los que ubicó el geocodificador (georef o nominatim; nunca los
 * marcados a mano ni los que vinieron de Odoo) con la misma escritura condicional: si el analista lo
 * marca en el medio, queda el suyo. Lo que ahora es dudoso va a "A revisar"; si ya no la encuentra,
 * el punto de antes queda, pero para revisar.
 *
 * Si un proveedor no responde, lanza y no marca la versión: se retoma después (lo ya hecho quedó en
 * el caché, así que no se vuelve a preguntar). Devuelve cuántos destinos cambió.
 */
export function repasarConReglasNuevas(ctx: Contexto): Promise<number> {
  repasando ??= (async () => {
    try {
      const db = ctx.database.db
      await normalizarRequisitosGuardados(ctx)
      const [fila] = await db.select().from(config).where(eq(config.clave, CLAVE_REGLAS_GEO))
      if ((fila?.valor as { version?: number } | undefined)?.version === VERSION_GEO) return 0
      const lista = await db
        .select()
        .from(destinos)
        .where(and(isNotNull(destinos.lat), isNotNull(destinos.lng), inArray(destinos.geoFuente, ['georef', 'nominatim'])))
        .orderBy(asc(destinos.id))
      if (lista.length) ctx.log.info(`Reglas nuevas del geocodificador: reviso ${lista.length} destinos ya ubicados…`)
      const zona = await leerZona(db)
      let n = 0
      for (const d of lista) {
        const r = await ctx.geocodificador.geocodificar({ texto: d.direccion, localidad: d.localidad, cp: d.cp, provincia: d.provincia }, { estricto: true })
        const cambios: Partial<typeof destinos.$inferInsert> = r ? cambiosDeGeo(d, r, zona) : { geoRevisar: true, geoMotivo: MOTIVO_SIN_ENCONTRAR_REGLAS, actualizado: new Date() }
        if (!cambiaAlgo(d, cambios)) continue
        const [nuevo] = await db.update(destinos).set(cambios).where(mismoPunto(d)).returning()
        if (!nuevo) continue
        n++
        ctx.bus.publicar({ canal: 'pedidos', tipo: 'destino-editado', datos: nuevo })
      }
      const valor = { version: VERSION_GEO, revisados: lista.length, cambiados: n }
      await db
        .insert(config)
        .values({ clave: CLAVE_REGLAS_GEO, valor })
        .onConflictDoUpdate({ target: config.clave, set: { valor, actualizado: new Date() } })
      if (lista.length) ctx.log.info(`Reglas nuevas del geocodificador: cambiaron ${n} de ${lista.length} destinos (los dudosos quedan en "A revisar").`)
      return n
    } finally {
      repasando = null
    }
  })()
  return repasando
}

/**
 * Al arrancar: la pasada de reglas nuevas en segundo plano. Si queda a medias (Georef o Nominatim
 * no respondían), se reintenta cada `cadaMs`. Devuelve cómo pararla (al cerrar el servidor).
 */
export function repasarAlArrancar(ctx: Contexto, cadaMs = 15 * 60_000): () => void {
  let parado = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const intentar = () => {
    repasarConReglasNuevas(ctx).catch((err) => {
      if (parado) return
      ctx.log.warn('Reglas nuevas del geocodificador: quedó a medias, lo retomo en un rato.', (err as Error)?.message ?? err)
      timer = setTimeout(intentar, cadaMs)
      timer.unref?.()
    })
  }
  intentar()
  return () => {
    parado = true
    if (timer) clearTimeout(timer)
  }
}
