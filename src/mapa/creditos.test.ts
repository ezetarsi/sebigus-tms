import type { StyleSpecification } from 'maplibre-gl'
import { describe, expect, it } from 'vitest'
import { CREDITOS_MAPA, creditosEnCastellano } from './creditos'

// Como vienen los estilos de OpenFreeMap (dark y positron): los créditos en inglés están en el TileJSON de
// https://tiles.openfreemap.org/planet, no en el estilo.
const estilo = (): StyleSpecification => ({
  version: 8,
  sources: {
    ne2_shaded: { type: 'raster', tiles: ['https://tiles.openfreemap.org/natural_earth/ne2sr/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 6 },
    openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
  },
  layers: [{ id: 'fondo', type: 'background' }],
})

describe('créditos del mapa', () => {
  it('dicen "Datos de OpenStreetMap" y conservan los tres créditos con sus enlaces', () => {
    expect(CREDITOS_MAPA).not.toMatch(/Data from/)
    expect(CREDITOS_MAPA.replace(/<[^>]+>/g, '')).toBe('OpenFreeMap © OpenMapTiles Datos de OpenStreetMap')
    for (const enlace of ['https://openfreemap.org', 'https://www.openmaptiles.org/', 'https://www.openstreetmap.org/copyright']) expect(CREDITOS_MAPA).toContain(`href="${enlace}"`)
  })

  it('la fuente vectorial de OpenFreeMap lleva los créditos en castellano (mandan sobre los del TileJSON)', () => {
    const r = creditosEnCastellano(undefined, estilo())
    expect(r.sources.openmaptiles).toEqual({ type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: CREDITOS_MAPA })
    // El relieve de Natural Earth no trae créditos: queda igual.
    expect(r.sources.ne2_shaded).toEqual(estilo().sources.ne2_shaded)
    expect(r.layers).toEqual(estilo().layers)
  })

  it('no toca el estilo original ni las fuentes que no son de OpenFreeMap', () => {
    const original = estilo()
    original.sources.otra = { type: 'vector', url: 'https://ejemplo.com/teselas', attribution: 'Otros datos' }
    const copia = structuredClone(original)
    const r = creditosEnCastellano(undefined, original)
    expect(original).toEqual(copia)
    expect(r.sources.otra).toEqual(copia.sources.otra)
  })
})
