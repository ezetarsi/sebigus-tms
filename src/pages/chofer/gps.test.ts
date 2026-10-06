/**
 * El GPS del chofer: cuándo mide (la web y la app Android usan el mismo tope del día) y qué se le dice
 * cuando el GPS de la app no registra.
 */
import { describe, expect, it } from 'vitest'
import type { MiJornada, OpChofer } from '@shared/chofer'
import { rastreoActivo } from './estado'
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

const jornada = (estado: MiJornada['estado'], fecha = '2026-10-06'): MiJornada => ({ fecha, estado, inicioReal: null }) as MiJornada
/** Las 15:00 del 6/10 en Buenos Aires. */
const tarde = Date.parse('2026-10-06T18:00:00Z')

describe('GPS: cuándo mide', () => {
  it('sin la jornada cargada (abrir la app sin señal) no decide: no apaga el GPS que venía andando', () => {
    expect(rastreoActivo(null, [], tarde)).toBeNull()
  })

  it('mide con la jornada en curso y deja de medir al terminar', () => {
    expect(rastreoActivo(jornada('en_curso'), [], tarde)).toBe(true)
    expect(rastreoActivo(jornada('terminada'), [], tarde)).toBe(false)
    expect(rastreoActivo(jornada('confirmada'), [], tarde)).toBe(false)
  })

  it('cerrado el día del plan deja de medir aunque falte el "Terminé" (con el mismo margen que la app)', () => {
    const j = jornada('en_curso', '2026-10-05')
    // 0:30 del 6/10: la última vuelta se estiró, sigue midiendo.
    expect(rastreoActivo(j, [], Date.parse('2026-10-06T03:30:00Z'))).toBe(true)
    // Desde las 2:00 del 6/10 (el tope del servicio nativo), no.
    expect(rastreoActivo(j, [], hastaDeJornada('2026-10-05'))).toBe(false)
    expect(rastreoActivo(j, [], tarde)).toBe(false)
  })

  it('con la jornada vuelta a borrador sigue midiendo si el chofer ya había arrancado', () => {
    const arranco: OpChofer[] = [{ tipo: 'iniciar', id: 'a', ts: 1 }]
    expect(rastreoActivo(jornada('borrador'), arranco, tarde)).toBe(true)
    expect(rastreoActivo(jornada('borrador'), [], tarde)).toBe(false)
    expect(rastreoActivo(jornada('cancelada'), arranco, tarde)).toBe(false)
  })
})
