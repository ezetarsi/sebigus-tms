/**
 * Pedidos (remitos de Odoo) y destinos: lo que hay para entregar, agrupado por punto de entrega.
 */
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import { z } from 'zod'
import { requiereRol, requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import { destinos, eventos, pedidos, type EstadoPedido } from '../db/schema'
import { reubicarDestino } from '../geo/ubicar'
import { seEstaCerrando } from '../trabajos'
import { fueraDeLaZona } from '../zona'
import { normalizarRequisitos } from '../../shared/requisitos'

const ventana = z.object({ desde: z.number().int().min(0).max(1440), hasta: z.number().int().min(0).max(1440) }).refine((v) => v.hasta > v.desde, 'La ventana termina antes de empezar')

export function registrarPedidos(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  /**
   * Pedidos por estado (por defecto, los que se pueden planificar: pendiente y planificado) con su
   * destino. `?estados=pendiente,planificado`.
   */
  app.get('/api/pedidos', requiereUsuario, async (c) => {
    const estados = (c.req.query('estados') ?? 'pendiente,planificado').split(',').filter(Boolean) as EstadoPedido[]
    const filas = await db
      .select({ pedido: pedidos, destino: destinos })
      .from(pedidos)
      .leftJoin(destinos, eq(destinos.id, pedidos.destinoId))
      .where(inArray(pedidos.estado, estados))
      .orderBy(asc(pedidos.fechaCarga), asc(pedidos.id))
    return c.json(filas)
  })

  app.get('/api/destinos', requiereUsuario, async (c) => {
    const soloRevisar = c.req.query('revisar') === '1'
    // Los totales van en una consulta agrupada aparte: una subconsulta con ${destinos.id} adentro
    // sale sin el nombre de la tabla ("id") y termina comparando con pedidos.id (todas las filas
    // daban lo mismo).
    const [lista, totales] = await Promise.all([
      db
        .select()
        .from(destinos)
        .where(soloRevisar ? eq(destinos.geoRevisar, true) : undefined)
        .orderBy(asc(destinos.nombre)),
      db
        .select({
          destinoId: pedidos.destinoId,
          pendientes: sql<number>`count(*) filter (where ${pedidos.estado} in ('pendiente','planificado'))::int`,
          entregas: sql<number>`count(*)::int`,
          bultosPendientes: sql<number>`coalesce(sum(${pedidos.bultos}) filter (where ${pedidos.estado} in ('pendiente','planificado')), 0)::float`,
          /**
           * Lo que Planificar ofrece para un camión (server/planes/dia.ts): los pendientes que todavía
           * no están en una parada y los no entregados (vuelven a ofrecerse), sin los retiros. Con
           * esto la ficha estima la atención igual que Planificar.
           */
          bultosPorPlanificar: sql<number>`coalesce(sum(${pedidos.bultos}) filter (where ${pedidos.tipoEntrega} <> 'retiro' and ((${pedidos.estado} = 'pendiente' and ${pedidos.paradaId} is null) or ${pedidos.estado} = 'no_entregado')), 0)::float`,
          /** Pendientes que son retiros (no entran al mapa). */
          retiros: sql<number>`count(*) filter (where ${pedidos.estado} in ('pendiente','planificado') and ${pedidos.tipoEntrega} = 'retiro')::int`,
          repartoPropio: sql<number>`count(*) filter (where ${pedidos.estado} in ('pendiente','planificado') and ${pedidos.tipoEntrega} = 'reparto_propio')::int`,
        })
        .from(pedidos)
        .groupBy(pedidos.destinoId),
    ])
    const porDestino = new Map(totales.map((t) => [t.destinoId, t]))
    return c.json(
      lista.map((destino) => {
        const t = porDestino.get(destino.id)
        return {
          destino,
          pendientes: t?.pendientes ?? 0,
          entregas: t?.entregas ?? 0,
          bultosPendientes: Math.round((t?.bultosPendientes ?? 0) * 100) / 100,
          bultosPorPlanificar: Math.round((t?.bultosPorPlanificar ?? 0) * 100) / 100,
          retiros: t?.retiros ?? 0,
          repartoPropio: t?.repartoPropio ?? 0,
        }
      }),
    )
  })

  /** El analista corrige el punto (pin), la ventana de recepción, la atención o las notas. */
  app.patch('/api/destinos/:id', requiereRol('analista'), async (c) => {
    const id = Number(c.req.param('id'))
    const body = z
      .object({
        lat: z.number().min(-56).max(-21).optional(),
        lng: z.number().min(-74).max(-53).optional(),
        nombre: z.string().min(1).max(200).optional(),
        ventanas: z.array(ventana).max(4).optional(),
        atencionMin: z.number().min(0).max(240).nullable().optional(),
        // Cada uno en su código, como las habilidades de Flota ("Entra a CABA" → "entra_caba", "Entra a Once" → "once").
        requiere: z.array(z.string().max(40)).max(10).transform(normalizarRequisitos).optional(),
        esExpreso: z.boolean().optional(),
        telefono: z.string().max(60).nullable().optional(),
        notas: z.string().max(2000).nullable().optional(),
        /** Cómo se llama el punto elegido (al tomar un candidato de la búsqueda). */
        geoNormalizada: z.string().max(300).nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Datos inválidos', detalle: body.error.issues }, 400)
    const cambios: Partial<typeof destinos.$inferInsert> = { ...body.data, actualizado: new Date() }
    if (body.data.lat != null && body.data.lng != null)
      Object.assign(cambios, { geoFuente: 'manual', geoPrecision: 'manual', geoRevisar: false, geoMotivo: null, fueraDeZona: await fueraDeLaZona(db, body.data.lat, body.data.lng) })
    const [d] = await db.update(destinos).set(cambios).where(eq(destinos.id, id)).returning()
    if (!d) return c.json({ error: 'No existe ese destino' }, 404)
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'destino.editado', entidad: 'destino', entidadId: String(id), datos: body.data })
    ctx.bus.publicar({ canal: 'pedidos', tipo: 'destino-editado', datos: d })
    return c.json(d)
  })

  /**
   * Vuelve a geocodificar un destino (sin caché; un pin manual no se toca) o, sin `id`, el "Ubicar N"
   * de la pantalla Destinos: TODOS los que no tienen punto (los N que cuenta el botón, tengan o no
   * remitos), preguntando de nuevo a los proveedores (sin el caché del "no encontrado"). Uno por vez
   * (los proveedores limitan la velocidad); un segundo pedido mientras corre espera al mismo.
   */
  let ubicandoTodos: Promise<{ ubicados: number; intentados: number }> | null = null
  app.post('/api/destinos/ubicar', requiereRol('analista'), async (c) => {
    const body = z.object({ id: z.number().int().optional() }).safeParse(await c.req.json().catch(() => ({})))
    if (body.success && body.data.id) {
      const d = await reubicarDestino(ctx, body.data.id)
      return c.json({ ubicados: d?.lat != null ? 1 : 0, destino: d })
    }
    ubicandoTodos ??= (async () => {
      try {
        const lista = await db
          .select({ id: destinos.id })
          .from(destinos)
          .where(and(isNull(destinos.lat), or(isNull(destinos.geoFuente), ne(destinos.geoFuente, 'manual'))))
          .orderBy(asc(destinos.id))
        let ubicados = 0
        for (const { id } of lista) {
          if (seEstaCerrando(ctx)) break
          const d = await reubicarDestino(ctx, id)
          if (d?.lat != null) ubicados++
        }
        return { ubicados, intentados: lista.length }
      } finally {
        ubicandoTodos = null
      }
    })()
    return c.json(await ubicandoTodos)
  })
}
