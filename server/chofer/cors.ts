/**
 * CORS de la app Android: la web empaquetada corre en https://localhost (Capacitor, esquema https)
 * o capacitor://localhost y habla con https://tms.sebigus.com.ar. Sólo para /api/chofer/* (el
 * chofer entra con su token en el header Authorization, no con cookies). El resto de la API no se
 * abre a ningún otro origen.
 */
import { cors } from 'hono/cors'

export const ORIGENES_APP_CHOFER = ['https://localhost', 'capacitor://localhost']

export function corsChofer() {
  return cors({
    origin: ORIGENES_APP_CHOFER,
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type'],
    maxAge: 86_400,
  })
}
