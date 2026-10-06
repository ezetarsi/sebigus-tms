import { describe, expect, it } from 'vitest'
import { CAPA_PUNTOS, clicParaMarcar, type ClicMapa, type MapaConsultable } from './clic'

/** Un mapa con un punto de destino dibujado en (100, 100), y los dos oyentes en el orden de MapLibre. */
function escena() {
  const mapa: MapaConsultable = {
    getLayer: (id) => (id === CAPA_PUNTOS ? {} : undefined),
    queryRenderedFeatures: (p) => (Math.hypot(p.x - 100, p.y - 100) < 7 ? [{ properties: { id: 2 } }] : []),
  }
  const estado = { elegidoId: 1 as number, pendiente: null as { lat: number; lng: number } | null }
  // CapasDestinos: un clic sobre un punto elige ese destino (y descarta el punto pendiente).
  const elegirPunto = (e: ClicMapa) => {
    if (mapa.queryRenderedFeatures(e.point, { layers: [CAPA_PUNTOS] }).length) {
      estado.elegidoId = 2
      estado.pendiente = null
    }
  }
  const marcar = clicParaMarcar(mapa, (p) => (estado.pendiente = p))
  const clic = (e: ClicMapa) => [elegirPunto, marcar].forEach((f) => f(e))
  return { estado, clic }
}

describe('clic en el mapa de Destinos con un destino sin punto elegido', () => {
  it('sobre el punto de otro destino: lo elige, sin dejarle un punto nuevo', () => {
    const { estado, clic } = escena()
    clic({ point: { x: 102, y: 99 }, lngLat: { lat: -34.6, lng: -58.4 } })
    expect(estado).toEqual({ elegidoId: 2, pendiente: null })
  })

  it('en otro lado: marca ahí el destino elegido', () => {
    const { estado, clic } = escena()
    clic({ point: { x: 300, y: 40 }, lngLat: { lat: -34.61, lng: -58.42 } })
    expect(estado).toEqual({ elegidoId: 1, pendiente: { lat: -34.61, lng: -58.42 } })
  })
})
