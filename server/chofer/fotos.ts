/**
 * Fotos que manda el chofer: los remitos firmados de cada entrega (una por remito, o varios en una), la del lugar
 * cuando no pudo entregar y el ticket del peaje. Quedan en ARCHIVOS_DIR/fotos/<jornada>/ y en la base va la ruta
 * relativa: las de las paradas en `fotos_paradas` (con la marca que las trajo), la del ticket en `gastos.comprobante`.
 *
 * Las fotos de una entrega llegan detrás de su marca, de a una (POST /api/chofer/paradas/:id/fotos, ver guardarFotoDeParada):
 * la entrega se cierra en cuanto hay un poco de señal y cada foto se reintenta sola. Una app vieja manda una sola foto
 * adentro de la marca: también se guarda acá (servicio.ts).
 *
 * Quién las ve: los usuarios logueados (/api/vivo/fotos/:jornada/:archivo) y el teléfono de esa jornada
 * (/api/chofer/fotos/:archivo), nadie más.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { ahoraDe, type Contexto } from '../contexto'
import type { Executor } from '../db/client'
import { destinos, eventos, fotosParadas, operacionesChofer, paradas } from '../db/schema'
import { MAX_FOTOS_POR_ENTREGA, textoSinFoto, type FotoChofer, type FotoParada, type SinFotoRemito, type TipoFoto } from '../../shared/chofer'

/** Una foto (la del remito sin achicar de una app vieja puede pesar varios MB). */
export const MAX_FOTO_BYTES = 12 * 1024 * 1024
/** La miniatura que hace el teléfono (unos pocos KB). */
export const MAX_MINIATURA_BYTES = 512 * 1024
/** Todas las fotos de una marca juntas (20 fotos achicadas pesan unos 6 MB). */
export const MAX_BYTES_POR_ENTREGA = 60 * 1024 * 1024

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

/** Lee el archivo y revisa que sea una foto de verdad y no pese de más. */
async function bytesDeFoto(archivo: File, max = MAX_FOTO_BYTES): Promise<{ bytes: Uint8Array; ext: string }> {
  if (archivo.size > max) throw new ErrorChofer(413, `La foto es demasiado grande (máximo ${Math.round(max / 1024 / 1024)} MB).`)
  const bytes = new Uint8Array(await archivo.arrayBuffer())
  const ext = tipoDeImagen(bytes)
  if (!ext) throw new ErrorChofer(400, 'El archivo no parece una foto.')
  return { bytes, ext }
}

async function escribir(ctx: Contexto, jornadaId: number, nombre: string, bytes: Uint8Array, ext: string): Promise<string> {
  const rel = path.posix.join('fotos', String(jornadaId), `${nombre.replace(/[^\w.-]/g, '_')}.${ext}`)
  const abs = path.join(ctx.config.archivosDir, ...rel.split('/'))
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, bytes)
  return rel
}

/** Guarda una imagen hecha acá (la de la demo): revisa que sea una foto y devuelve su ruta y lo que pesa. */
export async function guardarBytesDeFoto(ctx: Contexto, jornadaId: number, nombre: string, bytes: Uint8Array): Promise<{ archivo: string; bytes: number }> {
  const ext = tipoDeImagen(bytes)
  if (!ext) throw new ErrorChofer(400, 'El archivo no parece una foto.')
  return { archivo: await escribir(ctx, jornadaId, nombre, bytes, ext), bytes: bytes.length }
}

/** Guarda la foto y devuelve la ruta relativa a ARCHIVOS_DIR ("fotos/12/gasto-<op>.jpg"). */
export async function guardarFoto(ctx: Contexto, jornadaId: number, nombre: string, archivo: File): Promise<string> {
  const { bytes, ext } = await bytesDeFoto(archivo)
  return escribir(ctx, jornadaId, nombre, bytes, ext)
}

const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' }

