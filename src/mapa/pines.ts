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

/** Medidas del pin en el SVG (px de pantalla con escala 1). La punta está en (20, 47,5); debajo, la sombra. */
export const ANCHO_PIN = 40
export const ALTO_PIN = 50
const DEBAJO_DE_LA_PUNTA = ALTO_PIN - 47.5
/** La cabeza: centro a 29,5 de la punta y radio 14. */
const ALTO_CABEZA = 29.5
const RADIO_CABEZA = 14

/**
 * Tamaño por bultos, en escalones. Cada escalón es una imagen dibujada justo de su tamaño y en la densidad de la
 * pantalla: si el mapa achica una imagen (icon-size) lo hace sin suavizar y las diagonales quedan escalonadas.
 */
const ESCALONES = [
  { desde: 0, escala: 0.62 },
  { desde: 20, escala: 0.74 },
  { desde: 80, escala: 0.86 },
  { desde: 200, escala: 1 },
]
/** Con el mouse encima, un 30 % más grande. */
const AGRANDAR_HOVER = 1.3

export function svgPin(tipo: TipoPin, aviso: AvisoPin = 'nada', ancho = ANCHO_PIN * 2, alto = ALTO_PIN * 2): string {
  const color = tipo === 'expreso' ? COLOR_EXPRESO : COLOR_CLIENTE
  const insignia =
    aviso === 'nada'
      ? ''
      : `<circle cx="32" cy="7" r="6.5" fill="${INSIGNIA[aviso].color}" stroke="#ffffff" stroke-width="2"/>` +
        `<g fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${INSIGNIA[aviso].glifo}</g>`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${ancho}" height="${alto}" viewBox="0 0 ${ANCHO_PIN} ${ALTO_PIN}">` +
    // La sombra en el piso, debajo de la punta.
    `<ellipse cx="20" cy="47.6" rx="6" ry="2" fill="#000000" fill-opacity="0.28"/>` +
    // La gota: cabeza redonda (centro 20,18; radio 14) y lados apenas cóncavos hasta la punta.
    `<path d="M20 47.5 Q17.2 39.5 7.74 24.76 A14 14 0 1 1 32.26 24.76 Q22.8 39.5 20 47.5 Z" fill="${color}" stroke="#ffffff" stroke-width="2.5" stroke-linejoin="round"/>` +
    `<g transform="translate(12.5 10.5) scale(0.625)" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${GLIFO[tipo]}</g>` +
    insignia +
    `</svg>`
  )
}

/** El pin como imagen (fuera del mapa, como en la leyenda: un SVG en <img> se ve nítido a cualquier tamaño). */
export const urlPin = (tipo: TipoPin, aviso: AvisoPin = 'nada', ancho?: number, alto?: number) =>
  'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgPin(tipo, aviso, ancho, alto))

const idPin = (tipo: TipoPin, aviso: AvisoPin, escalon: number, hover: boolean) => `tms-pin-${tipo}-${aviso}-${escalon}${hover ? '-hover' : ''}`

const TODOS = (['cliente', 'expreso'] as const).flatMap((tipo) =>
  (['nada', 'revisar', 'reintento'] as const).flatMap((aviso) => ESCALONES.flatMap((_, escalon) => [false, true].map((hover) => ({ tipo, aviso, escalon, hover })))),
)

/** Un valor por escalón de bultos (expresión `step` de MapLibre). */
function porEscalon(valor: (escala: number) => unknown): unknown[] {
  const [primero, ...resto] = ESCALONES
  return ['step', ['get', 'bultos'], valor(primero.escala), ...resto.flatMap((e) => [e.desde, valor(e.escala)])]
}

/**
 * El nombre de la imagen según las propiedades del punto (`expreso`, `reintento`, `revisar`, `bultos`), para
 * `icon-image`. El rojo (no se entregó) le gana al naranja (revisar).
 */
const imagen = (hover: boolean) =>
  [
    'concat',
    'tms-pin-',
    ['case', ['get', 'expreso'], 'expreso', 'cliente'],
    '-',
    ['case', ['get', 'reintento'], 'reintento', ['get', 'revisar'], 'revisar', 'nada'],
    '-',
    ['step', ['get', 'bultos'], '0', ...ESCALONES.slice(1).flatMap((e, i) => [e.desde, String(i + 1)])],
    hover ? '-hover' : '',
  ] as unknown as string
export const IMAGEN_PIN = imagen(false)
export const IMAGEN_PIN_HOVER = imagen(true)

/** Cuánto bajar la imagen (anclada abajo, sin icon-size) para que la punta, y no la sombra, caiga en el punto. */
export const BAJAR_PIN = porEscalon((e) => ['literal', [0, DEBAJO_DE_LA_PUNTA * e]]) as unknown as [number, number]
export const BAJAR_PIN_HOVER = porEscalon((e) => ['literal', [0, DEBAJO_DE_LA_PUNTA * e * AGRANDAR_HOVER]]) as unknown as [number, number]

/** Dónde va un texto pegado a la derecha de la cabeza del pin, en em de 11 px: la cabeza sube y se ensancha con el tamaño. */
export const AL_LADO_PIN = porEscalon((e) => ['literal', [(RADIO_CABEZA * e + 3) / 11, -(ALTO_CABEZA * e) / 11]]) as unknown as [number, number]

/** La densidad de la pantalla (cambia al mover la ventana a otro monitor o con el zoom del navegador). */
function useDensidad(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1)
  useEffect(() => {
    let mq: MediaQueryList | null = null
    const cambio = () => {
      setDpr(window.devicePixelRatio || 1)
      escuchar()
    }
    const escuchar = () => {
      mq?.removeEventListener('change', cambio)
      mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      mq.addEventListener('change', cambio)
    }
    escuchar()
    return () => mq?.removeEventListener('change', cambio)
  }, [])
  return dpr
}

/**
 * Pone las imágenes de los pines en el estilo del mapa: cada escalón (y su versión agrandada) dibujado justo de su
 * tamaño en píxeles de la pantalla, así el mapa no tiene que escalarlas. Se vuelven a poner con cada cambio de
 * estilo (que las borra) y de densidad de pantalla. Devuelve true cuando están todas: recién ahí se pueden montar
 * las capas que las usan.
 */
export function usePines(): boolean {
  const { mapa, version } = useMapa()
  const dpr = useDensidad()
  const clave = `${version}@${dpr}`
  const [listas, setListas] = useState('')
  useEffect(() => {
    if (!mapa || !version) return
    let vivo = true
    Promise.all(
      TODOS.map(
        ({ tipo, aviso, escalon, hover }) =>
          new Promise<void>((resolver) => {
            const id = idPin(tipo, aviso, escalon, hover)
            const escala = ESCALONES[escalon].escala * (hover ? AGRANDAR_HOVER : 1)
            const ancho = Math.round(ANCHO_PIN * escala * dpr)
            const alto = Math.round(ALTO_PIN * escala * dpr)
            const img = new Image(ancho, alto)
            img.onload = () => {
              if (vivo) {
                // Con otra densidad la imagen vieja tiene otro tamaño: se reemplaza.
                if (mapa.hasImage(id)) mapa.removeImage(id)
                mapa.addImage(id, img, { pixelRatio: dpr })
              }
              resolver()
            }
            img.onerror = () => resolver()
            img.src = urlPin(tipo, aviso, ancho, alto)
          }),
      ),
    ).then(() => {
      if (vivo) setListas(clave)
    })
    return () => {
      vivo = false
    }
  }, [mapa, version, dpr, clave])
  return listas === clave && version > 0
}
