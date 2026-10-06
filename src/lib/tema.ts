/**
 * Tema claro/oscuro del TMS (independiente del sistema operativo, salvo que se elija 'system').
 * `aplicarTema` lo pone en <html data-theme> y avisa con el evento 'tms:tema'; `useTema` re-dibuja
 * a quien lo use (el botón del riel, los avisos) cada vez que cambia.
 */
import { useSyncExternalStore } from 'react'

export type Tema = 'dark' | 'light' | 'system'
export const EVENTO_TEMA = 'tms:tema'

export function temaEfectivo(t: Tema): 'dark' | 'light' {
  if (t !== 'system') return t
  return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export function aplicarTema(t: Tema): void {
  try {
    localStorage.setItem('tms:tema', t)
  } catch {
    /* modo privado */
  }
  const efectivo = temaEfectivo(t)
  document.documentElement.dataset.theme = efectivo
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', efectivo === 'dark' ? '#14161d' : '#f6f2ec')
  window.dispatchEvent(new CustomEvent(EVENTO_TEMA, { detail: efectivo }))
}

export function temaGuardado(): Tema {
  try {
    return (localStorage.getItem('tms:tema') as Tema) || 'dark'
  } catch {
    return 'dark'
  }
}

/** El tema que se ve ahora (el de <html data-theme>, que pone index.html antes de pintar y aplicarTema después). */
export function temaActual(): 'dark' | 'light' {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
}

/** Avisa cada vez que cambia el tema. Devuelve la función para dejar de escuchar. */
export function suscribirTema(fn: () => void): () => void {
  window.addEventListener(EVENTO_TEMA, fn)
  return () => window.removeEventListener(EVENTO_TEMA, fn)
}

/** El tema que se ve, como estado de React: el componente se vuelve a dibujar cuando cambia. */
export function useTema(): 'dark' | 'light' {
  return useSyncExternalStore(suscribirTema, temaActual, () => 'dark')
}
