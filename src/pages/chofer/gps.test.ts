import { describe, expect, it } from 'vitest'
import { avisoDelRastreo, hastaDeJornada } from './gps'

describe('GPS de la app Android', () => {
  it('registra hasta el cierre del día de la jornada (más el margen), no días enteros', () => {
    // Jornada del 1/10: hasta las 2:00 del 2/10 en Buenos Aires (UTC−3) = 5:00 UTC.
    expect(new Date(hastaDeJornada('2026-10-01')).toISOString()).toBe('2026-10-02T05:00:00.000Z')
  })

  it('le dice al chofer por qué el GPS dejó de registrar', () => {
    expect(avisoDelRastreo({ permiso: 'concedido', fin: null })).toBeNull()
    expect(avisoDelRastreo({ permiso: 'concedido', fin: 'terminada' })).toBeNull()
    expect(avisoDelRastreo({ permiso: 'concedido', fin: 'fin_del_dia' })).toMatch(/cerró el día/)
    expect(avisoDelRastreo({ permiso: 'concedido', fin: 'codigo_vencido' })).toMatch(/código venció/)
    expect(avisoDelRastreo({ permiso: 'preguntar', fin: null })).toMatch(/Activá la ubicación/)
  })
})
