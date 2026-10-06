import { describe, expect, it } from 'vitest'
import { avisoDelRastreo, BOTON_ARREGLO, hastaDeJornada } from './gps'

describe('GPS de la app Android', () => {
  it('registra hasta el cierre del día de la jornada (más el margen), no días enteros', () => {
    // Jornada del 1/10: hasta las 2:00 del 2/10 en Buenos Aires (UTC−3) = 5:00 UTC.
    expect(new Date(hastaDeJornada('2026-10-01')).toISOString()).toBe('2026-10-02T05:00:00.000Z')
  })

  it('le dice al chofer por qué el GPS dejó de registrar', () => {
    expect(avisoDelRastreo({ permiso: 'concedido', fin: null })).toBeNull()
    expect(avisoDelRastreo({ permiso: 'concedido', fin: 'terminada' })).toBeNull()
    expect(avisoDelRastreo({ permiso: 'concedido', fin: 'fin_del_dia' })?.texto).toMatch(/cerró el día/)
    expect(avisoDelRastreo({ permiso: 'concedido', fin: 'codigo_vencido' })?.texto).toMatch(/código venció/)
  })

  it('si lo negó una vez, el cartel vuelve a pedir el permiso (y no pide "siempre", que el diálogo no tiene)', () => {
    const aviso = avisoDelRastreo({ permiso: 'preguntar', fin: null })
    expect(aviso).toMatchObject({ texto: expect.stringMatching(/permiso de ubicación/), arreglo: 'pedir' })
    expect(aviso?.texto).not.toMatch(/siempre/)
    expect(BOTON_ARREGLO.pedir).toBe('Permitir ubicación')
    // Lo que no se arregla desde el cartel no es un botón.
    expect(avisoDelRastreo({ permiso: 'concedido', fin: 'fin_del_dia' })?.arreglo).toBeNull()
    expect(avisoDelRastreo({ permiso: 'concedido', fin: 'codigo_vencido' })?.arreglo).toBeNull()
  })

  it('con la ubicación aproximada o bloqueada no pide lo que el chofer ya hizo: lo manda a Ajustes', () => {
    // Eligió "mientras se usa" pero con "aproximada": pedirle "mientras se usa" otra vez no sirve.
    const aproximada = avisoDelRastreo({ permiso: 'aproximada', fin: null })
    expect(aproximada?.texto).toMatch(/Ubicación precisa/)
    expect(aproximada?.arreglo).toBe('ajustes')
    // Después de dos "No permitir" Android ya no muestra el diálogo.
    expect(avisoDelRastreo({ permiso: 'denegado', fin: null })?.arreglo).toBe('ajustes')
    expect(BOTON_ARREGLO.ajustes).toBe('Abrir ajustes')
  })
})
