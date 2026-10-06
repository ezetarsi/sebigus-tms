/**
 * En vivo sigue al día real (el monitor de la pared pasa la medianoche) y sus filtros guardados no
 * dejan la pantalla vacía al otro día.
 */
import { describe, expect, it } from 'vitest'
import type { JornadaVivo } from '@shared/chofer'
import { enDirecto, SIN_SENAL_VIVO_MS } from './datos'
import { eleccionFecha, fechaVisible } from './dia'
import { filtrar, hayFiltros, leerGuardado, paraGuardar, sanearFiltros, SIN_FILTROS, type Filtros } from './filtros'

describe('la fecha de En vivo', () => {
  it('sin elegir una fecha, a la medianoche pasa sola al día nuevo', () => {
    expect(fechaVisible(null, '2026-10-05', false)).toBe('2026-10-05')
    expect(fechaVisible(null, '2026-10-06', false)).toBe('2026-10-06')
  })

  it('una fecha elegida a mano se respeta; elegir hoy vuelve a seguir el día', () => {
    expect(fechaVisible(eleccionFecha('2026-10-01', '2026-10-05'), '2026-10-06', false)).toBe('2026-10-01')
    expect(eleccionFecha('2026-10-05', '2026-10-05')).toBeNull()
  })

  it('la pantalla de control muestra siempre hoy', () => {
    expect(fechaVisible('2026-10-01', '2026-10-06', true)).toBe('2026-10-06')
  })
})

const j = (id: number, transportista: string, zona: string | null) => ({ id, transportista, zona, alertas: [], estado: 'en_curso', seguimiento: null, ultimaPosicion: null, atrasoMin: 0 }) as unknown as JornadaVivo

describe('los filtros guardados de En vivo', () => {
  const hoy = [j(52, 'Expreso Sur', 'Pompeya'), j(53, 'Expreso Sur', 'Barracas'), j(54, 'Logística Norte', 'Pompeya')]

  it('las jornadas elegidas ayer no dejan la pantalla vacía hoy', () => {
    const ayer: Filtros = { ...SIN_FILTROS, jornadas: [41] }
    expect(filtrar(hoy, ayer)).toHaveLength(0)
    const valen = sanearFiltros(ayer, hoy)
    expect(filtrar(hoy, valen)).toHaveLength(3)
    expect(hayFiltros(valen)).toBe(false)
  })

  it('un transportista o una zona recordados que hoy no tienen camiones no se aplican (los que sí, se aplican)', () => {
    const f: Filtros = { ...SIN_FILTROS, transportistas: ['Fletes Oeste'], zona: 'Lanús' }
    expect(filtrar(hoy, sanearFiltros(f, hoy))).toHaveLength(3)
    const g: Filtros = { ...SIN_FILTROS, transportistas: ['Expreso Sur', 'Fletes Oeste'], zona: 'Pompeya' }
    expect(filtrar(hoy, sanearFiltros(g, hoy)).map((x) => x.id)).toEqual([52])
  })

  it('las jornadas elegidas no se guardan en el navegador (y si quedaron de antes, no se leen)', () => {
    const f: Filtros = { ...SIN_FILTROS, jornadas: [41], zona: 'Pompeya' }
    expect(paraGuardar(f, ['jornadas'])).not.toHaveProperty('jornadas')
    expect(leerGuardado(JSON.stringify(f), SIN_FILTROS, ['jornadas'])).toEqual({ ...SIN_FILTROS, zona: 'Pompeya' })
  })
})

describe('"en directo"', () => {
  it('deja de decir "en directo" si se corta o si no llega el latido del servidor', () => {
    const t = 1_000_000
    expect(enDirecto(t - 5_000, false, t)).toBe(true)
    expect(enDirecto(t - 5_000, true, t)).toBe(false)
    expect(enDirecto(t - SIN_SENAL_VIVO_MS - 1, false, t)).toBe(false)
    expect(enDirecto(null, false, t)).toBe(false)
  })
})
