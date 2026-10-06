import { describe, expect, it } from 'vitest'
import { codigoRequisito, cumpleRequisitos, requisitosQueFaltan, habilidadesDeducidas, habilidadesVehiculo, normalizarRequisitos, requisitoSinEfecto } from './requisitos'

describe('codigoRequisito (el mismo código en Destinos y en Flota)', () => {
  it('"Entra a …" queda como en Flota', () => {
    expect(codigoRequisito('Entra a CABA')).toBe('entra_caba')
    expect(codigoRequisito('Entra a Once')).toBe('entra_once')
    expect(codigoRequisito('  entra  a   once ')).toBe('entra_once')
  })

  it('el resto: minúsculas, sin acentos, con guiones bajos', () => {
    expect(codigoRequisito('Hidrogrúa')).toBe('hidrogrua')
    expect(codigoRequisito('No semi')).toBe('no_semi')
    expect(codigoRequisito('Muñiz')).toBe('muniz')
  })

  it('lo que pide el destino lo cumple el vehículo que tiene lo mismo escrito igual', () => {
    expect(cumpleRequisitos([codigoRequisito('Entra a Once')], [codigoRequisito('Entra a Once')])).toBe(true)
    expect(cumpleRequisitos([codigoRequisito('Entra a Once')], ['entra_once'])).toBe(true)
  })

  it('requisitosQueFaltan dice cuáles no cumple: los "no_" que tiene y los demás que no tiene', () => {
    expect(requisitosQueFaltan(['no_semi', 'entra_caba', 'rampa'], ['semi', 'entra_caba'])).toEqual(['no_semi', 'rampa'])
    expect(requisitosQueFaltan(['no_semi'], ['entra_caba'])).toEqual([])
    expect(requisitosQueFaltan([], ['semi'])).toEqual([])
  })
})

describe('normalizarRequisitos (lo que se guarda en el destino)', () => {
  it('pasa a código lo guardado con la regla vieja y no repite', () => {
    expect(normalizarRequisitos(['entra_a_once', 'Entra a Once', 'hidrogrua', '  ', 'entra_a_caba'])).toEqual(['entra_once', 'hidrogrua', 'entra_caba'])
    expect(codigoRequisito('entra_alto')).toBe('entra_alto')
    expect(cumpleRequisitos(normalizarRequisitos(['entra_a_once']), ['entra_once'])).toBe(true)
  })
})

describe('habilidadesVehiculo (lo cargado en Flota más lo que se deduce)', () => {
  it('un semi de Odoo (tipo "Semi" o "… SEMI" en el nombre) es semi aunque no tenga habilidades cargadas', () => {
    expect(habilidadesVehiculo({ habilidades: [], tipo: 'Semi', nombre: 'Camion Logincor SEMI' })).toEqual(['semi'])
    expect(habilidadesVehiculo({ habilidades: [], tipo: null, nombre: 'Camion BR SEMI' })).toEqual(['semi'])
    expect(habilidadesVehiculo({ habilidades: ['entra_caba'], tipo: 'Semirremolque', nombre: 'Bento 1' })).toEqual(['entra_caba', 'semi'])
    expect(habilidadesVehiculo({ habilidades: [], tipo: 'Chasis 12p', nombre: 'Camion BR 125' })).toEqual([])
    expect(habilidadesVehiculo({ habilidades: [], tipo: null, nombre: 'Seminuevo 1' })).toEqual([])
    expect(habilidadesDeducidas({ tipo: 'SEMI', nombre: 'x' })).toEqual(['semi'])
  })

  it('"No entra semi" deja afuera a un semi de Odoo', () => {
    expect(cumpleRequisitos(['no_semi'], habilidadesVehiculo({ habilidades: [], tipo: 'Semi', nombre: 'Camion Logincor SEMI' }))).toBe(false)
    expect(cumpleRequisitos(['no_semi'], habilidadesVehiculo({ habilidades: [], tipo: 'Chasis 10p', nombre: 'Camion BR 81' }))).toBe(true)
  })
})

describe('requisitoSinEfecto (avisar cuando un requisito no cambia nada con la flota que hay)', () => {
  const flota = [['semi'], ['entra_caba'], []]
  it('un "No …" que nadie tiene no deja afuera a nadie; uno que nadie cumple no deja ir a nadie', () => {
    expect(requisitoSinEfecto('no_semi', flota)).toBeNull()
    expect(requisitoSinEfecto('no_refrigerado', flota)).toBe('no_excluye')
    expect(requisitoSinEfecto('hidrogrua', flota)).toBe('nadie_cumple')
    expect(requisitoSinEfecto('entra_caba', flota)).toBeNull()
    expect(requisitoSinEfecto('hidrogrua', [])).toBeNull()
  })
})
