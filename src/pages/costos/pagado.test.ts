import { describe, expect, it } from 'vitest'
import { cambiosPagado, formPagado } from './pagado'

const libre = { servicio: false, extra: false, fin: false }

describe('lo que se pagó de verdad: qué se manda al guardar', () => {
  it('una extra que sólo se calcula ($0) no se precarga ni se manda si el analista carga sólo el servicio', () => {
    // Citación de Odoo sin servicio, con la llegada de las 14:00 por defecto: la fila dice extra $0, pero no hay nada guardado.
    const inicial = formPagado({ servicio: null, extra: null, fin: null, finDeOdoo: false }, 'Observación de Odoo')
    expect(inicial).toEqual({ servicio: '', extra: '', fin: '', nota: 'Observación de Odoo' })
    expect(cambiosPagado(inicial, { ...inicial, servicio: '$ 650.000' }, libre)).toEqual({ cambios: { costoRealServicio: 650_000 } })
    // Sólo la nota: la observación de Odoo que se mostraba no viaja si no se tocó.
    expect(cambiosPagado(inicial, { ...inicial, nota: 'Factura 0001-123' }, libre)).toEqual({ cambios: { notas: 'Factura 0001-123' } })
    expect(cambiosPagado(inicial, inicial, libre)).toEqual({ cambios: {} })
  })

  it('arranca con lo guardado; lo que se vacía se borra (vuelve a mandar Odoo) y lo bloqueado no viaja', () => {
    const inicial = formPagado({ servicio: 676_141, extra: 67_614.1, fin: '16:30', finDeOdoo: true }, null)
    expect(inicial).toEqual({ servicio: '676.141', extra: '67.614,1', fin: '16:30', nota: '' })
    expect(cambiosPagado(inicial, { ...inicial, extra: ' ' }, libre)).toEqual({ cambios: { costoRealExtra: null } })
    expect(cambiosPagado(inicial, { ...inicial, servicio: '700000', fin: '17:00' }, { servicio: true, extra: false, fin: true })).toEqual({ cambios: {} })
    expect(cambiosPagado(inicial, { ...inicial, fin: '17:15 ' }, libre)).toEqual({ cambios: { fin: '17:15' } })
  })

  it('un importe que no se entiende no se manda (no se borra lo que había): se avisa', () => {
    const inicial = formPagado({ servicio: 600_000, extra: null, fin: null, finDeOdoo: false }, null)
    expect(cambiosPagado(inicial, { ...inicial, servicio: '680 mil' }, libre)).toEqual({ error: expect.stringContaining('servicio') })
    expect(cambiosPagado(inicial, { ...inicial, extra: 'abc' }, libre)).toEqual({ error: expect.stringContaining('extra') })
  })
})
