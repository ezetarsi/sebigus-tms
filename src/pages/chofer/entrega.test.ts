/**
 * La foto del remito firmado es obligatoria para cerrar la entrega en la app: sin foto y sin motivo no se confirma;
 * con "No puedo sacar la foto" y su motivo, sí (y la entrega queda marcada). La pantalla local sigue lo mismo que el
 * servidor, y la cabecera dice cómo va la subida de las fotos.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { MiJornada, ParadaChofer } from '@shared/chofer'
import type { ItemCola } from './almacen'
import type { EstadoCola } from './cola'
import { chequearEntrega, lugarParaFotos, textoConteo, type DatosConfirmar } from './entrega'
import { fusionar, tieneFotosDelRemito } from './estado'
import { IndicadorFotos } from './FotosRemito'
import { HojaPendientes } from './Listas'

const base: DatosConfirmar = { bultos: 10, todosNo: false, fotos: 0, preparando: 0, sinFoto: null, conFotosPrevias: false }

describe('confirmar la entrega: la foto del remito es obligatoria', () => {
  it('sin foto y sin motivo no se puede confirmar', () => {
    expect(chequearEntrega(base)).toEqual({ puede: false, boton: 'Falta la foto del remito', sinFoto: false })
  })

  it('con una foto (o varias) sí', () => {
    expect(chequearEntrega({ ...base, fotos: 1 })).toEqual({ puede: true, boton: 'Confirmar entrega', sinFoto: false })
    expect(chequearEntrega({ ...base, fotos: 3 }).puede).toBe(true)
  })

  it('mientras se prepara una foto, se espera (no se cierra sin ella)', () => {
    expect(chequearEntrega({ ...base, fotos: 1, preparando: 1 })).toMatchObject({ puede: false, boton: 'Preparando la foto…' })
  })

  it('"No puedo sacar la foto" con su motivo: se confirma sin foto', () => {
    expect(chequearEntrega({ ...base, sinFoto: { motivo: 'sin_firma' } })).toEqual({ puede: true, boton: 'Confirmar sin foto', sinFoto: true })
    expect(chequearEntrega({ ...base, sinFoto: { motivo: 'camara' } }).puede).toBe(true)
    // "Otro" pide contar qué pasó.
    expect(chequearEntrega({ ...base, sinFoto: { motivo: 'otro', texto: '  ' } })).toMatchObject({ puede: false, boton: 'Contá por qué no hay foto' })
    expect(chequearEntrega({ ...base, sinFoto: { motivo: 'otro', texto: 'Se mojó el remito' } }).puede).toBe(true)
    // Si al final sacó la foto, va con la foto (no "sin foto").
    expect(chequearEntrega({ ...base, fotos: 1, sinFoto: { motivo: 'camara' } })).toMatchObject({ puede: true, sinFoto: false })
  })

  it('al corregir una entrega que ya tiene fotos del remito no hace falta otra', () => {
    expect(chequearEntrega({ ...base, conFotosPrevias: true })).toMatchObject({ puede: true, boton: 'Confirmar entrega' })
  })

  it('primero lo de los bultos y los remitos', () => {
    expect(chequearEntrega({ ...base, fotos: 1, bultos: null }).boton).toBe('Escribí los bultos entregados')
    expect(chequearEntrega({ ...base, fotos: 1, todosNo: true }).boton).toBe('Marcaste todo como no entregado')
  })

  it('el contador y el máximo de fotos', () => {
    expect(textoConteo(3, 12)).toBe('3 fotos · 12 remitos')
    expect(textoConteo(1, 1)).toBe('1 foto · 1 remito')
    expect(textoConteo(0, 2)).toBe('0 fotos · 2 remitos')
    expect(lugarParaFotos(18)).toBe(2)
    expect(lugarParaFotos(25)).toBe(0)
  })
})

const parada = (id: number): ParadaChofer => ({
  id,
  vuelta: 1,
  orden: id,
  estado: 'pendiente',
  etaLlegada: null,
  etaSalida: null,
  ventanas: [],
  destino: { id, nombre: `Cliente ${id}`, direccion: `Calle ${id}`, localidad: null, lat: -34.6, lng: -58.4, telefono: null, notas: null, esExpreso: false },
  remitos: [{ id: id * 10, nombre: `R-${id}`, bultos: 5, cliente: 'X', expreso: null, observaciones: null, estado: 'planificado' }],
  bultos: 5,
  llegadaReal: null,
  salidaReal: null,
  receptor: null,
  motivo: null,
  nota: null,
  bultosEntregados: null,
  conFoto: false,
  fotos: [],
  fotosEsperadas: 0,
  sinFoto: null,
})
const jornada = (): MiJornada =>
  ({ id: 5, fecha: '2026-10-01', estado: 'en_curso', vueltas: [{ numero: 1, salida: 465, regreso: null, paradas: [parada(1), parada(2)] }], gastos: [] }) as unknown as MiJornada

describe('la pantalla del chofer sigue al servidor', () => {
  it('una entrega con fotos espera esas fotos; una sin foto queda marcada con el motivo', () => {
    const j = fusionar(jornada(), [
      { tipo: 'entregada', id: 'a', ts: 1, paradaId: 1, fotos: 3 },
      { tipo: 'foto', id: 'a-f0', ts: 1, paradaId: 1, opId: 'a', de: 'entregada', orden: 0, total: 3 },
      { tipo: 'entregada', id: 'b', ts: 2, paradaId: 2, fotos: 0, sinFoto: { motivo: 'sin_firma' } },
    ])
    const [p1, p2] = j.vueltas[0].paradas
    expect(p1).toMatchObject({ estado: 'entregada', fotosEsperadas: 3, sinFoto: null })
    expect(tieneFotosDelRemito(p1)).toBe(true)
    expect(p2).toMatchObject({ estado: 'entregada', fotosEsperadas: 0, sinFoto: { motivo: 'sin_firma' } })
    expect(tieneFotosDelRemito(p2)).toBe(false)
    // Si después la corrige con una foto, deja de estar "sin foto"; si no la pudo entregar, no hay remito que esperar.
    const k = fusionar(j, [
      { tipo: 'entregada', id: 'c', ts: 3, paradaId: 2, fotos: 1 },
      { tipo: 'no_entregada', id: 'd', ts: 4, paradaId: 1, motivo: 'cerrado' },
    ])
    expect(k.vueltas[0].paradas[1]).toMatchObject({ sinFoto: null, fotosEsperadas: 1 })
    expect(k.vueltas[0].paradas[0]).toMatchObject({ estado: 'no_entregada', sinFoto: null })
  })
})

const cola = (c: Partial<EstadoCola>): EstadoCola => ({ items: [], rechazadas: [], enviando: false, ultimoOk: 1, sinConexion: false, tokenVencido: null, pausas: [], proximoIntento: null, enVuelo: null, fotosSubidas: 0, ...c })
const foto = (seq: number, orden: number, total: number, paradaId = 1): ItemCola => ({
  seq,
  jornadaId: 5,
  token: 't',
  op: { tipo: 'foto', id: `a-f${orden}`, ts: 1, paradaId, opId: 'a', de: 'entregada', orden, total },
  foto: new Blob(['x']),
  miniatura: null,
  creado: 1,
  intentos: 0,
})
const indicador = (c: EstadoCola) => renderToStaticMarkup(createElement(IndicadorFotos, { c, jornadaId: 5, alTocar: () => {} }))

describe('la subida de las fotos en la cabecera', () => {
  it('"Subiendo 2 de 5 fotos" mientras sale una', () => {
    const items = [foto(11, 1, 5), foto(12, 2, 5), foto(13, 3, 5), foto(14, 4, 5)]
    const html = indicador(cola({ items, enviando: true, enVuelo: 11, fotosSubidas: 1 }))
    expect(html).toContain('Subiendo 2 de 5 fotos')
    expect(html).toContain('data-indicador-fotos="subiendo"')
  })

  it('sin señal: las que esperan, y que se suben solas', () => {
    const html = indicador(cola({ items: [foto(11, 0, 3), foto(12, 1, 3), foto(13, 2, 3)], sinConexion: true }))
    expect(html).toContain('Sin señal: 3 fotos esperando. Se suben solas.')
  })

  it('con logística cambiando la ruta: esperan', () => {
    expect(indicador(cola({ items: [foto(11, 0, 1)], pausas: [{ jornadaId: 5, estado: 'borrador', desde: 1, hasta: 2 }] }))).toContain('1 foto esperando a que logística confirme tu ruta')
  })

  it('sin fotos en la tanda, no se ve', () => {
    expect(indicador(cola({}))).toBe('')
  })

  it('en lo que falta enviar, cada foto con su miniatura y de qué entrega es', () => {
    const j = jornada()
    const html = renderToStaticMarkup(createElement(HojaPendientes, { c: cola({ items: [foto(11, 0, 2), foto(12, 1, 2)] }), j, abierta: true, alCerrar: () => {} }))
    expect(html).toContain('Foto del remito 1 de 2 · Cliente 1')
    expect(html).toContain('Foto del remito 2 de 2 · Cliente 1')
  })
})
