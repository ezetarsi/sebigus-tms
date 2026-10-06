/**
 * Los créditos del mapa en castellano. Los pide la licencia de los datos, así que se conservan los tres con sus
 * enlaces: OpenFreeMap (las teselas), OpenMapTiles (el esquema) y OpenStreetMap (los datos).
 *
 * OpenFreeMap los manda en inglés ("… Data from OpenStreetMap") en el TileJSON de su fuente vectorial, no en el
 * estilo. Si la fuente del estilo trae su propio `attribution`, MapLibre usa ése y no el del TileJSON: por eso se
 * reescribe el estilo al cargarlo (`setStyle(url, { transformStyle: creditosEnCastellano })`).
 */
import type { StyleSpecification } from 'maplibre-gl'

export const CREDITOS_MAPA =
  '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank">© OpenMapTiles</a> ' +
  'Datos de <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>'

const deOpenFreeMap = (direcciones: (string | undefined)[]) => direcciones.some((d) => d != null && /(^|\/\/|\.)openfreemap\.org\//.test(d))

/** El estilo con los créditos en castellano en las fuentes vectoriales de OpenFreeMap (no toca el original). */
export function creditosEnCastellano(_previo: StyleSpecification | undefined, estilo: StyleSpecification): StyleSpecification {
  const sources = Object.fromEntries(
    Object.entries(estilo.sources).map(([id, fuente]) => [
      id,
      fuente.type === 'vector' && deOpenFreeMap([fuente.url, ...(fuente.tiles ?? [])]) ? { ...fuente, attribution: CREDITOS_MAPA } : fuente,
    ]),
  )
  return { ...estilo, sources }
}
