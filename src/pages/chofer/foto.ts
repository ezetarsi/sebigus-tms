/**
 * La foto del celular pesa 3–8 MB: se achica en el teléfono (lado mayor 1600 px, JPEG 0,7) antes de
 * guardarla en la cola. El remito se sigue leyendo bien (letra chica y firma incluidas) y sube rápido
 * con poca señal (unos 200–400 KB). Además se hace una miniatura (320 px, unos KB) para las listas de
 * logística: así nadie baja la foto entera para ver un cuadradito.
 */

/** Lado mayor de la foto que se guarda (px) y su calidad JPEG. */
export const LADO_FOTO = 1600
export const CALIDAD_FOTO = 0.7
const LADO_MINIATURA = 320
const CALIDAD_MINIATURA = 0.6

async function reescalar(archivo: Blob, ladoMax: number, calidad: number): Promise<Blob | null> {
  const bitmap = await createImageBitmap(archivo, { imageOrientation: 'from-image' } as ImageBitmapOptions)
  try {
    const escala = Math.min(1, ladoMax / Math.max(bitmap.width, bitmap.height))
    const w = Math.max(1, Math.round(bitmap.width * escala))
    const h = Math.max(1, Math.round(bitmap.height * escala))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const g = canvas.getContext('2d')
    if (!g) return null
    // Fondo blanco: una foto con transparencia (una captura PNG) no queda negra en JPEG.
    g.fillStyle = '#fff'
    g.fillRect(0, 0, w, h)
    g.drawImage(bitmap, 0, 0, w, h)
    return await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', calidad))
  } finally {
    bitmap.close()
  }
}

export async function achicarFoto(archivo: File | Blob, ladoMax = LADO_FOTO, calidad = CALIDAD_FOTO): Promise<Blob> {
  try {
    const blob = await reescalar(archivo, ladoMax, calidad)
    return blob && blob.size < archivo.size ? blob : archivo
  } catch {
    // Formato que el navegador no sabe abrir (HEIC en algunos): va como vino.
    return archivo
  }
}

/** La miniatura (null si el navegador no puede abrir la foto: la foto va igual). */
export async function hacerMiniatura(foto: Blob): Promise<Blob | null> {
  try {
    return await reescalar(foto, LADO_MINIATURA, CALIDAD_MINIATURA)
  } catch {
    return null
  }
}

export type FotoLista = { foto: Blob; miniatura: Blob | null }

/** Lo que pasa con cada foto que saca el operario: achicarla y hacer su miniatura. */
export async function prepararFoto(archivo: File | Blob): Promise<FotoLista> {
  const foto = await achicarFoto(archivo)
  return { foto, miniatura: await hacerMiniatura(foto) }
}
