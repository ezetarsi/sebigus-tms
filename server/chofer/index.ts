/**
 * API de la app del chofer (/api/chofer/*). El chofer no tiene usuario: entra con el código de su
 * jornada (POST /api/chofer/ingresar, en auth.ts) y manda `Authorization: Chofer <token>`.
 *
 *   GET  /api/chofer/jornada                     su jornada: vueltas, paradas en orden, remitos, gastos
 *   POST /api/chofer/iniciar                     { id, ts, lat?, lng? }
 *   POST /api/chofer/paradas/:id/llegue          { id, ts, lat?, lng? }
 *   POST /api/chofer/paradas/:id/entregada       JSON o multipart (datos + foto): { id, ts, bultosEntregados?, receptor?, nota?, remitosNoEntregados? }
 *   POST /api/chofer/paradas/:id/no-entregada    JSON o multipart: { id, ts, motivo, nota? }
 *   POST /api/chofer/gastos                      JSON o multipart: { id, ts, gasto, importe, nota? }
 *   POST /api/chofer/posiciones                  { posiciones: [{ ts, lat, lng, precision?, velocidad?, rumbo?, bateria? }] }
 *   POST /api/chofer/terminar                    { id, ts, lat?, lng? }
 *   POST /api/chofer/latido                      { ts, bateria?, cargando?, red?, gps?, primerPlano?, app?, version? } cada ~60 s
 *                                                → { ok, servidor, estado } (la app Android se apaga sola si la jornada terminó)
 *
 * `id` lo genera el teléfono (idempotencia) y `ts` es la hora del teléfono en milisegundos.
 */
import { eq } from 'drizzle-orm'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { requiereChofer } from '../auth'
import { jornadas } from '../db/schema'
import type { AppEnv, Contexto } from '../contexto'
import { ErrorChofer, MAX_FOTO_BYTES } from './fotos'
import { cargarMiJornada, guardarLatido, guardarPosiciones, procesarOperacion, type OpServidor } from './servicio'

const idOp = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'id inválido')
const tsDisp = z.number().int().min(1_500_000_000_000).max(4_000_000_000_000)
const coordenadas = {
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  precision: z.number().min(0).max(1_000_000).nullish(),
}
const base = z.object({ id: idOp, ts: tsDisp, ...coordenadas })
const texto = (n: number) => z.string().max(n).nullish()

const esquemas = {
  iniciar: base,
  llegue: base,
  entregada: base.extend({
    bultosEntregados: z.number().min(0).max(100_000).nullish(),
    receptor: texto(120),
    nota: texto(1000),
    remitosNoEntregados: z.array(z.number().int()).max(200).optional(),
  }),
  no_entregada: base.extend({ motivo: z.enum(['cerrado', 'rechazo', 'direccion', 'sin_tiempo', 'otro']), nota: texto(1000) }),
  gasto: base.extend({ gasto: z.enum(['peaje', 'estacionamiento', 'combustible', 'otro']), importe: z.number().positive().max(10_000_000), nota: texto(500) }),
  terminar: base,
} as const

const posicion = z.object({
  ts: tsDisp,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  precision: z.number().min(0).nullish(),
  velocidad: z.number().nullish(),
  rumbo: z.number().nullish(),
  bateria: z.number().min(0).max(100).nullish(),
})

const latido = z.object({
  ts: tsDisp,
  bateria: z.number().min(0).max(100).nullish(),
  cargando: z.boolean().nullish(),
  red: z.string().max(20).nullish(),
  gps: z.boolean().nullish(),
  primerPlano: z.boolean().nullish(),
  app: z.enum(['android', 'web']).nullish(),
  version: z.string().max(30).nullish(),
})