/** Lee una foto guardada (para el monitor y el teléfono de la jornada). null si no existe o la ruta es rara. */
export async function leerFoto(ctx: Contexto, jornadaId: number, archivo: string): Promise<{ bytes: Buffer; tipo: string } | null> {
  if (!Number.isInteger(jornadaId) || jornadaId <= 0) return null
  if (!/^[\w.-]{1,160}$/.test(archivo) || archivo.startsWith('.')) return null
  const abs = path.join(ctx.config.archivosDir, 'fotos', String(jornadaId), archivo)
  try {
    const bytes = await fs.readFile(abs)
    return { bytes, tipo: MIME[path.extname(archivo).slice(1).toLowerCase()] ?? 'application/octet-stream' }
  } catch {
    return null
  }
}

// ───────────────────────────── Las fotos de las paradas ─────────────────────────────

type FilaFoto = typeof fotosParadas.$inferSelect

/** El nombre del archivo dentro de la carpeta de su jornada ("fotos/12/x.jpg" → "x.jpg"). */
const nombreDe = (rel: string) => rel.split('/').pop() ?? rel

/** La URL de una foto para logística (pide sesión). */
export const urlFotoVivo = (rel: string | null | undefined): string | null => (rel ? `/api/vivo/${rel}` : null)

/** La URL de una foto para el teléfono de su jornada (pide su token). */
export const urlFotoChofer = (rel: string | null | undefined): string | null => (rel ? `/api/chofer/fotos/${nombreDe(rel)}` : null)

/** Lo que hace falta de la parada para armar sus fotos: la foto de antes (una sola, en la parada) y su estado. */
type ParadaConFoto = { id: number; jornadaId: number; foto: string | null; estado: string; salidaReal: Date | null }

/** Las fotos de cada parada, en orden (de la marca más vieja a la más nueva, y dentro de cada una, por su lugar). */
export async function filasDeFotos(db: Executor, paradaIds: number[]): Promise<Map<number, FilaFoto[]>> {
  const m = new Map<number, FilaFoto[]>()
  if (!paradaIds.length) return m
  const filas = await db
    .select()
    .from(fotosParadas)
    .where(inArray(fotosParadas.paradaId, paradaIds))
    .orderBy(asc(fotosParadas.ts), asc(fotosParadas.opId), asc(fotosParadas.orden))
  for (const f of filas) m.set(f.paradaId!, [...(m.get(f.paradaId!) ?? []), f])
  return m
}

/**
 * Las fotos de una parada como las ve logística: las de la tabla y, si es de antes, la que quedó en la parada (la
 * única foto del remito que mandaba la app vieja).
 */
export function fotosParaLogistica(p: ParadaConFoto, filas: FilaFoto[]): FotoParada[] {
  const fotos: FotoParada[] = filas.map((f) => ({ id: f.id, url: urlFotoVivo(f.archivo)!, mini: urlFotoVivo(f.miniatura), tipo: f.tipo, ts: f.ts.toISOString(), orden: f.orden }))
  if (p.foto && !filas.some((f) => f.archivo === p.foto)) {
    const tipo: TipoFoto = p.estado === 'no_entregada' ? 'no_entrega' : 'entrega'
    fotos.unshift({ id: -p.id, url: urlFotoVivo(p.foto)!, mini: null, tipo, ts: (p.salidaReal ?? new Date(0)).toISOString(), orden: 0 })
  }
  return fotos
}

/** Lo mismo, para el teléfono de la jornada (otras URL: piden su token). */
export function fotosParaChofer(p: ParadaConFoto, filas: FilaFoto[]): FotoChofer[] {
  const fotos: FotoChofer[] = filas.map((f) => ({ id: f.id, url: urlFotoChofer(f.archivo)!, mini: urlFotoChofer(f.miniatura), tipo: f.tipo }))
  if (p.foto && !filas.some((f) => f.archivo === p.foto)) fotos.unshift({ id: -p.id, url: urlFotoChofer(p.foto)!, mini: null, tipo: p.estado === 'no_entregada' ? 'no_entrega' : 'entrega' })
  return fotos
}

/**
 * Guarda las fotos que vinieron adentro de una marca (la app vieja manda una, como `foto`) con el id de esa marca.
 * Devuelve cuántas guardó. Si la misma marca llega otra vez no pasa por acá (la operación es idempotente).
 */
