/**
 * Números escritos como en Argentina: "1.000" es mil y "9,5" nueve y medio; el punto del teclado
 * numérico del celular ("9.5") es decimal cuando no puede ser de miles.
 */
import { describe, expect, it } from 'vitest'
import { leerNumero, textoNumero } from './formato'
import { aTexto, cambiarTipoRedondeo, deTexto } from '@/pages/configuracion/campos'

describe('leerNumero', () => {
  it('el punto de miles', () => {
    expect(leerNumero('1.000')).toBe(1000)
    expect(leerNumero('1.500')).toBe(1500)
    expect(leerNumero('676.141')).toBe(676141)
    expect(leerNumero('1.234.567,5')).toBe(1234567.5)
    expect(leerNumero('$ 84.000')).toBe(84000)
  })

  it('el punto o la coma decimal (Flota: "9.5" % no es 95 %)', () => {
    expect(leerNumero('9.5')).toBe(9.5)
    expect(leerNumero('9,5')).toBe(9.5)
    expect(leerNumero('10.5')).toBe(10.5)
    expect(leerNumero('0.32')).toBe(0.32)
    expect(leerNumero('0.320')).toBe(0.32)
    expect(leerNumero('1500.5')).toBe(1500.5)
    expect(leerNumero('12 %')).toBe(12)
  })

  it('lo que no es un número', () => {
    for (const s of ['', '  ', 'abc', '1,2,3', '1..2', '-', ',']) expect(leerNumero(s), s).toBeNull()
  })

  it('ida y vuelta por el campo sin cambiar el valor', () => {
    for (const n of [9.5, 12.125, 0.32, 1500.5, 1000, 10]) expect(leerNumero(textoNumero(n))).toBe(n)
    expect(textoNumero(null)).toBe('')
  })
})

describe('campos de Parámetros', () => {
  it("'1.000' bultos de capacidad son mil, no uno", () => {
    expect(deTexto('1.000', 'num')).toBe(1000)
    expect(deTexto('1.500', 'num')).toBe(1500)
  })

  it('los decimales siguen andando con punto o coma', () => {
    expect(deTexto('0,32', 'num')).toBe(0.32)
    expect(deTexto('0.32', 'num')).toBe(0.32)
    expect(deTexto('7,5', 'horas')).toBe(450)
    expect(deTexto('2.5', 'seg')).toBe(2500)
    expect(deTexto('676.141', 'pesos')).toBe(676141)
    expect(deTexto('9,5', 'pct')).toBe(9.5)
    expect(deTexto('', 'num')).toBeNull()
  })

  it('lo que se muestra se vuelve a leer igual', () => {
    expect(deTexto(aTexto(0.32, 'num'), 'num')).toBe(0.32)
    expect(deTexto(aTexto(450, 'horas'), 'horas')).toBe(450)
    expect(deTexto(aTexto(676141, 'pesos'), 'pesos')).toBe(676141)
  })
})

describe('cambiar el tipo de redondeo de la extra', () => {
  it('una tolerancia de 0 acordada no se vuelve 10', () => {
    expect(cambiarTipoRedondeo({ tipo: 'hora_arriba', toleranciaMin: 0 }, 'hora_cercana')).toEqual({ tipo: 'hora_cercana', toleranciaMin: 0 })
  })

  it('se conserva la que había y, viniendo de "por minuto", arranca en 10', () => {
    expect(cambiarTipoRedondeo({ tipo: 'hora_cercana', toleranciaMin: 15 }, 'hora_arriba')).toEqual({ tipo: 'hora_arriba', toleranciaMin: 15 })
    expect(cambiarTipoRedondeo({ tipo: 'exacto' }, 'hora_cercana')).toEqual({ tipo: 'hora_cercana', toleranciaMin: 10 })
    expect(cambiarTipoRedondeo({ tipo: 'hora_cercana', toleranciaMin: 15 }, 'exacto')).toEqual({ tipo: 'exacto' })
  })
})
