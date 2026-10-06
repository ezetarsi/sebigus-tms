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
 *                                                → { ok, servidor, estado }; terminada: 410 { error, estado } (con ese
 *                                                  estado la app Android apaga el GPS, aunque la hayan terminado desde otro teléfono)
 *
 * `id` lo genera el teléfono (idempotencia) y `ts` es la hora del teléfono en milisegundos.
 *
 * Con la jornada terminada el token queda revocado (auth.ts): GET /jornada sigue andando (la app ve que terminó y
 * apaga el GPS), las marcas hechas antes del cierre entran, y las posiciones de después y los latidos dan 410.
 *
 * Un vigilante (fuera de los tests) cierra cada tanto las jornadas de días pasados que quedaron abiertas y escribe en
 * Odoo, en orden y con reintentos, lo que marcó el chofer.
 */
import { eq } from 'drizzle-orm'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { requiereChofer } from '../auth'
import { jornadas } from '../db/schema'
import { ahoraDe, type AppEnv, type Contexto } from '../contexto'
import { enSegundoPlano, seEstaCerrando } from '../trabajos'
import { ErrorChofer, MAX_FOTO_BYTES } from './fotos'
import { escribirPendientesEnOdoo } from './odoo'
import { cargarMiJornada, cerrarJornadasVencidas, guardarLatido, guardarPosiciones, procesarOperacion, type OpServidor } from './servicio'
import { registrarTelefonos } from './telefonos'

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
      const chofer = c.get('chofer')!
      try {
        return c.json(await procesarOperacion(ctx, chofer.jornadaId, op, foto, chofer))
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
    const chofer = c.get('chofer')!
    // La sesión entera: de qué celular vienen (su token) y si la jornada ya terminó (revocado).
    const res = await guardarPosiciones(ctx, chofer.jornadaId, r.data.posiciones, chofer)
    // Jornada terminada: lo de después del fin no se guarda, y el 410 le dice al teléfono que deje de mandar.
    if (chofer.revocado && res.despues > 0) return c.json({ error: 'Tu jornada terminó: el GPS ya no se manda.', ...res }, 410)
    return c.json({ ok: true, ...res })
  })

  app.post('/api/chofer/latido', requiereChofer(), async (c) => {
    const r = latido.safeParse(await c.req.json().catch(() => null))
    if (!r.success) return c.json({ error: 'Latido inválido', detalle: r.error.issues.slice(0, 5) }, 400)
    const chofer = c.get('chofer')!
    // El estado de la jornada: el GPS de la app Android se apaga solo si ya terminó (p. ej. desde otro teléfono).
    const estado = async () => (await db.select({ estado: jornadas.estado }).from(jornadas).where(eq(jornadas.id, chofer.jornadaId)))[0]?.estado ?? null
    try {
      await guardarLatido(ctx, chofer.jornadaId, r.data, chofer)
    } catch (err) {
      // Jornada terminada: el latido no se guarda (410) y el estado va igual, para que la app apague el GPS.
      if (err instanceof ErrorChofer) return c.json({ error: err.message, estado: await estado() }, err.status)
      throw err
    }
    return c.json({ ok: true, servidor: ahoraDe(ctx).getTime(), estado: await estado() })
  })

  // Logística: los teléfonos de cada jornada y el código (telefonos.ts).
  registrarTelefonos(app, ctx)

  if (!process.env.VITEST) {
    const parar = iniciarVigilanteChofer(ctx)
    ctx.trabajos?.alCerrar(parar)
  }
}

/**
 * Cada minuto, en segundo plano: escribe en Odoo lo pendiente de lo que marcó el chofer (los reintentos) y, cada 5
 * minutos, cierra las jornadas de días pasados que quedaron abiertas. La primera vuelta, a los pocos segundos de
 * arrancar (lo que quedó de antes de un reinicio).
 */
export function iniciarVigilanteChofer(ctx: Contexto, cadaMs = 60_000): () => void {
  let vuelta = 0
  let corriendo = false
  const revisar = async () => {
    if (corriendo) return
    corriendo = true
    try {
      if (vuelta++ % 5 === 0) await cerrarJornadasVencidas(ctx)
      await escribirPendientesEnOdoo(ctx)
    } finally {
      corriendo = false
    }
  }
  const tick = () => {
    if (!seEstaCerrando(ctx)) enSegundoPlano(ctx, 'Vigilante del chofer (cierre del día y escrituras en Odoo)', revisar())
  }
  const primera = setTimeout(tick, 5_000)
  primera.unref()
  const timer = setInterval(tick, cadaMs)
  timer.unref()
  return () => {
    clearTimeout(primera)
    clearInterval(timer)
  }
}
