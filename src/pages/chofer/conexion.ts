/**
 * Con quién habla la app del chofer. En el navegador, con la misma web (/api…). Dentro de la app
 * Android la web viene empaquetada (https://localhost) y habla con el servidor de verdad
 * (https://tms.sebigus.com.ar, o el que se configure en la pantalla del código).
 */
import { api, ErrorApi } from '@/lib/api'
import { esNativo } from './nativo'

export const API_POR_DEFECTO = (import.meta.env.VITE_API_CHOFER as string | undefined) ?? 'https://tms.sebigus.com.ar'
const CLAVE_API = 'tms:chofer:api'
const CLAVE_SESION = 'tms:chofer:sesion'

export type Sesion = { token: string; jornadaId: number; codigo: string }

function ls(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/** Origen de la API ('' = el mismo de la web). */
export function baseApi(): string {
  if (!esNativo()) return ''
  return (ls()?.getItem(CLAVE_API) || API_POR_DEFECTO).replace(/\/$/, '')
}

export function servidorConfigurado(): string {
  return ls()?.getItem(CLAVE_API) || API_POR_DEFECTO
}

/** Lo que se escribe en el diálogo "Servidor": sin esquema va https:// (si no, quedaba relativa a https://localhost). */
export function normalizarServidor(url: string): string {
  const u = url.trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(u) ? u : `https://${u}`
}

export function configurarServidor(url: string | null) {
  if (url?.trim()) ls()?.setItem(CLAVE_API, normalizarServidor(url))
  else ls()?.removeItem(CLAVE_API)
}

export function leerSesion(): Sesion | null {
  try {
    const s = JSON.parse(ls()?.getItem(CLAVE_SESION) ?? 'null') as Sesion | null
    return s?.token && s.jornadaId ? s : null
  } catch {
    return null
  }
}

export function guardarSesion(s: Sesion | null) {
  if (s) ls()?.setItem(CLAVE_SESION, JSON.stringify(s))
  else ls()?.removeItem(CLAVE_SESION)
}

/** Petición a la API del chofer con su token y un tiempo máximo (con poca señal, mejor cortar y reintentar). */
export function pedir<T>(ruta: string, opciones: { metodo?: string; cuerpo?: unknown; token?: string | null; ms?: number } = {}): Promise<T> {
  return api<T>(baseApi() + ruta, {
    method: opciones.metodo ?? (opciones.cuerpo === undefined ? 'GET' : 'POST'),
    body: opciones.cuerpo,
    chofer: opciones.token,
    signal: AbortSignal.timeout(opciones.ms ?? 20_000),
    credentials: 'omit',
  })
}

export function ingresar(codigo: string, nombre?: string) {
  return pedir<{ token: string; jornadaId: number }>('/api/chofer/ingresar', { cuerpo: { codigo, nombre: nombre?.trim() || undefined } })
}

export const esSinConexion = (e: unknown) => e instanceof ErrorApi && e.status === 0
export const esSinSesion = (e: unknown) => e instanceof ErrorApi && e.status === 401

/** Id para cada acción (idempotencia en el servidor). */
export function nuevoId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`
  }
}
