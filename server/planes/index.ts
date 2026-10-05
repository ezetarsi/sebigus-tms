/**
 * API del planificador: el plan del día, sus jornadas, la asignación (con control de versión), la
 * matriz y el dibujo de las rutas, el sugerido, la confirmación y las hojas de ruta y de carga.
 *
 *   GET    /api/planes/:fecha                      plan del día (se crea si no existe)
 *   GET    /api/planes/:fecha/matriz               matriz depósito + destinos (para recalcular en la web)
 *   GET    /api/planes/:fecha/geometria            dibujo por calle de las vueltas guardadas
 *   POST   /api/planes/:fecha/geometria            { destinoIds, vuelve } dibujo por calle de una secuencia cualquiera
 *   PUT    /api/planes/:fecha/asignacion           guarda la asignación completa { version, jornadas }
 *   POST   /api/planes/:fecha/sugerir              propuesta del optimizador (no guarda)
 *   GET    /api/planes/:fecha/validar              errores y avisos antes de confirmar
 *   POST   /api/planes/:fecha/confirmar            { version } → códigos de chofer y escritura en Odoo
 *   POST   /api/planes/:fecha/borrador             vuelve a borrador (si no arrancó nada)
 *   POST   /api/planes/:fecha/jornadas             { vehiculoId } suma un camión
 *   POST   /api/planes/:fecha/citaciones           { desdeFecha? } trae las citaciones de Odoo
 *   PATCH  /api/planes/:fecha/jornadas/:id         edita la jornada
 *   DELETE /api/planes/:fecha/jornadas/:id         la quita (sus remitos vuelven a pendientes)
 *   GET    /api/planes/:fecha/jornadas/:id/hoja    ?tipo=ruta|carga
 */
