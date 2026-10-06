/**
 * Importes y bultos del chofer con formato argentino (y el punto del teclado numérico).
 */
import { describe, expect, it } from 'vitest'
import { fmtBultos, leerBultos, leerImporte, pesosExactos } from './numeros'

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

  it('con separador de miles y coma decimal', () => {
    expect(fmtBultos(1200)).toBe('1.200 bultos')
    expect(fmtBultos(2.5)).toBe('2,5 bultos')
    expect(fmtBultos(1)).toBe('1 bulto')
  })
})
