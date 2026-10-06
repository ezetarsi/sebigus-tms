/*
 * Service worker de la app del chofer (/chofer en el navegador; la app Android no lo usa).
 *
 * Guarda la página de /chofer y sus archivos para que, si el navegador recarga la pestaña sin señal (el chofer
 * la recarga, o Android la descartó mientras usaba Waze o Maps), la app abra igual: la ruta y lo que falta mandar
 * ya están en el teléfono (IndexedDB) y salen solos cuando vuelve la señal.
 *
 *  - Sólo /chofer (scope): la web de logística no pasa por acá. La API nunca se guarda ni se toca.
 *  - La página: primero la red (con un plazo corto); sin señal, la guardada. Nunca guarda otra cosa que la app (la
 *    página de "próximamente" de nginx durante un deploy no pisa la guardada).
 *  - /assets/* (con hash, no cambian): primero lo guardado. Lo demás: primero la red.
 *  - Versionado: la página lo registra como /sw-chofer.js?v=<versión del build>. Un deploy nuevo cambia la URL, se
 *    instala el nuevo, guarda la página nueva y borra lo de la versión anterior.
 */
'use strict'

const VERSION = new URL(self.location.href).searchParams.get('v') || 'dev'
const PREFIJO = 'tms-chofer-'
const CACHE = PREFIJO + VERSION
const PAGINA = '/chofer'
/** Cuánto se espera a la red antes de abrir la página guardada (señal que va y viene). */
const PLAZO_PAGINA_MS = 4000
const PLAZO_ARCHIVO_MS = 6000
/**
 * Se busca sólo por la dirección: el servidor de desarrollo contesta "Vary: Origin" y el pedido de un módulo trae
 * Origin (el que guardó el service worker no), así que con Vary nunca encontraría nada.
 */
const SIN_VARY = { ignoreVary: true }

const esApi = (u) => u.pathname === '/api' || u.pathname.startsWith('/api/')
const esPropio = (u) => /^https?:$/.test(u.protocol) && u.origin === self.location.origin && !esApi(u) && !u.pathname.startsWith('/sw-chofer.js')
const esHtml = (r) => (r.headers.get('content-type') || '').includes('text/html')
/** La app y no otra página (la de "próximamente" de nginx, un error del proxy): tiene el <div id="root">. */
const esLaApp = (texto) => texto.includes('id="root"')
const guardable = (r) => !!r && r.ok && r.type === 'basic' && !esHtml(r)

/** Que el service worker no se duerma antes de terminar de guardar (si el evento ya terminó, se guarda igual). */
function extender(e, promesa) {
  try {
    e.waitUntil(promesa)
  } catch {
    /* el evento ya terminó */
  }
  return promesa
}

function conPlazo(promesa, ms) {
  return new Promise((ok, mal) => {
    const t = setTimeout(() => mal(new Error('plazo')), ms)
    promesa.then(
      (v) => (clearTimeout(t), ok(v)),
      (e) => (clearTimeout(t), mal(e)),
    )
  })
}

/** La página y los archivos que nombra (en producción: /assets/index-<hash>.js y .css). */
async function guardarPagina(cache) {
  const r = await fetch(PAGINA, { cache: 'reload', credentials: 'same-origin' })
  const texto = r.ok ? await r.text() : ''
  if (!esLaApp(texto)) throw new Error('No pude bajar la app del chofer')
  await cache.put(PAGINA, new Response(texto, { headers: { 'content-type': 'text/html; charset=utf-8' } }))
  const urls = new Set()
  for (const m of texto.matchAll(/\s(?:src|href)="([^"]+)"/g)) {
    const u = new URL(m[1], self.location.origin)
    if (esPropio(u)) urls.add(u.pathname + u.search)
  }
  await guardar(cache, [...urls], true)
}

/** Guarda lo que falta. Con `todo`, si alguno no baja, falla (la instalación se reintenta después). */
async function guardar(cache, urls, todo = false) {
  await Promise.all(
    urls.map(async (url) => {
      if (await cache.match(url, SIN_VARY)) return
      try {
        const r = await fetch(url, { credentials: 'same-origin' })
        if (!guardable(r)) throw new Error(`${url}: ${r.status}`)
        await cache.put(url, r)
      } catch (e) {
        if (todo) throw e
      }
    }),
  )
}

