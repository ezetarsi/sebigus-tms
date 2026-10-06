/**
 * Los temporizadores de los camiones no se pisan entre ellos, no tapan a otro camión ni quedan
 * cortados debajo de un panel, y no saltan de un lado al otro con cada cuadro.
 */
import { describe, expect, it } from 'vitest'
import { SEPARACION, ubicarChips, type Rect } from './chips'

const ZONA: Rect = { left: 0, top: 0, right: 1440, bottom: 900 }
const PANEL_IZQ: Rect = { left: 12, top: 12, right: 400, bottom: 888 }
const chip = (id: number, x: number, y: number) => ({ id, x, y, w: 180, h: 38 })
const rect = (c: ReturnType<typeof chip>, u: { dx: number; dy: number }): Rect => ({ left: c.x + u.dx - c.w / 2, right: c.x + u.dx + c.w / 2, top: c.y + u.dy - c.h, bottom: c.y + u.dy })
const chocan = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe('los temporizadores de los camiones en el mapa', () => {
  it('solo, arriba de su camión', () => {
    expect(ubicarChips([chip(1, 700, 500)], ZONA, []).get(1)).toMatchObject({ dx: 0, dy: -SEPARACION, lado: 'arriba', oculto: false })
  })

  it('dos camiones juntos (saliendo del depósito): los chips no se pisan ni tapan al otro camión', () => {
    const cs = [chip(1, 700, 500), chip(2, 730, 505), chip(3, 690, 520)]
    const u = ubicarChips(cs, ZONA, [])
    const rs = cs.map((c) => rect(c, u.get(c.id)!))
    for (let i = 0; i < rs.length; i++) for (let k = i + 1; k < rs.length; k++) expect(chocan(rs[i], rs[k])).toBe(false)
    for (const [i, r] of rs.entries()) for (const [k, c] of cs.entries()) if (i !== k) expect(chocan(r, { left: c.x - 12, right: c.x + 12, top: c.y - 12, bottom: c.y + 12 })).toBe(false)
    // El que quedó escalonado tiene su palito hasta el camión.
    expect([...u.values()].some((x) => x.tallo > 0 || x.lado === 'abajo')).toBe(true)
  })

  it('no queda cortado debajo de un panel: se corre de costado; y si el camión está debajo del panel, no se muestra', () => {
    const cerca = ubicarChips([chip(1, 430, 500)], ZONA, [PANEL_IZQ]).get(1)!
    expect(cerca.oculto).toBe(false)
    expect(430 + cerca.dx - 90).toBeGreaterThanOrEqual(400)
    expect(ubicarChips([chip(1, 300, 500)], ZONA, [PANEL_IZQ]).get(1)!.oculto).toBe(true)
    // Pegado al borde de arriba: abajo del camión.
    expect(ubicarChips([chip(1, 700, 30)], ZONA, []).get(1)!.lado).toBe('abajo')
  })

  it('dos camiones pegados al borde de un panel: aunque no haya lugar libre, un chip no queda encima del otro', () => {
    // El segundo está a 8 px del panel: con la flecha apuntándole, algo de su chip queda debajo del panel.
    const cs = [chip(1, 440, 500), chip(2, 408, 506)]
    const u = ubicarChips(cs, ZONA, [PANEL_IZQ])
    const [a, b] = cs.map((c) => rect(c, u.get(c.id)!))
    expect(chocan(a, b)).toBe(false)
    expect(u.get(2)!.oculto).toBe(false)
    // Lo que queda debajo del panel es lo mínimo (la punta del lado del panel, no el chip entero).
    expect(PANEL_IZQ.right - b.left).toBeLessThanOrEqual(20)
    // Tampoco tapa al otro camión.
    expect(chocan(b, { left: 440 - 12, right: 440 + 12, top: 500 - 12, bottom: 500 + 12 })).toBe(false)
  })

  it('no salta de un lado al otro: se queda donde estaba mientras no haya lugar de sobra arriba', () => {
    const previas = new Map<number, number>()
    const cs = [chip(1, 700, 500), chip(2, 700, 470)]
    const a = ubicarChips(cs, ZONA, [], previas)
    for (const [id, u] of a) previas.set(id, u.opcion)
    // Se separan un poquito: el que había bajado no vuelve a subir al borde de chocar.
    const b = ubicarChips([chip(1, 700, 500), chip(2, 700, 465)], ZONA, [], previas)
    expect(b.get(1)!.opcion).toBe(a.get(1)!.opcion)
    expect(b.get(2)!.opcion).toBe(a.get(2)!.opcion)
    // Lejos uno del otro, cada uno vuelve arriba de su camión.
    const c = ubicarChips([chip(1, 300 + 400, 500), chip(2, 1100, 200)], ZONA, [], previas)
    expect([c.get(1)!.opcion, c.get(2)!.opcion]).toEqual([0, 0])
  })
})