import type { Context, Hono } from 'hono'
import { z } from 'zod'
import type { PedidoSugerir } from '../../shared/planes/tipos'
import { requiereRol, requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import { esquemaAsignacion, esquemaJornadasAsignacion, guardarAsignacion } from './asignacion'
import { matrizDelPlan } from './calculo'
import type { Autor } from './comun'
import { confirmarPlan, validar, volverABorrador } from './confirmar'
import { cargarDia, ErrorPlan } from './dia'
import { dibujarSecuencia, geometriaDelPlan } from './geometria'
import { hojaJornada } from './hojas'
import { agregarJornada, editarJornada, esquemaEditarJornada, quitarJornada, traerCitaciones } from './jornadas'
import { sugerir } from './sugerir'

type C = Context<AppEnv>

const autor = (c: C): Autor => ({ usuario: c.get('usuario')!, pestana: c.req.header('x-pestana')?.slice(0, 40) })

async function cuerpo<T>(c: C, esquema: z.ZodType<T>): Promise<T> {
  const r = esquema.safeParse(await c.req.json().catch(() => null))
  if (!r.success) throw new ErrorPlan(400, 'Datos inválidos', r.error.issues)
  return r.data
}

function id(c: C): number {
  const n = Number(c.req.param('id'))
  if (!Number.isInteger(n) || n <= 0) throw new ErrorPlan(400, 'Identificador inválido')
  return n
}

/** Envuelve una ruta: los ErrorPlan salen como { error, detalle } con su código. */
const ruta = (fn: (c: C) => Promise<Response>) => async (c: C) => {
  try {
    return await fn(c)
  } catch (err) {
    if (err instanceof ErrorPlan) return c.json({ error: err.message, detalle: err.detalle }, err.status)
    throw err
  }
}

const esquemaSugerir = z.object({
  modo: z.enum(['completar', 'reoptimizar', 'menos', 'orden']),
  jornadaIds: z.array(z.number().int().positive()).max(60).optional(),
  destinoIds: z.array(z.number().int().positive()).max(5000).optional(),
  asignacion: esquemaJornadasAsignacion.optional(),
}) satisfies z.ZodType<PedidoSugerir>

export function registrarPlanes(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db
  const dia = async (c: C) => (await cargarDia(db, c.req.param('fecha')!, c.get('usuario')?.id ?? null)).dto

  app.get('/api/planes/:fecha', requiereUsuario, ruta(async (c) => c.json(await dia(c))))

  app.get(
    '/api/planes/:fecha/matriz',
    requiereUsuario,
    ruta(async (c) => c.json(await matrizDelPlan(ctx, await dia(c)))),
  )

  app.get(
    '/api/planes/:fecha/geometria',
    requiereUsuario,
    ruta(async (c) => {
      const d = await dia(c)
      return c.json(await geometriaDelPlan(ctx, d.plan.id))
    }),
  )

  app.post(
    '/api/planes/:fecha/geometria',
    requiereUsuario,
    ruta(async (c) => {
      const b = await cuerpo(c, z.object({ destinoIds: z.array(z.number().int().positive()).min(1).max(300), vuelve: z.boolean() }))
      return c.json(await dibujarSecuencia(ctx, c.req.param('fecha')!, b))
    }),
  )

  app.put(
    '/api/planes/:fecha/asignacion',
    requiereRol('analista'),
    ruta(async (c) => {
      const b = await cuerpo(c, esquemaAsignacion)
      return c.json(await guardarAsignacion(ctx, c.req.param('fecha')!, b.version, b.jornadas, autor(c)))
    }),
  )

  app.post(
    '/api/planes/:fecha/sugerir',
    requiereRol('analista'),
    ruta(async (c) => c.json(await sugerir(ctx, c.req.param('fecha')!, await cuerpo(c, esquemaSugerir), autor(c)))),
  )

  app.get(
    '/api/planes/:fecha/validar',
    requiereUsuario,
    ruta(async (c) => c.json(await validar(ctx, c.req.param('fecha')!))),
  )

  app.post(
    '/api/planes/:fecha/confirmar',
    requiereRol('analista'),
    ruta(async (c) => {
      const b = await cuerpo(c, z.object({ version: z.number().int().min(1) }))
      return c.json(await confirmarPlan(ctx, c.req.param('fecha')!, b.version, autor(c)))
    }),
  )

  app.post(
    '/api/planes/:fecha/borrador',
    requiereRol('analista'),
    ruta(async (c) => {
      await volverABorrador(ctx, c.req.param('fecha')!, autor(c))
      return c.json(await dia(c))
    }),
  )

  app.post(
    '/api/planes/:fecha/jornadas',
    requiereRol('analista'),
    ruta(async (c) => {
      const b = await cuerpo(c, z.object({ vehiculoId: z.number().int().positive() }))
      await agregarJornada(ctx, c.req.param('fecha')!, b.vehiculoId, autor(c))
      return c.json(await dia(c))
    }),
  )

  app.post(
    '/api/planes/:fecha/citaciones',
    requiereRol('analista'),
    ruta(async (c) => {
      const b = await cuerpo(c, z.object({ desdeFecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }))
      const resultado = await traerCitaciones(ctx, c.req.param('fecha')!, autor(c), b.desdeFecha)
      return c.json({ resultado, dia: await dia(c) })
    }),
  )

  app.patch(
    '/api/planes/:fecha/jornadas/:id',
    requiereRol('analista'),
    ruta(async (c) => {
      await editarJornada(ctx, c.req.param('fecha')!, id(c), await cuerpo(c, esquemaEditarJornada), autor(c))
      return c.json(await dia(c))
    }),
  )

  app.delete(
    '/api/planes/:fecha/jornadas/:id',
    requiereRol('analista'),
    ruta(async (c) => {
      await quitarJornada(ctx, c.req.param('fecha')!, id(c), autor(c))
      return c.json(await dia(c))
    }),
  )

  app.get(
    '/api/planes/:fecha/jornadas/:id/hoja',
    requiereUsuario,
    ruta(async (c) => {
      const tipo = c.req.query('tipo') === 'carga' ? 'carga' : 'ruta'
      return c.json(await hojaJornada(db, c.req.param('fecha')!, id(c), tipo))
    }),
  )
}
