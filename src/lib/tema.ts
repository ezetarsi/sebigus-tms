/**
 * Tema claro/oscuro del TMS (independiente del sistema operativo, salvo que se elija 'system').
 * `aplicarTema` lo pone en <html data-theme> y avisa con el evento 'tms:tema'; `useTema` re-dibuja
 * a quien lo use (el botón del riel, los avisos) cada vez que cambia.
 *
 * El mapa tiene su propio tema (`temaMapa`): 'igual' sigue a la interfaz; 'dark' o 'light' lo fijan, así
 * se puede tener la interfaz oscura con el mapa claro (o al revés). Se guarda en este navegador y avisa con
 * el evento 'tms:tema-mapa'.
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

export type TemaMapa = 'igual' | 'dark' | 'light'
export const EVENTO_TEMA_MAPA = 'tms:tema-mapa'
const CLAVE_TEMA_MAPA = 'tms:tema-mapa'

/** Lo que eligió la persona para el mapa ('igual' = el de la interfaz). */
export function temaMapaGuardado(): TemaMapa {
  try {
    const v = localStorage.getItem(CLAVE_TEMA_MAPA)
    return v === 'dark' || v === 'light' ? v : 'igual'
  } catch {
    return 'igual'
  }
}

/** El tema con el que se dibuja el mapa ahora. */
export function temaMapaActual(): 'dark' | 'light' {
  const t = temaMapaGuardado()
  return t === 'igual' ? temaActual() : t
}

export function aplicarTemaMapa(t: TemaMapa): void {
  try {
    if (t === 'igual') localStorage.removeItem(CLAVE_TEMA_MAPA)
    else localStorage.setItem(CLAVE_TEMA_MAPA, t)
  } catch {
    /* modo privado: vale hasta recargar */
  }
  window.dispatchEvent(new CustomEvent(EVENTO_TEMA_MAPA, { detail: temaMapaActual() }))
}

/** Avisa cuando cambia el tema del mapa: porque se eligió otro, o porque cambió la interfaz y el mapa la sigue. */
export function suscribirTemaMapa(fn: () => void): () => void {
  window.addEventListener(EVENTO_TEMA_MAPA, fn)
  window.addEventListener(EVENTO_TEMA, fn)
  return () => {
    window.removeEventListener(EVENTO_TEMA_MAPA, fn)
    window.removeEventListener(EVENTO_TEMA, fn)
  }
}

/**
 * Deja el tema del mapa en <html data-mapa> y lo mantiene al día, para que el vidrio de los paneles se
 * ajuste a lo que tiene abajo (styles.css: con la interfaz oscura sobre un mapa claro, más tupido).
 */
export function reflejarTemaMapa(): () => void {
  const poner = () => {
    document.documentElement.dataset.mapa = temaMapaActual()
  }
  poner()
  return suscribirTemaMapa(poner)
}

/** El tema con el que se dibuja el mapa, como estado de React. */
export function useTemaMapa(): 'dark' | 'light' {
  return useSyncExternalStore(suscribirTemaMapa, temaMapaActual, () => 'dark')
}

/** Lo elegido para el mapa ('igual', 'dark' o 'light'), como estado de React (para el botón del riel). */
export function useTemaMapaElegido(): TemaMapa {
  return useSyncExternalStore(suscribirTemaMapa, temaMapaGuardado, () => 'igual')
}
