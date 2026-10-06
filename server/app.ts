/**
 * La aplicación Hono: identidad, módulos de la API, errores y (en producción) el cliente estático.
 */
import { Hono } from 'hono'
import { cargarIdentidad, registrarAuth, soloDeEstaPagina } from './auth'
import { corsChofer } from './chofer/cors'
import type { AppEnv, Contexto } from './contexto'
import { MODULOS } from './modulos'
import { registerStatic } from './static'

export function crearApp(ctx: Contexto): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  // Cada pedido queda anotado mientras corre: al apagarse, el servidor lo espera antes de cerrar la
  // base (confirmar un plan escribe en Odoo y después guarda los ids). Lo que llega cuando ya se está
  // apagando no empieza: 503, como el que da nginx mientras el TMS reinicia.
  app.use('*', async (c, next) => {
    const trabajos = ctx.trabajos
    if (!trabajos) return next()
    if (trabajos.cerrando) {
      c.header('Connection', 'close')
      c.header('Retry-After', '5')
      return c.json({ error: 'El TMS se está reiniciando: probá de nuevo en unos segundos.' }, 503)
    }
    return trabajos.atender(next)
  })

  app.use('*', async (c, next) => {
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'same-origin')
    c.header('X-Frame-Options', 'SAMEORIGIN')
    if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'no-store')
  })

  // La app Android (https://localhost) habla con la API: CORS sólo para /api/chofer/* y antes que todo.
  app.use('/api/chofer/*', corsChofer())
  // CSRF: lo que escribe con la cookie de sesión tiene que salir de esta misma página.
  app.use('/api/*', soloDeEstaPagina(ctx))
  app.use('/api/*', cargarIdentidad(ctx))
  registrarAuth(app, ctx)
  for (const registrar of MODULOS) registrar(app, ctx)

  app.all('/api/*', (c) => c.json({ error: 'No existe ese recurso' }, 404))

  app.onError((err, c) => {
    ctx.log.error(`${c.req.method} ${c.req.path}`, err)
    return c.json({ error: 'Algo salió mal en el servidor. Ya quedó anotado.' }, 500)
  })

  if (ctx.config.isProduction) registerStatic(app, { staticDir: ctx.config.staticDir, log: ctx.log })
  return app
}
