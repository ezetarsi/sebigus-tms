/**
 * API del monitor En vivo (usuarios logueados, también el rol monitor):
 *
 *   GET /api/vivo/estado?fecha=AAAA-MM-DD      cada jornada del día contra su plan, con su seguimiento
 *                                              por GPS (estado actual, ETA en vivo); la ruta por las
 *                                              calles sólo con &rutas=1
 *   GET /api/vivo/rutas?fecha=AAAA-MM-DD       la ruta por las calles de cada camión (al abrir la
 *                                              pantalla; después llega por el evento 'ruta-viva')
 *   GET /api/vivo/jornadas/:id                 detalle: paradas plan vs real (botones y GPS), recorrido,
 *                                              hitos automáticos, estados en el tiempo, gastos
 *   GET /api/vivo/jornadas/:id/entregas        cómo quedó cada parada y sus fotos (liviano: lo usa Planificar)
 *   GET /api/vivo/fotos/:jornada/:archivo      una foto (remito firmado, del lugar o el ticket); ?descargar=1 la baja
 *   GET /api/vivo/ajustes  · PUT (analista)    radios de las geocercas, umbrales de las alertas
 *   GET /api/vivo/trafico?dias=60              factor de tráfico observado por franja contra el configurado
 *
 * Por el bus (canal `vivo`) salen al instante: posicion, seguimiento (resumen recalculado), ruta-viva,
 * hito, latido, parada, jornada y alerta. Un vigilante recalcula cada 30 s lo que depende de la hora
 * (sin señal, ETA) y avisa las alertas nuevas.
 */
import { and, eq, gte } from 'drizzle-orm'
import type { Hono } from 'hono'
import { requiereRol, requiereUsuario } from '../auth'
import { ahoraDe, type AppEnv, type Contexto } from '../contexto'
import { hitos } from '../db/schema'
import { leerFoto } from '../chofer/fotos'
import { leerParametros } from '../parametros'
import { enSegundoPlano, seEstaCerrando } from '../trabajos'
import { fechaBA } from '../../shared/tiempo'
import { factoresSugeridos } from '../../shared/seguimiento'
import { detalleJornada, entregasDeJornada, estadoVivo } from './estado'
import { esquemaAjustes, guardarAjustes, jornadasDelDia, leerAjustes, seguimiento } from './seguimiento'

const FECHA = /^\d{4}-\d{2}-\d{2}$/

