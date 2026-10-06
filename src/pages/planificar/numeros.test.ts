/**
 * Los números que escribe el analista en el planificador: punto de miles y coma decimal.
 */
import { describe, expect, it } from 'vitest'
import { escribirNumero, leerCampo, leerNumero, leerNumerosJornada, type CamposJornada } from './numeros'

describe('números a la argentina', () => {
  it('punto de miles y coma decimal', () => {
    expect(leerNumero('676.141')).toBe(676141)
    expect(leerNumero('1.000')).toBe(1000)
    expect(leerNumero('1.234.567,5')).toBe(1234567.5)
    expect(leerNumero('7,5')).toBe(7.5)
    expect(leerNumero('$ 84.000')).toBe(84000)
    expect(leerNumero(' 300 ')).toBe(300)
    // Un punto que no separa de a tres es decimal.
    expect(leerNumero('7.5')).toBe(7.5)
    expect(leerNumero('0.500')).toBe(0.5)
  })

  it('vacío es null y lo que no es un número es NaN (nunca se confunde con vacío)', () => {
    expect(leerNumero('')).toBeNull()
    expect(leerNumero('   ')).toBeNull()
    for (const malo of ['3OO', '300 b', '1,2,3', '12.34.5', 'abc', '-', '.']) expect(leerNumero(malo)).toBeNaN()
  })

  it('escribir para el campo, ida y vuelta', () => {
    expect(escribirNumero(676141)).toBe('676.141')
    expect(escribirNumero(7.5)).toBe('7,5')
    expect(escribirNumero(null)).toBe('')
    for (const n of [676141, 7.5, 1000, 0, 12.25]) expect(leerNumero(escribirNumero(n))).toBe(n)
  })

  it('un campo: vacío según la regla, inválido o fuera de rango da el error', () => {
    expect(leerCampo('', { etiqueta: 'Bultos', vacio: null })).toEqual({ valor: null })
    expect(leerCampo('', { etiqueta: 'Servicio' })).toEqual({ error: 'Completá «Servicio».' })
    expect(leerCampo('3OO', { etiqueta: 'Bultos', vacio: null })).toHaveProperty('error')
    expect(leerCampo('300,5', { etiqueta: 'Bultos', vacio: null, entero: true })).toEqual({ error: '«Bultos» va sin decimales.' })
    expect(leerCampo('9', { etiqueta: 'Vueltas', max: 6 })).toHaveProperty('error')
  })
})

describe('Editar camión', () => {
  const campos: CamposJornada = {
    capacidadBultos: '300',
    vueltasMax: '2',
    extraMaxMin: '0',
    pagasHoras: '8',
    cargaMin: '30',
    costoServicio: '676.141',
    costoHoraExtra: '67.614',
    costoRegresoOperario: '15.000',
  }

  it('«676.141» en el servicio son 676.141 pesos (no $676,14)', () => {
    const r = leerNumerosJornada(campos)
    expect(r).toEqual({
      valores: {
        capacidadBultos: 300,
        vueltasMax: 2,
        extraMaxMin: 0,
        pagasMin: 480,
        cargaMin: 30,
        costoServicio: 676141,
        costoHoraExtra: 67614,
        costoRegresoOperario: 15000,
      },
    })
    expect(leerNumerosJornada({ ...campos, capacidadBultos: '1.000', pagasHoras: '7,5' })).toMatchObject({ valores: { capacidadBultos: 1000, pagasMin: 450 } })
  })

  it('un texto inválido en la capacidad no la borra: no se guarda y se avisa', () => {
    expect(leerNumerosJornada({ ...campos, capacidadBultos: '3OO' })).toEqual({
      error: '«Bultos por vuelta»: «3OO» no es un número. Usá punto para los miles y coma para los decimales.',
    })
    expect(leerNumerosJornada({ ...campos, capacidadBultos: '300 b' })).toHaveProperty('error')
    // Vacía sí es "sin límite".
    expect(leerNumerosJornada({ ...campos, capacidadBultos: '' })).toMatchObject({ valores: { capacidadBultos: null } })
  })
})
