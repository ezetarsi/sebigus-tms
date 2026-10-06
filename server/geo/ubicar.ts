/**
 * Geocodifica en segundo plano los destinos que no tienen punto. Uno por vez (los proveedores
 * limitan la velocidad) y avisa por el bus a medida que avanza, así el mapa los va mostrando.
 * `reubicarDestino` es el "volver a geocodificar" de la pantalla Destinos (saltea el caché).
 *
 * El punto marcado a mano manda: geocodificar tarda (segundos por destino, minutos la lista entera)
 * y en el medio el analista puede marcarlo. Por eso cada escritura exige que el punto siga como
 * estaba cuando se leyó; si cambió, lo del geocodificador se descarta.
 */
import { and, eq, isNull, type SQL } from 'drizzle-orm'
import { destinos } from '../db/schema'
import type { Contexto } from '../contexto'
import { destinosSinUbicar } from '../odoo/sincronizar'
import { fueraDeZona, type ZonaReparto } from '../../shared/alcance'
import { leerZona } from '../zona'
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