/** Cuerpo JSON, o multipart con `datos` (JSON) y `foto` (archivo). */
async function leerCuerpo(c: Context<AppEnv>): Promise<{ datos: unknown; foto: File | null }> {
  const tipo = c.req.header('content-type') ?? ''
  if (tipo.startsWith('multipart/form-data')) {
    const form = await c.req.parseBody()
    let datos: unknown = null
    try {
      datos = typeof form.datos === 'string' ? JSON.parse(form.datos) : null
    } catch {
      datos = null
    }
    const foto = form.foto instanceof File && form.foto.size > 0 ? form.foto : null
    return { datos, foto }
  }
  return { datos: await c.req.json().catch(() => null), foto: null }
}

function responderError(c: Context<AppEnv>, err: unknown) {
  if (err instanceof ErrorChofer) return c.json({ error: err.message }, err.status)
  throw err
}

export function registrarChofer(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.use(
    '/api/chofer/*',
    bodyLimit({ maxSize: MAX_FOTO_BYTES + 512 * 1024, onError: (c) => c.json({ error: 'La foto es demasiado grande (máximo 12 MB).' }, 413) }),
  )

  app.get('/api/chofer/jornada', requiereChofer(), async (c) => {
    try {
      return c.json(await cargarMiJornada(db, c.get('chofer')!.jornadaId))
    } catch (err) {
      return responderError(c, err)
    }
  })

  const operar =
    <T extends keyof typeof esquemas>(tipo: T, conParada: boolean) =>
    async (c: Context<AppEnv>) => {
      const { datos, foto } = await leerCuerpo(c)
      const r = esquemas[tipo].safeParse(datos)
      if (!r.success) return c.json({ error: 'Faltan datos o hay algo mal escrito.', detalle: r.error.issues }, 400)
      const paradaId = conParada ? Number(c.req.param('id')) : null
      if (conParada && !Number.isInteger(paradaId)) return c.json({ error: 'Parada inválida' }, 400)
      const op = { ...r.data, tipo, ...(conParada ? { paradaId } : {}) } as unknown as OpServidor
      try {
        return c.json(await procesarOperacion(ctx, c.get('chofer')!.jornadaId, op, foto))
      } catch (err) {
        return responderError(c, err)
      }
    }

  app.post('/api/chofer/iniciar', requiereChofer(), operar('iniciar', false))
  app.post('/api/chofer/paradas/:id/llegue', requiereChofer(), operar('llegue', true))
  app.post('/api/chofer/paradas/:id/entregada', requiereChofer(), operar('entregada', true))
  app.post('/api/chofer/paradas/:id/no-entregada', requiereChofer(), operar('no_entregada', true))
  app.post('/api/chofer/gastos', requiereChofer(), operar('gasto', false))
  app.post('/api/chofer/terminar', requiereChofer(), operar('terminar', false))

  app.post('/api/chofer/posiciones', requiereChofer(), async (c) => {
    const r = z.object({ posiciones: z.array(posicion).max(2000) }).safeParse(await c.req.json().catch(() => null))
    if (!r.success) return c.json({ error: 'Posiciones inválidas', detalle: r.error.issues.slice(0, 5) }, 400)
    return c.json({ ok: true, ...(await guardarPosiciones(ctx, c.get('chofer')!.jornadaId, r.data.posiciones)) })
  })

  app.post('/api/chofer/latido', requiereChofer(), async (c) => {
    const r = latido.safeParse(await c.req.json().catch(() => null))
    if (!r.success) return c.json({ error: 'Latido inválido', detalle: r.error.issues.slice(0, 5) }, 400)
    const jornadaId = c.get('chofer')!.jornadaId
    await guardarLatido(ctx, jornadaId, r.data)
    // El estado de la jornada: el GPS de la app Android se apaga solo si ya terminó (p. ej. desde otro teléfono).
    const [j] = await db.select({ estado: jornadas.estado }).from(jornadas).where(eq(jornadas.id, jornadaId))
    return c.json({ ok: true, servidor: Date.now(), estado: j?.estado ?? null })
  })
}
