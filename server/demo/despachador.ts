/**
 * El despachador: está antes de las dos apps (la real y la de la demo) y decide a cuál va cada pedido.
 *
 *  - /api/auth/*, /api/demo/* y /api/usuarios* → siempre la real (la sesión, prender y apagar la demo, y las personas,
 *    que son las de verdad).
 *  - /api/chofer/* → la demo si el código de la jornada empieza con 9 (al ingresar) o el token del teléfono con
 *    PREFIJO_TOKEN_DEMO; si no, la real. Sin sesión de usuario: el chofer no tiene.
 *  - el resto de /api/* → la demo si la sesión (cookie) tiene la demo prendida; si no, la real.
 *  - lo que no es /api (la web) → la real.
 *
 * La identidad la autentica la app real (la sesión está en su base) y viaja a la de la demo en un header interno
 * firmado (CanalInterno). El despachador borra SIEMPRE ese header si viene de afuera, y lo vuelve a poner sólo cuando
 * manda el pedido a la demo: un cliente no puede hacerse pasar por nadie.
 */
import { ErrorDemo } from './escenarios'
import { HEADER_IDENTIDAD, type ModoDemo } from './modo'

type Fetch = (req: Request, env?: unknown) => Response | Promise<Response>

/** Lo que atiende siempre la app real, aunque la sesión esté en la demo. */
export function esDeLaReal(ruta: string): boolean {
  return /^\/api\/(auth|demo|usuarios)(\/|$)/.test(ruta)
}

/** Saca (y si hace falta, pone) el header del canal interno. Si los headers del pedido no se pueden cambiar, uno nuevo. */
function conCanal(req: Request, valor: string | null): Request {
  try {
    req.headers.delete(HEADER_IDENTIDAD)
    if (valor) req.headers.set(HEADER_IDENTIDAD, valor)
    if (req.headers.get(HEADER_IDENTIDAD) === valor) return req
  } catch {
    /* headers de sólo lectura: se arma otro pedido */
  }
  const h = new Headers(req.headers)
  h.delete(HEADER_IDENTIDAD)
  if (valor) h.set(HEADER_IDENTIDAD, valor)
  return new Request(req, { headers: h })
}

const json = (status: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })

export function crearDespachador(real: { fetch: Fetch }, modo: ModoDemo): Fetch {
  return async (entrada, env) => {
    const req = conCanal(entrada, null)
    let ruta: string
    try {
      ruta = new URL(req.url).pathname
    } catch {
      return real.fetch(req, env)
    }
    if (!ruta.startsWith('/api/') || esDeLaReal(ruta)) return real.fetch(req, env)
    let destino: Awaited<ReturnType<ModoDemo['destinoDe']>>
    try {
      destino = await modo.destinoDe(req, ruta)
    } catch (err) {
      // No se pudo saber (la base real no respondió): a la real, que contesta como siempre (o con su error).
      modo.log.error('Modo demo: no pude ver a dónde va el pedido', err)
      destino = null
    }
    if (!destino) return real.fetch(req, env)
    try {
      const base = await modo.asegurar()
      if (destino.usuario) await base.espejar(destino.usuario)
      modo.actividad()
      return base.app.fetch(conCanal(req, destino.usuario ? modo.canal.firmar(destino.usuario) : null), env)
    } catch (err) {
      if (err instanceof ErrorDemo) return json(err.status, { error: err.message })
      modo.log.error('Modo demo: no pude atender el pedido', err)
      return json(503, { error: 'La demo no está disponible en este momento: probá de nuevo en unos segundos.' })
    }
  }
}
