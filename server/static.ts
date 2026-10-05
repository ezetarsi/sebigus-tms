/**
 * Archivos estáticos del cliente (STATIC_DIR = dist/) en producción + fallback SPA.
 *  - /assets/* (con hash de Vite) → Cache-Control: public, max-age=31536000, immutable
 *  - index.html                   → no-cache
 *  - resto (favicon, theme-init)  → revalidar con ETag
 * Comprime (br/gzip) una sola vez por archivo y lo guarda en memoria.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import type { Hono } from 'hono'
import type { AppEnv } from './contexto'
import type { Logger } from './log'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
}

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.map', '.webmanifest', '.svg', '.txt', '.xml', '.ttf', '.otf', '.wasm'])
const MAX_CACHED_BYTES = 8 * 1024 * 1024
const MIN_COMPRESS_BYTES = 1024

type CachedFile = {
  mtimeMs: number
  size: number
  etag: string
  body: Buffer
  br?: Buffer
  gzip?: Buffer
}

export type StaticOptions = { staticDir: string; log: Logger }

export function registerStatic(app: Hono<AppEnv>, { staticDir, log }: StaticOptions): void {
  const root = path.resolve(staticDir)
  const cache = new Map<string, CachedFile>()
  let warnedMissing = false

  function load(file: string, stat: fs.Stats): CachedFile {
    const hit = cache.get(file)
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit
    const body = fs.readFileSync(file)
    const entry: CachedFile = {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      etag: `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
      body,
    }
    if (stat.size <= MAX_CACHED_BYTES) cache.set(file, entry)
    return entry
  }

  /** Ruta segura dentro de root, `'hidden'` si pide algo que nunca se sirve, o null si es inválida. */
  function resolveSafe(pathname: string): string | 'hidden' | null {
    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      return null
    }
    if (decoded.includes('\0')) return null
    // Nunca: archivos/carpetas ocultos (.env, .git…), ":" (streams alternativos de NTFS como
    // "index.html::$DATA", unidades de Windows) ni "\" (separador en Windows).
    if (decoded.includes(':') || decoded.includes('\\')) return 'hidden'
    if (decoded.split('/').some((seg) => seg.startsWith('.'))) return 'hidden'
    const full = path.resolve(root, '.' + path.posix.normalize('/' + decoded))
    if (full !== root && !full.startsWith(root + path.sep)) return null
    return full
  }

  function statFile(file: string): fs.Stats | null {
    try {
      const st = fs.statSync(file)
      return st.isFile() ? st : null
    } catch {
      return null
    }
  }

  function serve(file: string, stat: fs.Stats, reqHeaders: Headers, method: string): Response {
    const ext = path.extname(file).toLowerCase()
    const rel = path.relative(root, file).split(path.sep).join('/')
    const entry = load(file, stat)
    const headers = new Headers()
    headers.set('Content-Type', MIME[ext] ?? 'application/octet-stream')
    headers.set('ETag', entry.etag)
    if (rel === 'index.html') headers.set('Cache-Control', 'no-cache')
    else if (rel.startsWith('assets/')) headers.set('Cache-Control', 'public, max-age=31536000, immutable')
    else headers.set('Cache-Control', 'public, max-age=0, must-revalidate')

    const inm = reqHeaders.get('if-none-match')
    if (inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === entry.etag)) {
      return new Response(null, { status: 304, headers })
    }

    let body = entry.body
    if (COMPRESSIBLE.has(ext) && entry.size >= MIN_COMPRESS_BYTES) {
      headers.set('Vary', 'Accept-Encoding')
      const accept = (reqHeaders.get('accept-encoding') ?? '').toLowerCase()
      if (/\bbr\b/.test(accept)) {
        entry.br ??= zlib.brotliCompressSync(entry.body, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.size },
        })
        body = entry.br
        headers.set('Content-Encoding', 'br')
      } else if (/\bgzip\b/.test(accept)) {
        entry.gzip ??= zlib.gzipSync(entry.body, { level: 9 })
        body = entry.gzip
        headers.set('Content-Encoding', 'gzip')
      }
    }
    headers.set('Content-Length', String(body.length))
    return new Response(method === 'HEAD' ? null : new Uint8Array(body), { status: 200, headers })
  }

  app.on(['GET', 'HEAD'], '*', async (c, next) => {
    const pathname = c.req.path
    if (pathname === '/api' || pathname.startsWith('/api/')) return next()
    const file = resolveSafe(pathname.endsWith('/') ? pathname + 'index.html' : pathname)
    if (!file) return c.text('Solicitud inválida', 400)
    if (file === 'hidden') return c.text('No encontrado', 404)

    const stat = statFile(file)
    if (stat) return serve(file, stat, c.req.raw.headers, c.req.method)

    // Rutas con extensión que no existen (ej. un /assets/viejo.js) → 404 real, no la SPA.
    const last = pathname.split('/').pop() ?? ''
    if (last.includes('.')) return c.text('No encontrado', 404)

    // Fallback SPA: cualquier otra ruta la resuelve el router del cliente.
    const index = path.join(root, 'index.html')
    const indexStat = statFile(index)
    if (!indexStat) {
      if (!warnedMissing) {
        warnedMissing = true
        log.warn(`No encontré ${index}. ¿Corriste "npm run build"?`)
      }
      return c.text('Falta el build del cliente. Corré "npm run build" y reiniciá el servidor.', 503)
    }
    return serve(index, indexStat, c.req.raw.headers, c.req.method)
  })
}
