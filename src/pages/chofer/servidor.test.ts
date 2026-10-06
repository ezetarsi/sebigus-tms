import { describe, expect, it } from 'vitest'
import { normalizarServidor } from './conexion'

describe('diálogo "Servidor" de la app Android', () => {
  it('una dirección sin esquema va con https:// (no relativa a https://localhost)', () => {
    expect(normalizarServidor(' 192.168.0.10:8799/ ')).toBe('https://192.168.0.10:8799')
    expect(normalizarServidor('http://192.168.0.10:8799')).toBe('http://192.168.0.10:8799')
    expect(normalizarServidor('https://tms.sebigus.com.ar/')).toBe('https://tms.sebigus.com.ar')
  })
})
