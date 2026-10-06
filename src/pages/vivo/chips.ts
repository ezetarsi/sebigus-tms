/**
 * Dónde va el temporizador de cada camión en el mapa. Por defecto, arriba del camión; si choca con el
 * de otro camión, con otro camión o con un panel, prueba abajo y después escalonado (más arriba o más
 * abajo, con un palito que lo une a su camión). Se corre de costado para no quedar cortado debajo de un
 * panel o del borde, y si el camión mismo está debajo de un panel, el chip no se muestra. Prefiere
 * quedarse donde estaba (no salta de un lado al otro con cada cuadro). Si no hay ningún lugar libre
 * (dos camiones pegados al borde de un panel), va donde menos tapa: encima de otro temporizador, nunca.
 */

export type Rect = { left: number; top: number; right: number; bottom: number }
/** El chip de un camión: dónde está el camión en la pantalla (x, y) y cuánto mide el chip. */
export type Chip = { id: number; x: number; y: number; w: number; h: number }
export type Ubicacion = {
  /** Desplazamiento del chip (anclado abajo al centro) respecto del camión. */
  dx: number
  dy: number
  lado: 'arriba' | 'abajo'
  /** Largo del palito que lo une al camión cuando quedó escalonado. */
  tallo: number
  oculto: boolean
  /** Qué posición se eligió (para preferirla en el próximo cuadro). */
  opcion: number
}

/** Del centro del camión al borde del chip (el círculo del camión mide ~24 px y la flecha ~6). */
export const SEPARACION = 20
const AIRE = 4
const RADIO_CAMION = 15
const PASO = 6

type Opcion = { lado: 'arriba' | 'abajo'; nivel: number }
/** Arriba; abajo; y escalonados: más arriba, más abajo. */
const OPCIONES: Opcion[] = [
  { lado: 'arriba', nivel: 0 },
  { lado: 'abajo', nivel: 0 },
  { lado: 'arriba', nivel: 1 },
  { lado: 'abajo', nivel: 1 },
  { lado: 'arriba', nivel: 2 },
  { lado: 'abajo', nivel: 2 },
  { lado: 'arriba', nivel: 3 },
]

const choca = (a: Rect, b: Rect, aire = AIRE) => a.left < b.right + aire && b.left < a.right + aire && a.top < b.bottom + aire && b.top < a.bottom + aire
/** Cuánto de `a` queda encima de `b` (px²). */
const solapa = (a: Rect, b: Rect) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
/** Pisar a otro temporizador (o a otro camión) es mucho peor que quedar un poco debajo de un panel. */
const PESO_PISAR = 1000
/** Para volver arriba (su lugar) desde otro lado, que sobre lugar: si no, iría y vendría en el borde. */
const AIRE_VOLVER = 14
const adentro = (x: number, y: number, r: Rect) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom

/**
 * `zona`: lo que se ve del mapa; `tapas`: los paneles y botones encima. `previas`: lo elegido en el
 * cuadro anterior. Los chips van en el orden dado (primero el elegido: es el que gana su lugar).
 */
export function ubicarChips(chips: Chip[], zona: Rect, tapas: Rect[], previas: Map<number, number> = new Map()): Map<number, Ubicacion> {
  const res = new Map<number, Ubicacion>()
  const libre = { left: zona.left + AIRE, top: zona.top + AIRE, right: zona.right - AIRE, bottom: zona.bottom - AIRE }
  // Los camiones también son obstáculos: un chip no tapa a otro camión.
  const camiones: Rect[] = chips.map((c) => ({ left: c.x - RADIO_CAMION, top: c.y - RADIO_CAMION, right: c.x + RADIO_CAMION, bottom: c.y + RADIO_CAMION }))
  const ocupados: Rect[] = []
  for (const [k, c] of chips.entries()) {
    if (!adentro(c.x, c.y, libre) || tapas.some((t) => adentro(c.x, c.y, t))) {
      res.set(c.id, { dx: 0, dy: -SEPARACION, lado: 'arriba', tallo: 0, oculto: true, opcion: 0 })
      continue
    }
    const pisables = [...ocupados, ...camiones.filter((_, i) => i !== k)]
    const otros = [...tapas, ...pisables]
    const probar = (i: number, aire = AIRE) => {
      const o = OPCIONES[i]
      const salto = o.nivel * (c.h + PASO)
      const dy = o.lado === 'arriba' ? -SEPARACION - salto : SEPARACION + c.h + salto
      // De costado lo justo para no quedar cortado por el borde o debajo de un panel (sin que la flecha
      // deje de apuntar al camión).
      let dx = 0
      const izq = c.x - c.w / 2
      const der = c.x + c.w / 2
      const top = c.y + dy - c.h
      const bottom = c.y + dy
      let desde = libre.left
      let hasta = libre.right
      for (const t of tapas) {
        if (t.bottom < top || t.top > bottom) continue
        if (t.right <= c.x) desde = Math.max(desde, t.right + AIRE)
        else if (t.left >= c.x) hasta = Math.min(hasta, t.left - AIRE)
      }
      if (izq < desde) dx = desde - izq
      else if (der > hasta) dx = hasta - der
      const tope = Math.max(0, c.w / 2 - 14)
      dx = Math.max(-tope, Math.min(tope, dx))
      const r: Rect = { left: c.x + dx - c.w / 2, right: c.x + dx + c.w / 2, top: c.y + dy - c.h, bottom: c.y + dy }
      const entra = r.top >= libre.top && r.bottom <= libre.bottom && r.left >= libre.left - 1 && r.right <= libre.right + 1
      return { r, u: { dx, dy, lado: o.lado, tallo: salto, oculto: false, opcion: i } as Ubicacion, vale: entra && !otros.some((x) => choca(r, x, aire)) }
    }
    // Arriba si hay lugar (de sobra, si venía de otro lado); si no, donde estaba; si no, lo primero que entre.
    const orden = [...OPCIONES.keys()]
    const antes = previas.get(c.id)
    if (antes != null && antes > 0 && antes < OPCIONES.length) orden.unshift(...orden.splice(antes, 1))
    let elegida = antes != null && antes > 0 && probar(0, AIRE_VOLVER).vale ? probar(0) : null
    for (const i of elegida ? [] : orden) {
      const p = probar(i)
      if (p.vale) {
        elegida = p
        break
      }
    }
    // Si no entra en ningún lado sin chocar (pegado a un panel, con otro camión al lado), donde menos
    // tapa: nunca encima de otro temporizador ni de otro camión si se puede evitar; un poco debajo del
    // panel o del borde, sí (la flecha tiene que seguir apuntando a su camión).
    const costo = ({ r }: { r: Rect }) => PESO_PISAR * pisables.reduce((s, x) => s + solapa(r, x), 0) + tapas.reduce((s, t) => s + solapa(r, t), 0) + (c.w * c.h - solapa(r, libre))
    elegida ??= orden.map((i) => probar(i)).reduce((a, b) => (costo(b) < costo(a) ? b : a))
    ocupados.push(elegida.r)
    res.set(c.id, elegida.u)
  }
  return res
}
