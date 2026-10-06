/**
 * El geocodificador de la demo: las direcciones son inventadas (server/demo/mundo.ts) y su punto ya se sabe (está en el
 * mundo del Odoo de la demo). No pregunta afuera: ni Georef ni Nominatim se enteran de la demo.
 */
import { normalizarClave } from '../geo/geocodificador'
import type { DireccionGeo, Geocodificador, ResultadoGeo } from '../geo/tipos'
import type { OdooDemo } from './odooDemo'

export class GeocodificadorDemo implements Geocodificador {
  constructor(private readonly odoo: Pick<OdooDemo, 'mundo'>) {}

  async geocodificar(d: DireccionGeo): Promise<ResultadoGeo | null> {
    const p = this.odoo.mundo.puntos[normalizarClave(d.texto)]
    if (!p) return null
    return { lat: p.lat, lng: p.lng, fuente: 'georef', precision: 'exacta', dudosa: false, normalizada: d.texto }
  }
}
