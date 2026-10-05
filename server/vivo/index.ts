/**
 * API del monitor En vivo (usuarios logueados, también el rol monitor):
 *
 *   GET /api/vivo/estado?fecha=AAAA-MM-DD      cada jornada del día contra su plan, con sus alertas
 *   GET /api/vivo/jornadas/:id                 detalle: paradas plan vs real, recorrido del GPS, gastos
 *   GET /api/vivo/fotos/:jornada/:archivo      la foto del remito firmado o del ticket
 *
 * Además, un vigilante revisa cada minuto las jornadas de hoy y publica por el bus (canal `vivo`)
 * las alertas nuevas: atraso, detenido fuera de una parada, sin señal, extra proyectada.
 */
import type { Hono } from 'hono'
import { requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import { leerFoto } from '../chofer/fotos'
import { fechaBA } from '../../shared/tiempo'
import type { AlertaVivo, NivelAlerta } from '../../shared/chofer'
import { detalleJornada, estadoVivo } from './estado'

const FECHA = /^\d{4}-\d{2}-\d{2}$/

export function registrarMonitor(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.get('/api/vivo/estado', requiereUsuario, async (c) => {
    const fecha = c.req.query('fecha') ?? fechaBA()
    if (!FECHA.test(fecha)) return c.json({ error: 'Fecha inválida' }, 400)
    return c.json(await estadoVivo(db, fecha))
  })

  app.get('/api/vivo/jornadas/:id', requiereUsuario, async (c) => {
    const d = await detalleJornada(db, Number(c.req.param('id')))
    if (!d) return c.json({ error: 'No existe esa jornada' }, 404)
    return c.json(d)
  })

  app.get('/api/vivo/fotos/:jornada/:archivo', requiereUsuario, async (c) => {
    const f = await leerFoto(ctx, Number(c.req.param('jornada')), c.req.param('archivo'))
    if (!f) return c.json({ error: 'No encontré la foto' }, 404)
    return new Response(new Uint8Array(f.bytes), { headers: { 'Content-Type': f.tipo, 'Cache-Control': 'private, max-age=86400' } })
  })

  if (!process.env.VITEST) iniciarVigilante(ctx)
}

const ORDEN: Record<NivelAlerta, number> = { info: 0, atencion: 1, grave: 2 }

/** Revisa las jornadas de hoy cada minuto y publica las alertas que aparecen (o que se agravan). */
export function iniciarVigilante(ctx: Contexto, cadaMs = 60_000): () => void {
  const activas = new Map<string, NivelAlerta>()
  let corriendo = false
  const revisar = async () => {
    if (corriendo) return
    corriendo = true
    try {
      const estado = await estadoVivo(ctx.database.db, fechaBA())
      const vistas = new Set<string>()
      for (const j of estado.jornadas) {
        for (const a of j.alertas) {
          vistas.add(a.clave)
          const antes = activas.get(a.clave)
          if (antes == null || ORDEN[a.nivel] > ORDEN[antes]) publicarAlerta(ctx, a)
          activas.set(a.clave, a.nivel)
        }
      }
      for (const clave of [...activas.keys()]) if (!vistas.has(clave)) activas.delete(clave)
    } catch (err) {
      ctx.log.error('Vigilante de En vivo', err)
    } finally {
      corriendo = false
    }
  }
  const timer = setInterval(() => void revisar(), cadaMs)
  timer.unref()
  return () => clearInterval(timer)
}

function publicarAlerta(ctx: Contexto, a: AlertaVivo) {
  ctx.bus.publicar({ canal: 'vivo', tipo: 'alerta', datos: { jornadaId: a.jornadaId, nivel: a.nivel, texto: a.texto, ts: new Date().toISOString() } })
}