export async function guardarFotosDeMarca(
  ctx: Contexto,
  tx: Executor,
  m: { jornadaId: number; paradaId: number; opId: string; tipo: TipoFoto; ts: Date },
  archivos: File[],
): Promise<string[]> {
  if (archivos.length > MAX_FOTOS_POR_ENTREGA) throw new ErrorChofer(413, `Son demasiadas fotos (máximo ${MAX_FOTOS_POR_ENTREGA} por entrega).`)
  if (archivos.reduce((s, a) => s + a.size, 0) > MAX_BYTES_POR_ENTREGA) throw new ErrorChofer(413, 'Las fotos pesan demasiado juntas.')
  const guardadas: string[] = []
  for (const [orden, a] of archivos.entries()) {
    const { bytes, ext } = await bytesDeFoto(a)
    const archivo = await escribir(ctx, m.jornadaId, `parada-${m.paradaId}-${m.opId}-${orden}`, bytes, ext)
    await tx
      .insert(fotosParadas)
      .values({ jornadaId: m.jornadaId, paradaId: m.paradaId, opId: m.opId, orden, tipo: m.tipo, archivo, bytes: bytes.length, ts: m.ts })
      .onConflictDoNothing()
    guardadas.push(archivo)
  }
  return guardadas
}

export type DatosFoto = { opId: string; orden: number; total?: number | null }

export type ResultadoFoto = { ok: true; repetida: boolean; fotoId: number; paradaId: number; fotos: number; esperadas: number }

/**
 * Una foto de una entrega (o de un "no pude") que llega sola, detrás de su marca. La marca ya tiene que estar en el
 * servidor (la cola las manda en orden): de ahí sale de qué es la foto. Vale aunque la jornada ya haya terminado (es la
 * prueba de una entrega que ya se aceptó: el teléfono se quedó sin señal) y aunque una marca más nueva haya cambiado
 * la parada. Si llega dos veces, queda una.
 *
 * Con la foto del remito, la parada deja de estar "sin foto" (si alguien la había marcado así) y lo que se esperaba
 * nunca es menos que lo que llegó.
 */
