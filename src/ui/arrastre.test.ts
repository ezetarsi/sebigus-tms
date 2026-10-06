/**
 * Los anuncios del lector de pantalla al reordenar arrastrando: en castellano y con los nombres, no "Draggable
 * item d:32 was dropped over droppable area d:15".
 */
import type { Active, Over } from '@dnd-kit/core'
import { describe, expect, it } from 'vitest'
import { anunciosArrastre, INSTRUCCIONES_ARRASTRE } from './arrastre'

const NOMBRES: Record<string, string> = { 'd:32': 'la parada AGUILAR RUIZ', 'd:15': 'la parada ALEM EXPRESS' }
const anuncios = anunciosArrastre(
  (id) => NOMBRES[String(id)] ?? 'la parada',
  (id) => (String(id).startsWith('v:') ? `el comienzo de la vuelta ${Number(String(id).slice(2)) + 1}` : `el lugar de ${NOMBRES[String(id)]}`),
)
const activo = (id: string) => ({ id }) as unknown as Active
const sobre = (id: string) => ({ id }) as unknown as Over

describe('anuncios al arrastrar', () => {
  it('dicen qué se tomó, adónde va y dónde quedó, con nombres', () => {
    expect(anuncios.onDragStart({ active: activo('d:32') })).toBe('Tomaste la parada AGUILAR RUIZ.')
    expect(anuncios.onDragOver({ active: activo('d:32'), over: sobre('d:15') })).toBe('La parada AGUILAR RUIZ va al lugar de la parada ALEM EXPRESS.')
    expect(anuncios.onDragOver({ active: activo('d:32'), over: sobre('v:1') })).toBe('La parada AGUILAR RUIZ va al comienzo de la vuelta 2.')
    expect(anuncios.onDragEnd({ active: activo('d:32'), over: sobre('v:1') })).toBe('Soltaste la parada AGUILAR RUIZ en el comienzo de la vuelta 2.')
    expect(anuncios.onDragEnd({ active: activo('d:32'), over: null })).toBe('Soltaste la parada AGUILAR RUIZ: quedó donde estaba.')
    expect(anuncios.onDragCancel({ active: activo('d:32'), over: null })).toBe('Cancelado: la parada AGUILAR RUIZ vuelve a su lugar.')
  })

  it('nada en inglés ni identificadores internos', () => {
    const todo = [
      INSTRUCCIONES_ARRASTRE.draggable,
      anuncios.onDragStart({ active: activo('d:32') }),
      anuncios.onDragOver({ active: activo('d:32'), over: null }),
      anuncios.onDragOver({ active: activo('d:32'), over: sobre('d:32') }),
    ].join(' ')
    expect(todo).not.toMatch(/draggable|droppable|picked|press|d:\d/i)
  })
})
