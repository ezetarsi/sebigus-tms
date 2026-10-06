import { describe, expect, it } from 'vitest'
import { codigoRequisito, cumpleRequisitos } from './requisitos'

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
})