export async function guardarFotoDeParada(
  ctx: Contexto,
  jornadaId: number,
  paradaId: number,
  d: DatosFoto,
  archivo: File,
  miniatura: File | null = null,
): Promise<ResultadoFoto> {
  const db = ctx.database.db
  if (!Number.isInteger(d.orden) || d.orden < 0 || d.orden >= MAX_FOTOS_POR_ENTREGA) throw new ErrorChofer(400, `Son demasiadas fotos (máximo ${MAX_FOTOS_POR_ENTREGA} por entrega).`)
  const r = await db.transaction(async (tx) => {
    const [marca] = await tx
      .select({ tipo: operacionesChofer.tipo, ts: operacionesChofer.ts })
      .from(operacionesChofer)
      .where(and(eq(operacionesChofer.id, d.opId), eq(operacionesChofer.jornadaId, jornadaId), eq(operacionesChofer.paradaId, paradaId), sql`${operacionesChofer.resultado} is not null`))
    if (!marca || (marca.tipo !== 'entregada' && marca.tipo !== 'no_entregada')) throw new ErrorChofer(409, 'Esta foto es de una entrega que logística no recibió.')
    const [p] = await tx
      .select({ id: paradas.id, estado: paradas.estado, fotosEsperadas: paradas.fotosEsperadas, sinFoto: paradas.sinFoto, nombre: destinos.nombre })
      .from(paradas)
      .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
      .where(and(eq(paradas.id, paradaId), eq(paradas.jornadaId, jornadaId)))
      .for('update', { of: paradas })
    if (!p) throw new ErrorChofer(404, 'Esa parada no es de tu jornada.')
    const [ya] = await tx.select({ id: fotosParadas.id }).from(fotosParadas).where(and(eq(fotosParadas.opId, d.opId), eq(fotosParadas.orden, d.orden)))
    const tipo: TipoFoto = marca.tipo === 'entregada' ? 'entrega' : 'no_entrega'
    if (ya) return { ok: true as const, repetida: true, fotoId: ya.id, paradaId, tipo, ...(await cuenta(tx, p.id, p.fotosEsperadas)), nombre: p.nombre, sacoSinFoto: false }
    const [{ bytes: pesan }] = await tx
      .select({ bytes: sql<number>`coalesce(sum(${fotosParadas.bytes}), 0)::float8` })
      .from(fotosParadas)
      .where(eq(fotosParadas.opId, d.opId))
    if (Number(pesan) + archivo.size > MAX_BYTES_POR_ENTREGA) throw new ErrorChofer(413, 'Las fotos de esta entrega pesan demasiado juntas.')
    const foto = await bytesDeFoto(archivo)
    const nombre = `parada-${paradaId}-${d.opId}-${d.orden}`
    const rel = await escribir(ctx, jornadaId, nombre, foto.bytes, foto.ext)
    // La miniatura es un lujo: si no sirve, la foto entra igual.
    const mini = miniatura ? await bytesDeFoto(miniatura, MAX_MINIATURA_BYTES).catch(() => null) : null
    const relMini = mini ? await escribir(ctx, jornadaId, `${nombre}.mini`, mini.bytes, mini.ext) : null
    const [fila] = await tx
      .insert(fotosParadas)
      .values({ jornadaId, paradaId, opId: d.opId, orden: d.orden, tipo, archivo: rel, miniatura: relMini, bytes: foto.bytes.length, ts: marca.ts, ...(ctx.reloj ? { recibido: ctx.reloj() } : {}) })
      .onConflictDoNothing()
      .returning({ id: fotosParadas.id })
    const c = await cuenta(tx, p.id, p.fotosEsperadas)
    // Con la foto del remito ya no es una entrega "sin foto"; y lo esperado nunca es menos que lo que llegó.
    const sacoSinFoto = tipo === 'entrega' && p.sinFoto != null && (p.estado === 'entregada' || p.estado === 'parcial')
    if (sacoSinFoto || c.fotos > c.esperadas) {
      await tx
        .update(paradas)
        .set({ ...(sacoSinFoto ? { sinFoto: null } : {}), fotosEsperadas: Math.max(c.fotos, c.esperadas) })
        .where(eq(paradas.id, p.id))
    }
    await tx.insert(eventos).values({ jornadaId, tipo: 'chofer.foto', entidad: 'parada', entidadId: String(paradaId), datos: { opId: d.opId, orden: d.orden, tipo, archivo: rel, bytes: foto.bytes.length } })
    return { ok: true as const, repetida: !fila, fotoId: fila?.id ?? 0, paradaId, tipo, fotos: c.fotos, esperadas: Math.max(c.fotos, c.esperadas), nombre: p.nombre, sacoSinFoto }
  })
  if (!r.repetida) {
    // A En vivo: el detalle de la jornada se vuelve a pedir y aparece la foto.
    const [p] = await db.select({ estado: paradas.estado }).from(paradas).where(eq(paradas.id, paradaId))
    ctx.bus.publicar({ canal: 'vivo', tipo: 'parada', datos: { jornadaId, paradaId, estado: p?.estado ?? '', ts: ahoraDe(ctx).toISOString(), foto: true } })
  }
  return { ok: true, repetida: r.repetida, fotoId: r.fotoId, paradaId, fotos: r.fotos, esperadas: r.esperadas }
}

/** Las fotos del remito que llegaron de la parada y las que se esperan. */
async function cuenta(tx: Executor, paradaId: number, esperadas: number): Promise<{ fotos: number; esperadas: number }> {
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(fotosParadas)
    .where(and(eq(fotosParadas.paradaId, paradaId), eq(fotosParadas.tipo, 'entrega')))
  return { fotos: Number(n), esperadas }
}

/** El aviso a En vivo de una entrega que se cerró sin la foto del remito. */
export function avisarSinFoto(ctx: Contexto, jornadaId: number, nombre: string, sinFoto: SinFotoRemito, ts: Date) {
  ctx.bus.publicar({ canal: 'vivo', tipo: 'alerta', datos: { jornadaId, nivel: 'atencion', texto: `Entregó en ${nombre} sin foto del remito: ${textoSinFoto(sinFoto)}`, ts: ts.toISOString() } })
}
