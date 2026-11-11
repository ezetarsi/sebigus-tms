/**
 * El código de la jornada a partir de lo que lee el escáner. El QR de la hoja de ruta trae el link de la app
 * (https://tms.sebigus.com.ar/chofer?codigo=123456: en el navegador lo abre la cámara del teléfono); también se
 * acepta el de otro servidor (pruebas) o el código pelado. Cualquier otra cosa no es un QR de una hoja.
 */
export function codigoDelQr(texto: string | null | undefined): string | null {
  const t = (texto ?? '').trim()
  if (!t) return null
  if (/^\d{6}$/.test(t)) return t
  try {
    const url = new URL(t)
    const c = url.searchParams.get('codigo')?.trim() ?? ''
    return /^\d{6}$/.test(c) ? c : null
  } catch {
    return null
  }
}
