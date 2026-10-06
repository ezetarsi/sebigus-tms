import { describe, expect, it } from 'vitest'
import { canonico, codigoRequisito, cumpleRequisitos, normalizarRequisitos } from './requisitos'

describe('codigoRequisito (el mismo código en Destinos y en Flota)', () => {
  it('"Entra a …" queda como en Flota', () => {
    expect(codigoRequisito('Entra a CABA')).toBe('entra_caba')
    expect(codigoRequisito('Entra a Pompeya')).toBe('entra_pompeya')
  })

  it('"Entra a Once" es la habilidad sugerida "once" (no una distinta), y el nombre de un sugerido es su código', () => {
    expect(codigoRequisito('Entra a Once')).toBe('once')
    expect(codigoRequisito('  entra  a   once ')).toBe('once')
    expect(codigoRequisito('entra_a_once')).toBe('once')
    expect(codigoRequisito('Habilitado para Once')).toBe('once')
    expect(codigoRequisito('Con hidrogrúa')).toBe('hidrogrua')
    expect(codigoRequisito('No entra semi')).toBe('no_semi')
    expect(codigoRequisito('Vehículo que entra a CABA')).toBe('entra_caba')
    expect(canonico('entra_once')).toBe('once')
    expect(canonico('rampa')).toBe('rampa')
  })

  it('el resto: minúsculas, sin acentos, con guiones bajos', () => {
    expect(codigoRequisito('Hidrogrúa')).toBe('hidrogrua')
    expect(codigoRequisito('No semi')).toBe('no_semi')
    expect(codigoRequisito('Muñiz')).toBe('muniz')
  })

  it('lo que pide el destino lo cumple el vehículo que tiene lo mismo escrito igual', () => {
    expect(cumpleRequisitos([codigoRequisito('Entra a Once')], [codigoRequisito('Entra a Once')])).toBe(true)
    expect(cumpleRequisitos([codigoRequisito('Entra a Once')], ['once'])).toBe(true)
  })

  it('lo guardado antes como "entra_once" (vehículo, jornada o destino) sigue valiendo como "once"', () => {
    expect(cumpleRequisitos(['once'], ['entra_once'])).toBe(true)
    expect(cumpleRequisitos(['entra_once'], ['once'])).toBe(true)
    expect(cumpleRequisitos(['no_once'], ['entra_once'])).toBe(false)
    expect(cumpleRequisitos(['once'], ['entra_caba'])).toBe(false)
    expect(cumpleRequisitos(['no_semi'], ['entra_caba'])).toBe(true)
    expect(cumpleRequisitos([], [])).toBe(true)
  })
})

describe('normalizarRequisitos (lo que se guarda en el destino)', () => {
  it('pasa a código lo guardado con la regla vieja y no repite', () => {
    expect(normalizarRequisitos(['entra_a_once', 'Entra a Once', 'hidrogrua', '  ', 'entra_a_caba', 'entra_once'])).toEqual(['once', 'hidrogrua', 'entra_caba'])
    expect(codigoRequisito('entra_alto')).toBe('entra_alto')
    expect(cumpleRequisitos(normalizarRequisitos(['entra_a_once']), ['entra_once'])).toBe(true)
  })
})
