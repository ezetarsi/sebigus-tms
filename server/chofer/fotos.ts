/**
 * Fotos que manda el chofer (remito firmado, mercadería rechazada, ticket del peaje). Quedan en
 * ARCHIVOS_DIR/fotos/<jornada>/ y en la base va la ruta relativa.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Contexto } from '../contexto'

export const MAX_FOTO_BYTES = 12 * 1024 * 1024

export class ErrorChofer extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422,
    message: string,
  ) {
    super(message)
  }
}

/** Tipo de imagen por los primeros bytes (no confiamos en el nombre ni en el Content-Type). */
export function tipoDeImagen(b: Uint8Array): 'jpg' | 'png' | 'webp' | 'heic' | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n))
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'webp'
  if (b.length >= 12 && ascii(4, 4) === 'ftyp' && /^(heic|heix|mif1|msf1|hevc)$/.test(ascii(8, 4))) return 'heic'
  return null
}

/** Guarda la foto y devuelve la ruta relativa a ARCHIVOS_DIR ("fotos/12/parada-34-<op>.jpg"). */
export async function guardarFoto(ctx: Contexto, jornadaId: number, nombre: string, archivo: File): Promise<string> {
  if (archivo.size > MAX_FOTO_BYTES) throw new ErrorChofer(413, 'La foto es demasiado grande (máximo 12 MB).')
  const bytes = new Uint8Array(await archivo.arrayBuffer())
  const ext = tipoDeImagen(bytes)
  if (!ext) throw new ErrorChofer(400, 'El archivo no parece una foto.')
  const rel = path.posix.join('fotos', String(jornadaId), `${nombre.replace(/[^\w.-]/g, '_')}.${ext}`)
  const abs = path.join(ctx.config.archivosDir, ...rel.split('/'))
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, bytes)
  return rel
}

const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' }

/** Lee una foto guardada (para el monitor). null si no existe o la ruta es rara. */
export async function leerFoto(ctx: Contexto, jornadaId: number, archivo: string): Promise<{ bytes: Buffer; tipo: string } | null> {
  if (!/^[\w.-]{1,120}$/.test(archivo) || archivo.startsWith('.')) return null
  const abs = path.join(ctx.config.archivosDir, 'fotos', String(jornadaId), archivo)
  try {
    const bytes = await fs.readFile(abs)
    return { bytes, tipo: MIME[path.extname(archivo).slice(1).toLowerCase()] ?? 'application/octet-stream' }
  } catch {
    return null
  }
}
