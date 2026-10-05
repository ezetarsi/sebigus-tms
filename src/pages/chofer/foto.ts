/**
 * La foto del celular pesa 3–8 MB: se achica en el teléfono (lado mayor 1600 px, JPEG) antes de
 * guardarla en la cola. Se sigue leyendo bien el remito y sube rápido con poca señal.
 */
export async function achicarFoto(archivo: File | Blob, ladoMax = 1600, calidad = 0.72): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(archivo, { imageOrientation: 'from-image' } as ImageBitmapOptions)
    const escala = Math.min(1, ladoMax / Math.max(bitmap.width, bitmap.height))
    const w = Math.round(bitmap.width * escala)
    const h = Math.round(bitmap.height * escala)
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const g = canvas.getContext('2d')
    if (!g) return archivo
    g.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', calidad))
    return blob && blob.size < archivo.size ? blob : archivo
  } catch {
    // Formato que el navegador no sabe abrir (HEIC en algunos): va como vino.
    return archivo
  }
}
