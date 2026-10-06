/**
 * Estado del sistema, parámetros de negocio y sincronización con Odoo.
 */
import { desc } from 'drizzle-orm'
import type { Hono } from 'hono'
import { z } from 'zod'
import { requiereRol, requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import { depositos, sincronizaciones } from '../db/schema'
import { guardarParametros, leerParametros } from '../parametros'
import { sincronizarOdoo, type ResumenSync } from '../odoo/sincronizar'
import { ubicarPendientes } from '../geo/ubicar'
import { marcarZona } from '../zona'
import { importarHistoria } from '../costos'
import { enSegundoPlano, unaPorBase } from '../trabajos'
import { APP_VERSION } from '../version'

const franja = z.object({ desde: z.number().min(0).max(1440), hasta: z.number().min(0).max(1440), factor: z.number().min(0.5).max(4) })

const esquemaParametros = z
  .object({
    inicioMin: z.number().int().min(0).max(1439),
    pagasMin: z.number().int().min(60).max(1440),
    extraMaxMin: z.number().int().min(0).max(600),
    costoServicio: z.number().min(0),
    pctHoraExtra: z.number().min(0).max(100),
    redondeoExtra: z.union([
      z.object({ tipo: z.literal('exacto') }),
      z.object({ tipo: z.literal('hora_arriba'), toleranciaMin: z.number().min(0).max(59) }),
      z.object({ tipo: z.literal('hora_cercana'), toleranciaMin: z.number().min(0).max(59) }),
    ]),
    cargaMin: z.number().min(0).max(300),
    cargaMinPorBulto: z.number().min(0).max(5),
    vueltasMax: z.number().int().min(1).max(5),
    atencionBaseMin: z.number().min(0).max(240),
    atencionPorBultoMin: z.number().min(0).max(10),
    atencionExpresoMin: z.number().min(0).max(240),
    capacidadBultos: z.number().int().min(1).max(5000),
    costoRegresoOperario: z.number().min(0),
    costoKm: z.number().min(0),
    trafico: z.array(franja).max(24),
    optimizarMs: z.number().int().min(500).max(30_000),
  })
  .partial()

/** Una lectura a la vez por base (la real y la de la demo, cada una la suya). */
const sincronizando = new WeakMap<object, Promise<ResumenSync>>()

export function sincronizarYUbicar(ctx: Contexto, origen: string): Promise<ResumenSync> {
  return unaPorBase(sincronizando, ctx.database, () =>
    sincronizarOdoo(ctx.database.db, ctx.odoo, ctx.log, origen).then((r) => {
      ctx.bus.publicar({ canal: 'pedidos', tipo: 'sincronizado', datos: r })
      // Anotados (enSegundoPlano): al apagarse, el servidor los espera antes de cerrar la base.
      enSegundoPlano(
        ctx,
        'Ubicando destinos',
        // Los destinos nuevos que vinieron con punto de Odoo y los recién ubicados ya se marcan solos; esto es por las dudas.
        ubicarPendientes(ctx).then(() => marcarZona(ctx.database.db)),
      )
      enSegundoPlano(ctx, 'Costos: importando la historia de Odoo', importarHistoria(ctx))
      return r
    }),
  )
}

export function registrarSistema(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.get('/api/sistema/salud', (c) => c.json({ ok: true, version: APP_VERSION }))

  app.get('/api/sistema/estado', requiereUsuario, async (c) => {
    const [ultima] = await db.select().from(sincronizaciones).orderBy(desc(sincronizaciones.inicio)).limit(1)
    return c.json({
      version: APP_VERSION,
      base: ctx.database.engine,
      odoo: { modo: ctx.odoo.modo, escribe: ctx.odoo.escribe && ctx.config.odoo.escritura, ultimaSync: ultima ?? null },
      motor: ctx.motor.nombre,
      produccion: ctx.config.isProduction,
    })
  })

  app.get('/api/parametros', requiereUsuario, async (c) => c.json(await leerParametros(db)))

  app.put('/api/parametros', requiereRol('analista'), async (c) => {
    const body = esquemaParametros.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Parámetros inválidos', detalle: body.error.issues }, 400)
    return c.json(await guardarParametros(db, body.data, c.get('usuario')!.id))
  })

  app.get('/api/depositos', requiereUsuario, async (c) => c.json(await db.select().from(depositos)))

  app.post('/api/sistema/sincronizar', requiereRol('analista'), async (c) => {
    try {
      const r = await sincronizarYUbicar(ctx, `usuario:${c.get('usuario')!.usuario}`)
      return c.json(r)
    } catch (err) {
      ctx.log.error('Sincronización con Odoo', err)
      return c.json({ error: `No pude leer Odoo: ${(err as Error).message}` }, 502)
    }
  })
}
