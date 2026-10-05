/**
 * Server-Sent Events: /api/vivo?canales=plan:2026-10-06,vivo,pedidos
 * La web se suscribe y recibe lo que publican los demás módulos por el bus.
 */
import type { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'

export function registrarVivo(app: Hono<AppEnv>, ctx: Contexto): void {
  app.get('/api/vivo', requiereUsuario, (c) => {
    const canales = (c.req.query('canales') ?? 'vivo,pedidos').split(',').filter((s) => /^[\w:.-]{1,60}$/.test(s)).slice(0, 10)
    // Tiempo real: que nginx no junte los eventos en su búfer.
    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async (stream) => {
      let abierto = true
      const pendientes: string[] = []
      let despertar: (() => void) | null = null
      const quitar = ctx.bus.escuchar(canales, (e) => {
        pendientes.push(JSON.stringify(e))
        despertar?.()
      })
      stream.onAbort(() => {
        abierto = false
        despertar?.()
      })
      await stream.writeSSE({ event: 'hola', data: JSON.stringify({ canales }) })
      try {
        while (abierto) {
          if (!pendientes.length) {
            // Latido cada 25 s para que nginx y los celulares no corten la conexión.
            await new Promise<void>((ok) => {
              despertar = ok
              setTimeout(ok, 25_000)
            })
            despertar = null
            if (!pendientes.length && abierto) await stream.writeSSE({ event: 'latido', data: String(Date.now()) })
          }
          while (pendientes.length && abierto) await stream.writeSSE({ event: 'evento', data: pendientes.shift()! })
        }
      } finally {
        quitar()
      }
    })
  })
}
