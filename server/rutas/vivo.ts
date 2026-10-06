/**
 * Server-Sent Events: /api/vivo?canales=plan:2026-10-06,vivo,pedidos
 * La web se suscribe y recibe lo que publican los demás módulos por el bus.
 *
 * - La sesión se vuelve a revisar mientras el stream está abierto: si la persona salió, la
 *   desactivaron o le cambiaron la contraseña, el stream se corta (no sigue recibiendo datos).
 * - Al apagar el servidor (`cortarVivo`) todos los streams terminan: si no, `server.close()` los
 *   esperaría para siempre y cada reinicio caería en el corte forzado.
 */
import type { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { streamSSE } from 'hono/streaming'
import { COOKIE, requiereUsuario, usuarioDeCookie } from '../auth'
import type { AppEnv, Contexto } from '../contexto'

/** Cada cuánto se manda el latido (nginx y los celulares cortan las conexiones calladas) y cada cuánto se revisa la sesión. */
export const AJUSTES_VIVO = { latidoMs: 25_000, revalidarMs: 5_000 }

/** Los streams abiertos de cada contexto, con la cookie de su sesión. */
type Registro = { cortado: boolean; streams: Map<() => void, string | undefined> }
const registros = new WeakMap<Contexto, Registro>()
function registro(ctx: Contexto): Registro {
  let r = registros.get(ctx)
  if (!r) registros.set(ctx, (r = { cortado: false, streams: new Map() }))
  return r
}

/** Termina todos los streams abiertos y no deja abrir más (al apagar el servidor). */
export function cortarVivo(ctx: Contexto): void {
  const r = registro(ctx)
  r.cortado = true
  for (const cerrar of r.streams.keys()) cerrar()
}

/**
 * Termina los streams de una sesión (prendió o apagó el modo demo: lo que recibe ahora es de la otra base). La pestaña
 * se vuelve a conectar sola y el despachador la manda a donde corresponde.
 */
export function cortarVivoDeSesion(ctx: Contexto, token: string): void {
  for (const [cerrar, t] of registro(ctx).streams) if (t === token) cerrar()
}

export function registrarVivo(app: Hono<AppEnv>, ctx: Contexto): void {
  app.get('/api/vivo', requiereUsuario, (c) => {
    const canales = (c.req.query('canales') ?? 'vivo,pedidos').split(',').filter((s) => /^[\w:.-]{1,60}$/.test(s)).slice(0, 10)
    const token = getCookie(c, COOKIE)
    // Tiempo real: que nginx no junte los eventos en su búfer.
    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async (stream) => {
      const reg = registro(ctx)
      if (reg.cortado) return
      let abierto = true
      const pendientes: string[] = []
      let despertar: (() => void) | null = null
      const cerrar = () => {
        abierto = false
        despertar?.()
      }
      reg.streams.set(cerrar, token)
      const quitar = ctx.bus.escuchar(canales, (e) => {
        pendientes.push(JSON.stringify(e))
        despertar?.()
      })
      stream.onAbort(cerrar)
      let revisadaEn = Date.now()
      const sigueVigente = async (ya = false) => {
        if (!ya && Date.now() - revisadaEn < AJUSTES_VIVO.revalidarMs) return true
        revisadaEn = Date.now()
        try {
          // En la base de la demo no hay sesiones: la revisa la app real (que además mira que siga en modo demo).
          return ctx.identidad ? await ctx.identidad.sigueVigente(token) : !!(await usuarioDeCookie(ctx.database.db, token))
        } catch {
          return false
        }
      }
      try {
        await stream.writeSSE({ event: 'hola', data: JSON.stringify({ canales }) })
        while (abierto) {
          if (!pendientes.length) {
            let reloj: NodeJS.Timeout | undefined
            await new Promise<void>((ok) => {
              despertar = ok
              reloj = setTimeout(ok, AJUSTES_VIVO.latidoMs)
            })
            clearTimeout(reloj)
            despertar = null
            if (!abierto) break
            if (!pendientes.length) {
              if (!(await sigueVigente(true))) break
              await stream.writeSSE({ event: 'latido', data: String(Date.now()) })
              continue
            }
          }
          // Antes de mandar datos, la sesión tiene que seguir viva.
          if (!(await sigueVigente())) break
          while (pendientes.length && abierto) await stream.writeSSE({ event: 'evento', data: pendientes.shift()! })
        }
      } finally {
        quitar()
        reg.streams.delete(cerrar)
      }
    })
  })
}