export function registrarMonitor(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db
  const seg = seguimiento(ctx)

  app.get('/api/vivo/estado', requiereUsuario, async (c) => {
    const ahora = ahoraDe(ctx)
    const fecha = c.req.query('fecha') ?? fechaBA(ahora)
    if (!FECHA.test(fecha)) return c.json({ error: 'Fecha inválida' }, 400)
    return c.json(await estadoVivo(db, fecha, ahora, seg, { rutas: c.req.query('rutas') === '1' }))
  })

  app.get('/api/vivo/rutas', requiereUsuario, async (c) => {
    const fecha = c.req.query('fecha') ?? fechaBA(ahoraDe(ctx))
    if (!FECHA.test(fecha)) return c.json({ error: 'Fecha inválida' }, 400)
    const rutas: { jornadaId: number; geometria: [number, number][] }[] = []
    for (const id of await jornadasDelDia(db, fecha)) {
      const r = seg.rutaViva(id)
      if (r && seg.resumen(id)?.estado !== 'terminada') rutas.push({ jornadaId: id, geometria: r.geometria })
    }
    return c.json({ rutas })
  })

  app.get('/api/vivo/jornadas/:id', requiereUsuario, async (c) => {
    const d = await detalleJornada(db, Number(c.req.param('id')), seg)
    if (!d) return c.json({ error: 'No existe esa jornada' }, 404)
    return c.json(d)
  })

  app.get('/api/vivo/jornadas/:id/entregas', requiereUsuario, async (c) => {
    const e = await entregasDeJornada(db, Number(c.req.param('id')))
    if (!e) return c.json({ error: 'No existe esa jornada' }, 404)
    return c.json({ paradas: e })
  })

  app.get('/api/vivo/fotos/:jornada/:archivo', requiereUsuario, async (c) => {
    const archivo = c.req.param('archivo')
    const f = await leerFoto(ctx, Number(c.req.param('jornada')), archivo)
    if (!f) return c.json({ error: 'No encontré la foto' }, 404)
    // Con ?descargar=1, el visor la baja con un nombre que dice de qué es ("remito-parada-34-1.jpg").
    const nombre = archivo.replace(/^parada-(\d+)-.+-(\d+)(\.mini)?\.(\w+)$/, (_, p: string, n: string, _m: string, ext: string) => `remito-parada-${p}-${Number(n) + 1}.${ext}`)
    const descarga = c.req.query('descargar') === '1' ? { 'Content-Disposition': `attachment; filename="${nombre}"` } : {}
    return new Response(new Uint8Array(f.bytes), { headers: { 'Content-Type': f.tipo, 'Cache-Control': 'private, max-age=86400', ...descarga } })
  })

  app.get('/api/vivo/ajustes', requiereUsuario, async (c) => c.json(await leerAjustes(db)))

  app.put('/api/vivo/ajustes', requiereRol('analista'), async (c) => {
    const body = esquemaAjustes.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Ajustes inválidos', detalle: body.error.issues }, 400)
    return c.json(await guardarAjustes(db, body.data, c.get('usuario')!.id))
  })

  /** Calibración del tráfico: lo que se tardó de verdad en cada tramo contra el modelo, por franja horaria. */
  app.get('/api/vivo/trafico', requiereUsuario, async (c) => {
    const dias = Math.min(365, Math.max(1, Number(c.req.query('dias') ?? 60)))
    const filas = await db
      .select({ datos: hitos.datos })
      .from(hitos)
      .where(and(eq(hitos.tipo, 'tramo'), gte(hitos.ts, new Date(Date.now() - dias * 86_400_000))))
    const tramos = filas.map((f) => f.datos as { salidaMin: number; factorObservado: number | null })
    const p = await leerParametros(db)
    return c.json({ dias, tramos: tramos.length, franjas: factoresSugeridos(p.trafico, tramos) })
  })

  if (!process.env.VITEST) {
    const parar = iniciarVigilante(ctx)
    ctx.trabajos?.alCerrar(parar)
  }
}

/**
 * Cada 30 s: recalcula el seguimiento de las jornadas en curso de hoy (lo que depende de la hora:
 * sin señal, ETA, extra) y avisa las alertas nuevas o que se agravaron.
 */
export function iniciarVigilante(ctx: Contexto, cadaMs = 30_000): () => void {
  const seg = seguimiento(ctx)
  let corriendo = false
  const revisar = async () => {
    if (corriendo) return
    corriendo = true
    try {
      const ahora = ahoraDe(ctx)
      const antes = await estadoVivo(ctx.database.db, fechaBA(ahora), ahora, seg)
      // Las en curso; y las confirmadas que ya llevan un rastreador (cargando, o sin nadie con la app: el rastreador solo).
      for (const j of antes.jornadas) if (j.estado === 'en_curso' || (j.estado === 'confirmada' && j.rastreador && !j.rastreador.hasta)) await seg.analizar(j.id)
      const despues = ahoraDe(ctx)
      const estado = await estadoVivo(ctx.database.db, fechaBA(despues), despues, seg)
      for (const j of estado.jornadas) seg.publicarAlertas(j.id, j.alertas)
      seg.limpiar()
    } catch (err) {
      ctx.log.error('Vigilante de En vivo', err)
    } finally {
      corriendo = false
    }
  }
  // Anotado como trabajo: al apagarse, el servidor espera la revisión en curso y no empieza otra.
  const timer = setInterval(() => {
    if (!seEstaCerrando(ctx)) enSegundoPlano(ctx, 'Vigilante de En vivo', revisar())
  }, cadaMs)
  timer.unref()
  return () => clearInterval(timer)
}
