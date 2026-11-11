import { describe, expect, it } from 'vitest'
import { codigoDelQr } from './qr'

describe('el código desde el QR de la hoja de ruta', () => {
  it('el link de la hoja (el de producción o el de otro servidor)', () => {
    expect(codigoDelQr('https://tms.sebigus.com.ar/chofer?codigo=482913')).toBe('482913')
    expect(codigoDelQr('http://192.168.0.10:5190/chofer?codigo=905112&x=1')).toBe('905112')
    expect(codigoDelQr('  https://tms.sebigus.com.ar/chofer?codigo=482913\n')).toBe('482913')
  })

  it('el código pelado', () => {
    expect(codigoDelQr('482913')).toBe('482913')
  })

  it('lo que no es una hoja no da código', () => {
    expect(codigoDelQr('')).toBeNull()
    expect(codigoDelQr(null)).toBeNull()
    expect(codigoDelQr('12345')).toBeNull()
    expect(codigoDelQr('1234567')).toBeNull()
    expect(codigoDelQr('https://tms.sebigus.com.ar/chofer')).toBeNull()
    expect(codigoDelQr('https://tms.sebigus.com.ar/chofer?codigo=12ab56')).toBeNull()
    expect(codigoDelQr('https://www.sebigus.com.ar/')).toBeNull()
    expect(codigoDelQr('Factura 0001-00012345')).toBeNull()
  })
})
