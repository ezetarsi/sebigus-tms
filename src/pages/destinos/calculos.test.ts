import { describe, expect, it } from 'vitest'
import { atencionEstimada as atencionDelServidor, PARAMETROS_POR_DEFECTO } from '../../../server/parametros'
import { atencionEstimada, clienteDistinto, puntoManual } from './calculos'

describe('puntoManual (lo que permite deshacer "Volver a geocodificar")', () => {
  it('sólo hay algo que recuperar si el punto lo marcó un analista', () => {
    expect(puntoManual({ geoFuente: 'manual', lat: -34.61, lng: -58.41, geoNormalizada: 'Av Rivadavia 3287' })).toEqual({ lat: -34.61, lng: -58.41, geoNormalizada: 'Av Rivadavia 3287' })
    expect(puntoManual({ geoFuente: 'georef', lat: -34.61, lng: -58.41, geoNormalizada: null })).toBeNull()
    expect(puntoManual({ geoFuente: 'manual', lat: null, lng: null, geoNormalizada: null })).toBeNull()
  })
})

describe('atencionEstimada (la ficha estima igual que Planificar)', () => {
  it('da lo mismo que la del servidor, también para un expreso (base de expreso + lo de cada bulto)', () => {
    for (const [bultos, expreso] of [
      [84, false],
      [115, false],
      [0, false],
      [5, true],
      [92.86, true],
    ] as const)
      expect(atencionEstimada(PARAMETROS_POR_DEFECTO, bultos, expreso)).toBe(atencionDelServidor(PARAMETROS_POR_DEFECTO, bultos, expreso))
  })

  it('con los de fábrica: 84 bultos son 31 min; un expreso suma su base', () => {
    const p = { atencionBaseMin: 10, atencionPorBultoMin: 0.25, atencionExpresoMin: 25 }
    expect(atencionEstimada(p, 84, false)).toBe(31)
    expect(atencionEstimada(p, 5, true)).toBe(26.3)
  })
})

describe('clienteDistinto (el renglón de un remito en la ficha)', () => {
  it('no repite el cliente si el nombre del destino ya lo dice', () => {
    expect(clienteDistinto('CHEN CHU CHU', 'CHEN CHU CHU, PASTEUR 98')).toBeNull()
    expect(clienteDistinto('Chen Chu Chu', 'CHEN CHU CHU')).toBeNull()
    expect(clienteDistinto('', 'X')).toBeNull()
    expect(clienteDistinto(null, 'X')).toBeNull()
  })

  it('lo muestra si es otro (un expreso que recibe para varios clientes)', () => {
    expect(clienteDistinto('JUGUETERÍA LA COLMENA', 'EXPRESO SUR, Pergamino 3751')).toBe('JUGUETERÍA LA COLMENA')
    // "CHEN" no es "CHEN CHU CHU": que empiece igual no alcanza si no termina la palabra.
    expect(clienteDistinto('CHEN CHUS', 'CHEN CHU CHU, PASTEUR 98')).toBe('CHEN CHUS')
  })
})
