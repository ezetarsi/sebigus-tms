/**
 * Versión nueva del TMS con una pestaña abierta desde antes: las secciones se cargan a demanda
 * (archivos con hash en /assets) y, si el de la versión vieja ya no está (o el servidor se está
 * reiniciando y nginx contesta la página de "próximamente"), el import falla. En vez de dejar la
 * pantalla en blanco, la página se recarga UNA vez y queda en la versión nueva. Si vuelve a fallar
 * enseguida, no se recarga en bucle: se muestra el aviso con el botón (shell/AtajaErrores).
 */

const CLAVE = 'tms:recarga-por-version'
/** Dentro de este tiempo desde la última recarga automática, no se recarga otra vez. */
export const VENTANA_RECARGA_MS = 60_000

type Almacen = Pick<Storage, 'getItem' | 'setItem'>
export type EntornoRecarga = { almacen: () => Almacen | null; recargar: () => void; ahora: () => number }

const entornoReal: EntornoRecarga = {
  almacen: () => (typeof sessionStorage === 'undefined' ? null : sessionStorage),
  recargar: () => location.reload(),
  ahora: () => Date.now(),
}

let recargando = false

/** Recarga la página si no se recargó sola hace poco. true = se está recargando. */
export function recargarUnaVez(e: EntornoRecarga = entornoReal): boolean {
  if (recargando) return true
  try {
    const almacen = e.almacen()
    if (!almacen) return false
    const antes = Number(almacen.getItem(CLAVE) ?? 0)
    if (antes && e.ahora() - antes < VENTANA_RECARGA_MS) return false
    almacen.setItem(CLAVE, String(e.ahora()))
  } catch {
    // Sin sessionStorage no hay cómo saber si ya se recargó: mejor el aviso que un bucle.
    return false
  }
  recargando = true
  e.recargar()
  return true
}

/** Para los tests. */
export function _reiniciarRecarga() {
  recargando = false
}

/**
 * Envuelve el import() de una sección: si falla (o Vite lo dio por perdido), recarga una vez y la
 * promesa queda esperando la recarga (no se ve ningún error). Si ya se recargó hace poco, el
 * error sigue hasta el AtajaErrores.
 */
export async function cargarConRecarga<T>(cargar: () => Promise<T>, e: EntornoRecarga = entornoReal): Promise<T> {
  let modulo: T | undefined
  try {
    modulo = await cargar()
  } catch (err) {
    if (recargarUnaVez(e)) return new Promise<T>(() => {})
    throw err
  }
  if (modulo === undefined || modulo === null) {
    // Vite devuelve undefined cuando alguien llamó preventDefault en vite:preloadError (ver abajo).
    if (recargarUnaVez(e)) return new Promise<T>(() => {})
    throw new Error('No se pudo cargar esta sección del TMS.')
  }
  return modulo
}

/** Vite avisa con `vite:preloadError` cuando no puede traer un archivo de una sección: recarga una vez. */
export function escucharErroresDeCarga(): void {
  window.addEventListener('vite:preloadError', (ev) => {
    if (recargarUnaVez()) ev.preventDefault()
  })
}
