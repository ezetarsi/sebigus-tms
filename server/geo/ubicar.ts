/**
 * Geocodifica en segundo plano los destinos que no tienen punto. Uno por vez (los proveedores
 * limitan la velocidad) y avisa por el bus a medida que avanza, así el mapa los va mostrando.
 * `reubicarDestino` es el "volver a geocodificar" de la pantalla Destinos (saltea el caché).
 */
import { eq } from 'drizzle-orm'
import { destinos } from '../db/schema'
import type { Contexto } from '../contexto'
import { destinosSinUbicar } from '../odoo/sincronizar'
import { fueraDeZona, type ZonaReparto } from '../../shared/alcance'
import { leerZona } from '../zona'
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

export function ubicarPendientes(ctx: Contexto): Promise<number> {
  corriendo ??= (async () => {
    let n = 0
    try {
      const lista = await destinosSinUbicar(ctx.database.db)
      if (lista.length) ctx.log.info(`Ubicando ${lista.length} destinos en el mapa…`)
      for (const d of lista) {
        // Al apagarse el servidor: los que faltan se ubican en el próximo arranque.
        if (seEstaCerrando(ctx)) break
        const r = await ctx.geocodificador.geocodificar({ texto: d.direccion, localidad: d.localidad, cp: d.cp, provincia: d.provincia })
        await ctx.database.db.update(destinos).set(cambiosDeGeo(d, r, await leerZona(ctx.database.db))).where(eq(destinos.id, d.id))
        if (!r) continue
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
 * marcado a mano no se toca salvo que se pida (`aunqueSeaManual`): el del analista manda.
 */
export async function reubicarDestino(ctx: Contexto, id: number, opciones: { aunqueSeaManual?: boolean } = {}): Promise<Destino | null> {
  const db = ctx.database.db
  const [d] = await db.select().from(destinos).where(eq(destinos.id, id))
  if (!d) return null
  if (d.geoFuente === 'manual' && !opciones.aunqueSeaManual) return d
  const r = await ctx.geocodificador.geocodificar({ texto: d.direccion, localidad: d.localidad, cp: d.cp, provincia: d.provincia }, { sinCache: true })
  const cambios = cambiosDeGeo(d, r, await leerZona(db))
  // Si no lo encuentra, el punto anterior (si había) queda: mejor algo que nada, marcado para revisar.
  const [nuevo] = await db.update(destinos).set(cambios).where(eq(destinos.id, id)).returning()
  ctx.bus.publicar({ canal: 'pedidos', tipo: 'destino-editado', datos: nuevo })
  return nuevo
}
