/**
 * "Agregar franja" de Tráfico: dónde va la nueva sin pisar las que hay.
 *
 * - Si queda un hueco en el día (de al menos un cuarto de hora), la nueva va ahí (hasta una hora).
 * - Si el día ya está cubierto (como con las franjas de fábrica, de 0 a 24), se parte la última en
 *   dos, en un cuarto de hora redondo: las dos mitades quedan con su factor y el analista cambia el
 *   de la nueva. Así el gráfico no cambia hasta que se mueve algo y Guardar queda habilitado.
 */
import type { FranjaTrafico } from '@shared/optimizador/tipos'

const DIA = 1440
const CUARTO = 15
/** El factor de una franja nueva en un hueco (fuera de las franjas es 1: calle libre). */
export const FACTOR_NUEVA = 1.2

export type Agregada = {
  franjas: FranjaTrafico[]
  /** La que se agregó (para resaltarla). */
  nueva: FranjaTrafico
  /** Si no había huecos: la franja que se partió para hacerle lugar (como quedó). */
  partida: FranjaTrafico | null
}

/** null si no hay dónde (todas las franjas son de menos de media hora y no hay huecos). */
export function agregarFranja(actuales: readonly FranjaTrafico[]): Agregada | null {
  const orden = [...actuales].sort((a, b) => a.desde - b.desde)
  // Los huecos del día; va en el que sigue a la última franja (como quien sigue cargando el día) o, si no, en el primero.
  const huecos: { desde: number; hasta: number }[] = []
  let cursor = 0
  for (const f of [...orden, { desde: DIA, hasta: DIA, factor: 1 }]) {
    if (f.desde - cursor >= CUARTO) huecos.push({ desde: cursor, hasta: f.desde })
    cursor = Math.max(cursor, f.hasta)
  }
  const finUltima = Math.max(0, ...orden.map((f) => f.hasta))
  const hueco = huecos.find((h) => h.desde >= finUltima) ?? huecos[0]
  if (hueco) {
    const nueva = { desde: hueco.desde, hasta: Math.min(hueco.hasta, hueco.desde + 60), factor: FACTOR_NUEVA }
    return { franjas: [...orden, nueva].sort((a, b) => a.desde - b.desde), nueva, partida: null }
  }
  // Sin huecos: se parte la última que se pueda partir (de media hora o más), empezando por la del final del día.
  for (let i = orden.length - 1; i >= 0; i--) {
    const f = orden[i]
    if (f.hasta - f.desde < 2 * CUARTO) continue
    const corte = f.desde + Math.max(CUARTO, Math.round((f.hasta - f.desde) / 2 / CUARTO) * CUARTO)
    const nueva = { desde: corte, hasta: f.hasta, factor: f.factor }
    const partida = { ...f, hasta: corte }
    const franjas = orden.map((x, j) => (j === i ? partida : x))
    return { franjas: [...franjas, nueva].sort((a, b) => a.desde - b.desde), nueva, partida }
  }
  return null
}