self.addEventListener('install', (e) => {
  self.skipWaiting()
  e.waitUntil(caches.open(CACHE).then(guardarPagina))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith(PREFIJO) && k !== CACHE) await caches.delete(k)
      await self.clients.claim()
    })(),
  )
})

// La página manda lo que ya cargó antes de que este service worker la controlara (el código de /chofer, el mapa, las letras).
self.addEventListener('message', (e) => {
  const d = e.data
  if (!d || d.tipo !== 'guardar' || !Array.isArray(d.urls)) return
  const urls = d.urls.filter((x) => typeof x === 'string').map((x) => new URL(x, self.location.origin)).filter(esPropio).map((u) => u.pathname + u.search)
  e.waitUntil(caches.open(CACHE).then((c) => guardar(c, urls)))
})

/** La página de /chofer: la de la red si llega a tiempo y es la app; si no, la guardada. */
async function pagina(e) {
  const cache = await caches.open(CACHE)
  const red = fetch(e.request).then(async (r) => {
    const texto = r.ok ? await r.clone().text() : ''
    return { r, app: esLaApp(texto), texto }
  })
  red.catch(() => {})
  try {
    const { r, app, texto } = await conPlazo(red, PLAZO_PAGINA_MS)
    if (app) {
      extender(e, cache.put(PAGINA, new Response(texto, { headers: { 'content-type': 'text/html; charset=utf-8' } })))
      return r
    }
    // "Próximamente" (deploy) o un error: si hay app guardada, mejor esa (anda sin el servidor).
    return (await cache.match(PAGINA, SIN_VARY)) || r
  } catch {
    const guardada = await cache.match(PAGINA, SIN_VARY)
    if (guardada) return guardada
    try {
      return (await red).r
    } catch {
      return sinCopia()
    }
  }
}

/** /assets/* no cambia nunca (el nombre lleva el hash): lo guardado primero. */
async function inmutable(e) {
  const cache = await caches.open(CACHE)
  const guardado = await cache.match(e.request, SIN_VARY)
  if (guardado) return guardado
  const r = await fetch(e.request)
  if (guardable(r)) extender(e, cache.put(e.request, r.clone()))
  return r
}

/** Lo demás (íconos, y en desarrollo los módulos de Vite): la red primero, lo guardado si no hay señal. */
async function primeroLaRed(e) {
  const cache = await caches.open(CACHE)
  const red = fetch(e.request).then((r) => {
    if (guardable(r)) extender(e, cache.put(e.request, r.clone()).catch(() => {}))
    return r
  })
  red.catch(() => {})
  try {
    return await conPlazo(red, PLAZO_ARCHIVO_MS)
  } catch {
    const guardado = await cache.match(e.request, SIN_VARY)
    if (guardado) return guardado
    return red
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return
  const u = new URL(req.url)
  if (!esPropio(u)) return
  if (req.mode === 'navigate') return e.respondWith(pagina(e))
  if (u.pathname.startsWith('/assets/')) return e.respondWith(inmutable(e))
  e.respondWith(primeroLaRed(e))
})

/** La primera vez sin señal (todavía no hay nada guardado): un aviso en castellano en vez del dinosaurio. */
function sinCopia() {
  const html = `<!doctype html><html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#14161d"><title>Rutas Sebigus · Sin señal</title>
<style>body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:#14161d;color:#e8e8ef;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;text-align:center;padding:24px;box-sizing:border-box}
main{max-width:22rem}.tira{height:4px;width:80px;margin:0 auto 24px;border-radius:9px;background:linear-gradient(90deg,#df1484 0 25%,#00a8e2 25% 50%,#41ab34 50% 75%,#f08a01 75%)}
h1{font-size:1.6rem;margin:0 0 8px}p{color:#a9abb9;font-size:1.1rem;line-height:1.45;margin:0 0 24px}
button{height:56px;width:100%;border:0;border-radius:16px;background:#df1484;color:#fff;font-size:1.15rem;font-weight:700}</style></head>
<body><main><div class="tira"></div><h1>No hay señal</h1><p>La primera vez hace falta internet para abrir la app. Después anda sin señal.</p><button onclick="location.reload()">Probar de nuevo</button></main></body></html>`
  return new Response(html, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}
