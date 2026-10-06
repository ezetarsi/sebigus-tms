/**
 * Destinos: lo que necesita la pantalla para corregir puntos (la lista, el PATCH y "ubicar" están en
 * rutas/pedidos.ts).
 *
 *   GET  /api/destinos/buscar?q=…            candidatos (Georef y, si hace falta, Nominatim)
 *   POST /api/destinos/:id/geocodificar      vuelve a preguntar (sin caché); {forzar:true} pisa un pin manual
 *   GET  /api/destinos/:id/remitos           los remitos de ese destino (los últimos 50)
 */
import { desc, eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { z } from 'zod'
import { requiereRol, requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import { eventos, pedidos } from '../db/schema'
import { reubicarDestino } from '../geo/ubicar'

export function registrarDestinos(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.get('/api/destinos/buscar', requiereUsuario, async (c) => {
    const q = (c.req.query('q') ?? '').trim().slice(0, 200)
    if (q.length < 3) return c.json([])
    if (!ctx.geocodificador.buscar) return c.json({ error: 'El geocodificador de este servidor no sabe buscar candidatos.' }, 501)
    try {
      return c.json(await ctx.geocodificador.buscar(q, 8))
    } catch (err) {
      ctx.log.warn(`Búsqueda de direcciones: ${(err as Error).message}`)
      return c.json({ error: 'No pude buscar la dirección: probá de nuevo en un rato.' }, 502)
    }
  })

  app.post('/api/destinos/:id/geocodificar', requiereRol('analista'), async (c) => {
    const id = Number(c.req.param('id'))
    const body = z.object({ forzar: z.boolean().optional() }).safeParse(await c.req.json().catch(() => ({})))
    const d = await reubicarDestino(ctx, id, { aunqueSeaManual: body.success && body.data.forzar === true })
    if (!d) return c.json({ error: 'No existe ese destino' }, 404)
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'destino.geocodificado', entidad: 'destino', entidadId: String(id), datos: { lat: d.lat, lng: d.lng, revisar: d.geoRevisar } })
    return c.json(d)
  })

  app.get('/api/destinos/:id/remitos', requiereUsuario, async (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) return c.json({ error: 'Destino inválido' }, 400)
    const filas = await db
      .select({
        id: pedidos.id,
        nombre: pedidos.nombre,
        clienteNombre: pedidos.clienteNombre,
        bultos: pedidos.bultos,
        estado: pedidos.estado,
        fechaCarga: pedidos.fechaCarga,
        expreso: pedidos.expreso,
        tipoEntrega: pedidos.tipoEntrega,
        venta: pedidos.venta,
      })
      .from(pedidos)
      .where(eq(pedidos.destinoId, id))
      .orderBy(desc(pedidos.fechaCarga), desc(pedidos.id))
      .limit(50)
    return c.json(filas)
  })
}
