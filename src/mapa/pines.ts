/**
 * Pines de los destinos: una gota del color del tipo (magenta el cliente de reparto propio, celeste el expreso)
 * con su ícono adentro, los mismos de lucide que usa la lista (caja y camión), y una insignia arriba a la derecha
 * cuando hay algo que mirar (naranja: revisar la ubicación; rojo: no se entregó la vez anterior). Van como
 * imágenes del estilo de MapLibre (capas symbol), dibujadas a doble resolución.
 */
import { useEffect, useState } from 'react'
import { useMapa } from './Mapa'

export const COLOR_CLIENTE = '#df1484'
export const COLOR_EXPRESO = '#00a8e2'
export const COLOR_REVISAR = '#f08a01'
export const COLOR_REINTENTO = '#ef4444'

/** Trazos de lucide (24 × 24): package y truck. */
const GLIFO = {
  cliente:
    '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/>' +
    '<path d="M12 22V12"/><polyline points="3.29 7 12 12 20.71 7"/><path d="m7.5 4.27 9 5.15"/>',
  expreso:
    '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/>' +
    '<path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/>' +
    '<circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
}

/** Lo de adentro de la insignia: un signo de exclamación (revisar) o la flecha de volver a intentar (lucide rotate-ccw). */
const INSIGNIA = {
  revisar: { color: COLOR_REVISAR, glifo: '<path d="M32 3.6v3.6"/><path d="M32 10.2h.01"/>' },
  reintento: {
    color: COLOR_REINTENTO,
    glifo: '<g transform="translate(27.4 2.4) scale(0.38)" stroke-width="5"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></g>',
  },
}

export type TipoPin = keyof typeof GLIFO
export type AvisoPin = 'nada' | keyof typeof INSIGNIA

/** Medidas del pin (unidades del SVG = píxeles con icon-size 1). La punta está en (20, 47.5). */
export const ANCHO_PIN = 40
export const ALTO_PIN = 50
/** Cuánto hay que bajar la imagen (anclada abajo) para que la punta, y no la sombra, caiga en el punto. */
export const BAJAR_PIN = ALTO_PIN - 47.5

export function svgPin(tipo: TipoPin, aviso: AvisoPin = 'nada'): string {
  const color = tipo === 'expreso' ? COLOR_EXPRESO : COLOR_CLIENTE
  const insignia =
    aviso === 'nada'
      ? ''
      : `<circle cx="32" cy="7" r="6.5" fill="${INSIGNIA[aviso].color}" stroke="#ffffff" stroke-width="2"/>` +
        `<g fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${INSIGNIA[aviso].glifo}</g>`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${ANCHO_PIN * 2}" height="${ALTO_PIN * 2}" viewBox="0 0 ${ANCHO_PIN} ${ALTO_PIN}">` +
    // La sombra en el piso, debajo de la punta.
    `<ellipse cx="20" cy="47.6" rx="6" ry="2" fill="#000000" fill-opacity="0.28"/>` +
    // La gota: cabeza redonda (centro 20,18; radio 14) y lados apenas cóncavos hasta la punta.
    `<path d="M20 47.5 Q17.2 39.5 7.74 24.76 A14 14 0 1 1 32.26 24.76 Q22.8 39.5 20 47.5 Z" fill="${color}" stroke="#ffffff" stroke-width="2.5" stroke-linejoin="round"/>` +
    `<g transform="translate(12.5 10.5) scale(0.625)" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${GLIFO[tipo]}</g>` +
    insignia +
    `</svg>`
  )
}

export const urlPin = (tipo: TipoPin, aviso: AvisoPin = 'nada') => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgPin(tipo, aviso))

export const idPin = (tipo: TipoPin, aviso: AvisoPin) => `tms-pin-${tipo}-${aviso}`

const TODOS: [TipoPin, AvisoPin][] = (['cliente', 'expreso'] as const).flatMap((t) => (['nada', 'revisar', 'reintento'] as const).map((a) => [t, a] as [TipoPin, AvisoPin]))

/**
 * El nombre de la imagen según las propiedades del punto (`expreso`, `reintento`, `revisar`), para `icon-image`.
 * El rojo (no se entregó) le gana al naranja (revisar).
 */
export const IMAGEN_PIN = [
  'concat',
  'tms-pin-',
  ['case', ['get', 'expreso'], 'expreso', 'cliente'],
  '-',
  ['case', ['get', 'reintento'], 'reintento', ['get', 'revisar'], 'revisar', 'nada'],
] as unknown as string

/** Tamaño por bultos (de 25 a 40 px de ancho). */
export const TAMANO_PIN = ['interpolate', ['linear'], ['get', 'bultos'], 1, 0.62, 40, 0.74, 150, 0.86, 400, 1] as unknown as number

/**
 * Dónde va un texto pegado a la derecha de la cabeza del pin, en em de 11 px, con los mismos escalones que
 * TAMANO_PIN: la cabeza (centro a 29,5 del piso, radio 14) sube y se ensancha con el tamaño.
 */
export const AL_LADO_PIN = [
  'interpolate', ['linear'], ['get', 'bultos'],
  1, ['literal', [1.06, -1.66]],
  40, ['literal', [1.22, -1.98]],
  150, ['literal', [1.37, -2.31]],
  400, ['literal', [1.55, -2.68]],
] as unknown as [number, number]

/**
 * Pone las imágenes de los pines en el estilo del mapa (y otra vez con cada cambio de estilo, que las borra).
 * Devuelve true cuando están todas: recién ahí se pueden montar las capas que las usan.
 */
export function usePines(): boolean {
  const { mapa, version } = useMapa()
  const [listas, setListas] = useState(0)
  useEffect(() => {
    if (!mapa || !version) return
    let vivo = true
    const faltan = TODOS.filter(([t, a]) => !mapa.hasImage(idPin(t, a)))
    if (!faltan.length) {
      setListas(version)
      return
    }
    Promise.all(
      faltan.map(
        ([t, a]) =>
          new Promise<void>((resolver) => {
            const img = new Image(ANCHO_PIN * 2, ALTO_PIN * 2)
            img.onload = () => {
              if (vivo && !mapa.hasImage(idPin(t, a))) mapa.addImage(idPin(t, a), img, { pixelRatio: 2 })
              resolver()
            }
            img.onerror = () => resolver()
            img.src = urlPin(t, a)
          }),
      ),
    ).then(() => {
      if (vivo) setListas(version)
    })
    return () => {
      vivo = false
    }
  }, [mapa, version])
  return listas === version && version > 0
}
