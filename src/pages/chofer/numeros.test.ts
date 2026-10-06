/**
 * Importes y bultos del chofer con formato argentino (y el punto del teclado numérico).
 */
import { describe, expect, it } from 'vitest'
import { esEntregaParcial, fmtBultos, leerBultos, leerImporte, pesosExactos, sumaBultos, textoBultos } from './numeros'

describe('importe de un gasto', () => {
  it('el punto del teclado numérico con centavos es el decimal: 1850.50 son $ 1.850,50 (no $ 185.050)', () => {
    expect(leerImporte('1850.50')).toBe(1850.5)
    expect(leerImporte('1850.5')).toBe(1850.5)
    expect(leerImporte('45320.57')).toBe(45320.57)
  })

  it('como se escribe acá: coma decimal y punto de miles', () => {
    expect(leerImporte('1.850,50')).toBe(1850.5)
    expect(leerImporte('1850,5')).toBe(1850.5)
    expect(leerImporte('15.000')).toBe(15000)
    expect(leerImporte('1.500')).toBe(1500)
    expect(leerImporte('2400')).toBe(2400)
  })

  it('lo que no es un importe no se guarda', () => {
    expect(leerImporte('')).toBeNull()
    expect(leerImporte('0')).toBeNull()
    expect(leerImporte('1,5,0')).toBeNull()
    expect(leerImporte('.')).toBeNull()
  })

  it('el botón muestra exactamente lo que se guarda (con los centavos)', () => {
    expect(pesosExactos(1850.5).replace(/\s/g, ' ')).toBe('$ 1.850,50')
    expect(pesosExactos(15000).replace(/\s/g, ' ')).toBe('$ 15.000')
  })
})

describe('bultos', () => {
  it('lo que se escribe, con coma o con el punto del teclado', () => {
    expect(leerBultos('12')).toBe(12)
    expect(leerBultos('2,5')).toBe(2.5)
    expect(leerBultos('2.5')).toBe(2.5)
    expect(leerBultos('2,')).toBe(2)
    expect(leerBultos('1.200')).toBe(1200)
    expect(leerBultos('0')).toBe(0)
  })

  it('con el campo vacío (o algo que no es un número) no hay número: no se guarda el de antes', () => {
    expect(leerBultos('')).toBeNull()
    expect(leerBultos(',')).toBeNull()
    expect(leerBultos('1,5,0')).toBeNull()
  })

  it('la suma de los remitos de Odoo no deja colas de coma flotante (114,00999999999999)', () => {
    const remitos = [{ bultos: 28.41 }, { bultos: 34 }, { bultos: 32 }, { bultos: 19.6 }]
    expect(remitos.reduce((s, r) => s + r.bultos, 0)).not.toBe(114.01)
    expect(sumaBultos(remitos)).toBe(114)
    expect(textoBultos(sumaBultos(remitos))).toBe('114')
    expect(textoBultos(14.791666666666668)).toBe('14,8')
    expect(textoBultos(null)).toBe('')
    expect(fmtBultos(114.00999999999999)).toBe('114 bultos')
    expect(fmtBultos(0.96)).toBe('1 bulto')
  })

  it('se escribe con un decimal como mucho', () => {
    expect(leerBultos('2,55')).toBe(2.6)
    expect(leerBultos('114.01')).toBe(114)
  })

  it('es parcial sólo si lo que se ve es menos de lo que iba', () => {
    expect(esEntregaParcial(98.3, 98.32621527777778)).toBe(false)
    expect(esEntregaParcial(98.2, 98.32621527777778)).toBe(true)
    expect(esEntregaParcial(114, 114.00999999999999)).toBe(false)
    expect(esEntregaParcial(120, 114)).toBe(false)
  })

  it('con separador de miles y coma decimal', () => {
    expect(fmtBultos(1200)).toBe('1.200 bultos')
    expect(fmtBultos(2.5)).toBe('2,5 bultos')
    expect(fmtBultos(1)).toBe('1 bulto')
  })
})
