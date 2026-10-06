/**
 * El feed de alertas de En vivo. Una alerta llega por dos caminos: el estado que se pide cada 20 s
 * (`j.alertas`) y el evento del SSE apenas pasa. Las dos traen la misma clave estable (jornada y
 * tipo), así que en el feed son UNA sola fila (una por nivel: si se agrava, queda registrado).
 *  - Sigue activa mientras el estado la traiga; si el estado ya no la trae, quedó resuelta. Lo que
 *    llegó por el SSE después de que el servidor armó ese estado no se toca (todavía no lo sabe).
 *  - Los avisos puntuales (no pudo entregar en un cliente) no "siguen" ni se resuelven.
 */
import type { JornadaVivo, NivelAlerta } from '@shared/chofer'

export type Aviso = {
  clave: string
  jornadaId: number
  nivel: NivelAlerta
  texto: string
  ts: string
  /** La alerta sigue pasando (true) o ya se resolvió (false). Los avisos puntuales no tienen. */
  activa?: boolean
  /** 'alerta' | 'hito' (lo que detectó el GPS: llegadas, salidas…). */
  clase: 'alerta' | 'hito'
}

const MAX = 150

export const claveAlerta = (clave: string, nivel: NivelAlerta) => `${clave}:${nivel}`

/** Lo que trae el estado del día: las alertas nuevas entran, las que siguen se actualizan y las que ya no están se resuelven. */
export function conAlertasDelEstado(feed: Aviso[], jornadas: JornadaVivo[], ahoraServidor: string | null): Aviso[] {
  const activas = new Map(jornadas.flatMap((j) => j.alertas.map((a) => [claveAlerta(a.clave, a.nivel), a] as const)))
  const ya = new Set(feed.map((a) => a.clave))
  const corte = ahoraServidor ? Date.parse(ahoraServidor) : Infinity
  let cambio = false
  const resto = feed.map((x) => {
    if (x.clase !== 'alerta' || x.activa == null) return x
    const a = activas.get(x.clave)
    if (a) {
      if (x.activa && x.texto === a.texto) return x
      cambio = true
      return { ...x, activa: true, texto: a.texto }
    }
    // Ya no está en el estado: resuelta (salvo que haya llegado por el SSE después de que se armó ese estado).
    if (!x.activa || Date.parse(x.ts) > corte) return x
    cambio = true
    return { ...x, activa: false }
  })
  const nuevas: Aviso[] = [...activas]
    .filter(([k]) => !ya.has(k))
    .map(([k, a]) => ({ clave: k, jornadaId: a.jornadaId, nivel: a.nivel, texto: a.texto, ts: a.desde ?? ahoraServidor ?? new Date().toISOString(), activa: true, clase: 'alerta' }))
  if (!nuevas.length && !cambio) return feed
  return [...nuevas, ...resto].slice(0, MAX)
}

/** Una alerta que llegó por el SSE: si ya estaba (por el estado) se actualiza y sube; no se duplica. */
export function conAlertaDelEvento(feed: Aviso[], jornadaId: number, a: { nivel: NivelAlerta; texto: string; ts: string; clave?: string | null }): Aviso[] {
  if (!a.clave) {
    const clave = `ev:${jornadaId}:${a.texto}:${a.ts}`
    if (feed.some((x) => x.clave === clave)) return feed
    return [{ clave, jornadaId, nivel: a.nivel, texto: a.texto, ts: a.ts, clase: 'alerta' as const }, ...feed].slice(0, MAX)
  }
  const clave = claveAlerta(a.clave, a.nivel)
  return [{ clave, jornadaId, nivel: a.nivel, texto: a.texto, ts: a.ts, activa: true, clase: 'alerta' as const }, ...feed.filter((x) => x.clave !== clave)].slice(0, MAX)
}
