/**
 * confirmar(): el reemplazo de window.confirm con el diálogo de la app. Contesta true/false y, si se piden varias,
 * las hace de a una y en orden.
 */
import { describe, expect, it } from 'vitest'
import { _confirmaciones, confirmar } from './Dialogo'

describe('confirmar con el diálogo de la app', () => {
  it('devuelve lo que contestó la persona', async () => {
    const si = confirmar({ titulo: '¿Volver el plan a borrador?', aceptar: 'Volver a borrador' })
    expect(_confirmaciones.actual()?.titulo).toBe('¿Volver el plan a borrador?')
    _confirmaciones.responder(true)
    await expect(si).resolves.toBe(true)
    expect(_confirmaciones.actual()).toBeNull()

    const no = confirmar({ titulo: '¿Sacar el camión?', peligro: true })
    _confirmaciones.responder(false)
    await expect(no).resolves.toBe(false)
  })

  it('varias a la vez: de a una y en orden', async () => {
    const a = confirmar({ titulo: 'a' })
    const b = confirmar({ titulo: 'b' })
    expect(_confirmaciones.actual()?.titulo).toBe('a')
    _confirmaciones.responder(false)
    expect(_confirmaciones.actual()?.titulo).toBe('b')
    _confirmaciones.responder(true)
    expect(await a).toBe(false)
    expect(await b).toBe(true)
  })
})
