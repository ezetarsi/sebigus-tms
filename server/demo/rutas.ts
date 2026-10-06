/**
 * La API del modo demo (la atiende siempre la app real: el despachador le manda /api/demo/*).
 *
 *   GET  /api/demo/estado                     ¿está prendida para esta sesión?; con la demo prendida, su reloj y un resumen
 *   POST /api/demo/prender                    (admin, analista) esta sesión pasa a la demo
 *   POST /api/demo/apagar                     esta sesión vuelve a lo real
 *   POST /api/demo/escenarios/:nombre         dia-completo | pedidos-nuevos | armar-dia | camiones-en-viaje
 *   POST /api/demo/reiniciar                  borra la base de la demo y vuelve a la demo vacía
 *   PUT  /api/demo/reloj                      { velocidad?: 1 | 5 | 20, pausado?: boolean }
 *
 * Los escenarios, el reinicio y el reloj sólo con la demo prendida en esta sesión.
 */
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import { z } from 'zod'
import { COOKIE, requiereChofer, requiereRol, requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import { ErrorDemo } from './escenarios'
import type { ModoDemo } from './modo'

const esquemaReloj = z.object({ velocidad: z.union([z.literal(1), z.literal(5), z.literal(20)]).optional(), pausado: z.boolean().optional() })

export function registrarDemo(app: Hono<AppEnv>, ctx: Contexto): void {
  // En la app de la demo, sólo la hora de la demo para la app del chofer (sus marcas y su GPS van con ese reloj).
  if (ctx.esDemo) {
    const relojDemo = ctx.relojDemo
    if (relojDemo) app.get('/api/chofer/reloj', requiereChofer(), (c) => c.json(relojDemo()))
    return
  }
  // El resto, sólo en la app real (la de la demo no tiene modo demo propio).
  const modo = ctx.demo
  if (!modo) return

  const token = (c: Context<AppEnv>) => getCookie(c, COOKIE)
  const responder = (fn: (c: Context<AppEnv>, m: ModoDemo) => Promise<Response>) => async (c: Context<AppEnv>) => {
    try {
      return await fn(c, modo)
    } catch (err) {
      if (err instanceof ErrorDemo) return c.json({ error: err.message }, err.status)
      throw err
    }
  }
  const conDemo: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!(await modo.usuarioEnDemo(token(c)))) return c.json({ error: 'Prendé el modo demo primero.' }, 409)
    await next()
  }
  const estado = (c: Context<AppEnv>) => modo.estadoPara(token(c), c.get('usuario')!)

  app.get(
    '/api/demo/estado',
    requiereUsuario,
    responder(async (c) => c.json(await estado(c))),
  )

  app.post(
    '/api/demo/prender',
    requiereRol('analista'),
    responder(async (c, m) => {
      const t = token(c)
      if (!t) return c.json({ error: 'Tenés que ingresar.' }, 401)
      await m.prender(t, c.get('usuario')!)
      return c.json(await estado(c))
    }),
  )

  app.post(
    '/api/demo/apagar',
    requiereUsuario,
    responder(async (c, m) => {
      const t = token(c)
      if (!t) return c.json({ error: 'Tenés que ingresar.' }, 401)
      await m.apagar(t, c.get('usuario')!)
      return c.json(await estado(c))
    }),
  )

  app.post(
    '/api/demo/escenarios/:nombre',
    requiereRol('analista'),
    conDemo,
    responder(async (c, m) => {
      const u = c.get('usuario')!
      const nombre = c.req.param('nombre')
      let resultado: unknown
      if (nombre === 'dia-completo') resultado = await m.diaCompleto(u)
      else if (nombre === 'pedidos-nuevos') resultado = await m.pedidosNuevos()
      else if (nombre === 'armar-dia') resultado = await m.armarDia(u)
      else if (nombre === 'camiones-en-viaje') resultado = await m.camionesEnViaje()
      else return c.json({ error: 'No conozco ese escenario.' }, 404)
      return c.json({ resultado, estado: await estado(c) })
    }),
  )

  app.post(
    '/api/demo/reiniciar',
    requiereRol('analista'),
    conDemo,
    responder(async (c, m) => {
      await m.reiniciarDemo()
      return c.json(await estado(c))
    }),
  )

  app.put(
    '/api/demo/reloj',
    requiereRol('analista'),
    conDemo,
    responder(async (c, m) => {
      const b = esquemaReloj.safeParse(await c.req.json().catch(() => null))
      if (!b.success) return c.json({ error: 'Velocidad inválida (1, 5 o 20).' }, 400)
      await m.reloj(b.data)
      return c.json(await estado(c))
    }),
  )
}
