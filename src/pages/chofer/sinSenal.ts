/**
 * Que /chofer abra aunque el navegador recargue la pestaña sin señal (el chofer la recarga, o Android la descartó
 * mientras usaba Waze o Maps): registra el service worker de public/sw-chofer.js, que guarda la página y sus
 * archivos. La ruta y lo que falta mandar ya están en el teléfono (almacen.ts, cola.ts).
 *
 * La versión del build va en la URL del service worker: con cada deploy cambia, el navegador instala el nuevo y
 * éste borra lo guardado de la versión anterior. La app Android no lo necesita (trae sus archivos adentro).
 */
import { esNativo } from './nativo'

declare const __VERSION_WEB__: string

/** La versión de este build (vite.config.ts); en los tests no hay. */
export const VERSION_WEB = typeof __VERSION_WEB__ === 'string' ? __VERSION_WEB__ : 'dev'
export const ALCANCE = '/chofer'
export const URL_SW = `/sw-chofer.js?v=${encodeURIComponent(VERSION_WEB)}`

/** Los archivos que usó la página y conviene guardar: los del mismo sitio, sin la API ni el propio service worker. */
export function recursosParaGuardar(urls: string[], origen: string): string[] {
  const salida = new Set<string>()
  for (const texto of urls) {
    let u: URL
    try {
      u = new URL(texto, origen)
    } catch {
      continue
    }
    if (!/^https?:$/.test(u.protocol) || u.origin !== origen || u.pathname === '/api' || u.pathname.startsWith('/api/') || u.pathname.startsWith('/sw-chofer.js')) continue
    salida.add(u.pathname + u.search)
  }
  return [...salida]
}

function cargados(): string[] {
  const deLaPagina = [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src], link[href]')].map((e) => ('src' in e ? e.src : e.href))
  return recursosParaGuardar([...performance.getEntriesByType('resource').map((e) => e.name), ...deLaPagina], location.origin)
}

let registrado = false

export function registrarSinSenal(): void {
  if (registrado || esNativo() || !('serviceWorker' in navigator) || !window.isSecureContext) return
  registrado = true
  // Lo que la página cargó antes de que el service worker la controlara (la primera vez): se lo pasa para que lo guarde.
  const avisar = (w: ServiceWorker | null | undefined) => w?.postMessage({ tipo: 'guardar', urls: cargados() })
  navigator.serviceWorker
    .register(URL_SW, { scope: ALCANCE })
    .then((reg) => {
      avisar(reg.installing ?? reg.waiting ?? reg.active)
      reg.addEventListener('updatefound', () => {
        const nuevo = reg.installing
        nuevo?.addEventListener('statechange', () => nuevo.state === 'activated' && avisar(nuevo))
      })
      // Las letras y el mapa terminan de bajar después de dibujar la pantalla.
      setTimeout(() => avisar(navigator.serviceWorker.controller ?? reg.active), 5000)
    })
    .catch(() => {
      /* sin service worker la app anda igual; sólo no abre si recargan sin señal */
    })
  navigator.serviceWorker.addEventListener('controllerchange', () => avisar(navigator.serviceWorker.controller))
}
