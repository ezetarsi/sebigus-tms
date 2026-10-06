/**
 * Números escritos como en Argentina: "1.000" es mil y "9,5" nueve y medio; el punto del teclado
 * numérico del celular ("9.5") es decimal cuando no puede ser de miles.
 */
import { describe, expect, it } from 'vitest'
import { contraPlan, demora, kg, km, leerNumero, minutos, NBSP, pct, pesosCorto, plural, porciento, textoNumero } from './formato'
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
    for (const n of [9.5, 12.125, 0.32, 1500.5, 1000, 10, 676141, 15000, 1234567.25]) expect(leerNumero(textoNumero(n))).toBe(n)
    expect(textoNumero(null)).toBe('')
  })

  it('el campo muestra el punto de miles y la coma decimal', () => {
    expect(textoNumero(676141)).toBe('676.141')
    expect(textoNumero(8000)).toBe('8.000')
    expect(textoNumero(9.5)).toBe('9,5')
    expect(textoNumero(1500.5)).toBe('1.500,5')
    expect(textoNumero(220)).toBe('220')
  })
})

describe('cifras para leer', () => {
  it('"$", "%", "kg" y "km" no se separan de la cifra al partirse el renglón', () => {
    expect(pesosCorto(1_300_000)).toBe(`$${NBSP}1,3${NBSP}M`)
    expect(pesosCorto(676_141)).toBe(`$${NBSP}676${NBSP}mil`)
    expect(pesosCorto(2301)).not.toMatch(/ /)
    expect(pct(0.42)).toBe(`42${NBSP}%`)
    expect(km(12_340)).toBe(`12,3${NBSP}km`)
    expect(kg(8000)).toBe(`8.000${NBSP}kg`)
  })

  it('porcentajes y minutos con coma, no con punto', () => {
    expect(porciento(9.5)).toBe(`9,5${NBSP}%`)
    expect(porciento(10)).toBe(`10${NBSP}%`)
    expect(minutos(2.5)).toBe(`2,5${NBSP}min`)
    expect(minutos(1.44)).toBe(`1,4${NBSP}min`)
    expect(minutos(65)).toBe('1 h 5 min')
  })

  it('la latencia: 20 ms no es "0,0 s"', () => {
    expect(demora(20)).toBe(`20${NBSP}ms`)
    expect(demora(1500)).toBe(`1,5${NBSP}s`)
  })

  it('antes o después de lo planeado, en palabras', () => {
    expect(contraPlan(12)).toBe('12 min tarde')
    expect(contraPlan(-105)).toBe('1 h 45 min antes')
    expect(contraPlan(-79.4)).toBe('1 h 19 min antes')
    expect(contraPlan(0.3)).toBe('a horario')
    expect(contraPlan(-5, 'la citación')).toBe('5 min antes de la citación')
    expect(contraPlan(12, 'la citación')).toBe('12 min después de la citación')
  })

  it('plurales: "1 alerta", no "1 alertas"', () => {
    expect(plural(1, 'alerta')).toBe('1 alerta')
    expect(plural(0, 'alerta')).toBe('0 alertas')
    expect(plural(3, 'vehículo')).toBe('3 vehículos')
    expect(plural(1, 'camión', 'camiones')).toBe('1 camión')
    expect(plural(1200, 'camión', 'camiones')).toBe('1.200 camiones')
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
