/**
 * fetch con JSON y errores legibles. Los errores de la API traen { error: "mensaje para la persona" }.
 */
export class ErrorApi extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detalle?: unknown,
  ) {
    super(message)
  }
}

type Opciones = Omit<RequestInit, 'body'> & { body?: unknown; chofer?: string | null }

/**
 * La sesión se cerró desde otro lado (Salir en otra pestaña, el admin la desactivó o le cambió la
 * contraseña, vencieron los 30 días): la API contesta 401. Se avisa con este evento y
 * ProveedorSesion vuelve a la pantalla de ingreso, en vez de dejar cada acción con un error.
 */
export const EVENTO_SIN_SESION = 'tms:sin-sesion'

/** ¿Este 401 quiere decir que la sesión ya no vale? (No: el chofer, que usa su token, ni una contraseña mal puesta al ingresar.) */
function esSesionCaida(ruta: string, chofer: string | null | undefined): boolean {
  return !chofer && !ruta.startsWith('/api/auth/ingresar') && !ruta.startsWith('/api/chofer/')
}

/** Lo que se muestra cuando el servidor no contesta (un 502/503/504 sin mensaje: reiniciando, actualizando, caído). */
export const SERVIDOR_CAIDO = 'El TMS no está respondiendo (se está actualizando o reiniciando). Probá de nuevo en un minuto.'

export async function api<T = unknown>(ruta: string, opciones: Opciones = {}): Promise<T> {
  const { body, chofer, headers, ...resto } = opciones
  const h = new Headers(headers)
  if (body !== undefined && !(body instanceof FormData)) h.set('Content-Type', 'application/json')
  if (chofer) h.set('Authorization', `Chofer ${chofer}`)
  let r: Response
  try {
    r = await fetch(ruta, {
      credentials: 'same-origin',
      ...resto,
      headers: h,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    })
  } catch {
    throw new ErrorApi('No hay conexión con el servidor. Revisá internet y probá de nuevo.', 0)
  }
  const texto = await r.text()
  let datos: unknown = null
  try {
    datos = texto ? JSON.parse(texto) : null
  } catch {
    datos = texto
  }
  if (!r.ok) {
    if (r.status === 401 && esSesionCaida(ruta, chofer) && typeof window !== 'undefined') window.dispatchEvent(new Event(EVENTO_SIN_SESION))
    const msg = (datos as { error?: string } | null)?.error ?? (r.status >= 502 && r.status <= 504 ? SERVIDOR_CAIDO : `Error ${r.status}`)
    throw new ErrorApi(msg, r.status, (datos as { detalle?: unknown } | null)?.detalle)
  }
  return datos as T
}

export const get = <T>(ruta: string) => api<T>(ruta)
export const post = <T>(ruta: string, body?: unknown) => api<T>(ruta, { method: 'POST', body: body ?? {} })
export const put = <T>(ruta: string, body?: unknown) => api<T>(ruta, { method: 'PUT', body: body ?? {} })
export const patch = <T>(ruta: string, body?: unknown) => api<T>(ruta, { method: 'PATCH', body: body ?? {} })
export const del = <T>(ruta: string) => api<T>(ruta, { method: 'DELETE' })
