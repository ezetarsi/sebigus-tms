/**
 * Logística ve las fotos de cada entrega (miniaturas que abren el visor) y nota cuándo se entregó sin la foto del
 * remito y por qué, en En vivo (la tabla del camión) y en Planificar (la ruta y el detalle de la parada).
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { EntregaParada, FotoParada } from '@shared/chofer'
import { LineaEntrega } from '../planificar/Entregas'
import { FotosDeLaParada, FotosEnFila, paraElVisor, SinFoto } from './FotosParada'

const foto = (id: number, tipo: FotoParada['tipo'] = 'entrega', mini = true): FotoParada => ({
  id,
  url: `/api/vivo/fotos/7/parada-3-op-${id}.jpg`,
  mini: mini ? `/api/vivo/fotos/7/parada-3-op-${id}.mini.jpg` : null,
  tipo,
  ts: '2026-10-06T13:32:00.000Z',
  orden: id,
})
const entrega = (p: Partial<EntregaParada>): EntregaParada => ({
  id: 3,
  destinoId: 30,
  estado: 'entregada',
  nombre: 'Juguetería A',
  direccion: 'Av. A 100',
  llegadaReal: '2026-10-06T13:10:00.000Z',
  salidaReal: '2026-10-06T13:32:00.000Z',
  receptor: 'Juan',
  motivo: null,
  nota: null,
  bultos: 15,
  bultosEntregados: 15,
  remitos: [],
  fotos: [],
  fotosEsperadas: 0,
  sinFoto: null,
  ...p,
})
const html = <P extends object>(c: (props: P) => React.ReactNode, props: P) => renderToStaticMarkup(createElement(c as React.FC<P>, props))

describe('las fotos de una parada para logística', () => {
  it('en la fila: las miniaturas (la de la foto chica si la hay), "+N" y las que faltan llegar', () => {
    const p = entrega({ fotos: [foto(1), foto(2, 'entrega', false), foto(3), foto(4)], fotosEsperadas: 5 })
    const h = html(FotosEnFila, { p, nombre: p.nombre })
    expect(h).toContain('src="/api/vivo/fotos/7/parada-3-op-1.mini.jpg"')
    // Sin miniatura (la app vieja), la foto entera.
    expect(h).toContain('src="/api/vivo/fotos/7/parada-3-op-2.jpg"')
    expect(h).toContain('+2')
    expect(h).toContain('1 llegando')
  })

  it('entregada sin foto del remito: se nota, con el motivo', () => {
    const p = entrega({ sinFoto: { motivo: 'sin_firma' } })
    expect(html(SinFoto, { p })).toContain('sin foto del remito')
    expect(html(SinFoto, { p, conMotivo: true })).toContain('Entregado sin foto del remito: No le firmaron el remito')
    // Sin fotos, la fila no muestra miniaturas.
    expect(html(FotosEnFila, { p, nombre: p.nombre })).toBe('')
    const detalle = html(FotosDeLaParada, { p, nombre: p.nombre })
    expect(detalle).toContain('Entregado sin foto del remito: <b>No le firmaron el remito</b>')
    // En la ruta de Planificar.
    expect(html(LineaEntrega, { e: p, alAbrir: () => {} })).toContain('sin foto')
  })

  it('en el detalle: las del remito y la del lugar, aparte; cada una sabe qué es para el visor', () => {
    const p = entrega({ estado: 'no_entregada', fotos: [foto(1, 'no_entrega')], motivo: 'cerrado' })
    const h = html(FotosDeLaParada, { p, nombre: p.nombre })
    expect(h).toContain('Foto del lugar')
    expect(h).not.toContain('Fotos del remito firmado')
    expect(paraElVisor([foto(1), foto(2), foto(3, 'no_entrega')], 'Juguetería A').map((f) => [f.titulo, f.descargar])).toEqual([
      ['Remito firmado', '/api/vivo/fotos/7/parada-3-op-1.jpg?descargar=1'],
      ['Remito firmado', '/api/vivo/fotos/7/parada-3-op-2.jpg?descargar=1'],
      ['Foto del lugar (no se pudo entregar)', '/api/vivo/fotos/7/parada-3-op-3.jpg?descargar=1'],
    ])
  })

  it('en la ruta de Planificar: cómo quedó y cuántas fotos (las que faltan, aparte)', () => {
    const h = html(LineaEntrega, { e: entrega({ fotos: [foto(1), foto(2)], fotosEsperadas: 3 }), alAbrir: () => {} })
    expect(h).toContain('Entregada')
    expect(h).toContain('2/3')
    // Una parada que todavía no se visitó no dice nada.
    expect(html(LineaEntrega, { e: entrega({ estado: 'pendiente', salidaReal: null }), alAbrir: () => {} })).toBe('')
  })
})
