/**
 * Lo que dicen los lectores de pantalla al ordenar arrastrando (dnd-kit), en castellano. Sin esto dnd-kit anuncia
 * "Draggable item d:32 was dropped over droppable area d:15" con los identificadores internos.
 *
 *   <DndContext accessibility={{ announcements: anunciosArrastre(nombre, lugar), screenReaderInstructions: INSTRUCCIONES_ARRASTRE }}>
 */
import type { Announcements, ScreenReaderInstructions, UniqueIdentifier } from '@dnd-kit/core'

export const INSTRUCCIONES_ARRASTRE: ScreenReaderInstructions = {
  draggable:
    'Para moverlo, apretá la barra espaciadora. Mientras lo movés, usá las flechas; apretá la barra de nuevo para soltarlo en el lugar nuevo, o Escape para cancelar.',
}

const mayuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
/** "a" + el lugar, con la contracción: "al lugar de…", "al comienzo de…", "a la vuelta…". */
const hacia = (t: string) => (t.startsWith('el ') ? `al ${t.slice(3)}` : `a ${t}`)

/**
 * `nombre(id)`: cómo se llama lo que se arrastra ("la parada AGUILAR RUIZ"). `lugar(id)`: adónde va al pasar por
 * encima de otro ("el lugar de AGUILAR RUIZ", "el comienzo de la vuelta 2"); por omisión, "el lugar de" + nombre.
 */
export function anunciosArrastre(nombre: (id: UniqueIdentifier) => string, lugar: (id: UniqueIdentifier) => string = (id) => `el lugar de ${nombre(id)}`): Announcements {
  return {
    onDragStart: ({ active }) => `Tomaste ${nombre(active.id)}.`,
    onDragOver: ({ active, over }) => {
      if (!over) return `${mayuscula(nombre(active.id))} no está sobre ningún lugar.`
      if (over.id === active.id) return `${mayuscula(nombre(active.id))} está en su lugar.`
      return `${mayuscula(nombre(active.id))} va ${hacia(lugar(over.id))}.`
    },
    onDragEnd: ({ active, over }) =>
      over && over.id !== active.id ? `Soltaste ${nombre(active.id)} en ${lugar(over.id)}.` : `Soltaste ${nombre(active.id)}: quedó donde estaba.`,
    onDragCancel: ({ active }) => `Cancelado: ${nombre(active.id)} vuelve a su lugar.`,
  }
}
