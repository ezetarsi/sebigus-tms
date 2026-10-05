/**
 * Geocodifica en segundo plano los destinos que no tienen punto. Uno por vez (los proveedores
 * limitan la velocidad) y avisa por el bus a medida que avanza, así el mapa los va mostrando.
 */
import { eq } from 'drizzle-orm'
import { destinos } from '../db/schema'
import type { Contexto } from '../contexto'
import { destinosSinUbicar } from '../odoo/sincronizar'

let corriendo: Promise<number> | null = null

export function ubicarPendientes(ctx: Contexto): Promise<number> {
  corriendo ??= (async () => {
    let n = 0
    try {
      const lista = await destinosSinUbicar(ctx.database.db)
      if (lista.length) ctx.log.info(`Ubicando ${lista.length} destinos en el mapa…`)
      for (const d of lista) {
        const r = await ctx.geocodificador.geocodificar({ texto: d.direccion, localidad: d.localidad, cp: d.cp, provincia: d.provincia })
        if (!r) {
          await ctx.database.db.update(destinos).set({ geoRevisar: true, actualizado: new Date() }).where(eq(destinos.id, d.id))
          continue
        }
        await ctx.database.db
          .update(destinos)
          .set({ lat: r.lat, lng: r.lng, geoFuente: r.fuente === 'cache' ? (d.geoFuente ?? 'georef') : r.fuente, geoPrecision: r.precision, geoRevisar: r.dudosa, actualizado: new Date() })
          .where(eq(destinos.id, d.id))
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
