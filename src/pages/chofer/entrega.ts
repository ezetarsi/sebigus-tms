/**
 * Lo que decide si se puede confirmar una entrega (la foto del remito es obligatoria) y cómo se dice, aparte de la
 * pantalla: así se prueba sin dibujar nada.
 */
import { MAX_FOTOS_POR_ENTREGA, type SinFotoRemito } from '@shared/chofer'

export type DatosConfirmar = {
  /** Los bultos que se ven en el campo (null = vacío o mal escrito). */
  bultos: number | null
  /** Marcó todos los remitos como no entregados. */
  todosNo: boolean
  /** Fotos del remito sacadas para esta entrega. */
  fotos: number
  /** Fotos que todavía se están preparando (achicando). */
  preparando: number
  /** "No puedo sacar la foto": el motivo elegido. */
  sinFoto: SinFotoRemito | null
  /** La parada ya tiene fotos del remito (se está corrigiendo una entrega): no hace falta otra. */
  conFotosPrevias: boolean
}

export type Confirmar = { puede: boolean; boton: string; sinFoto: boolean }

/** ¿Se puede confirmar? y qué dice el botón (lo que falta, o qué se confirma). */
export function chequearEntrega(d: DatosConfirmar): Confirmar {
  const no = (boton: string): Confirmar => ({ puede: false, boton, sinFoto: false })
  if (d.todosNo) return no('Marcaste todo como no entregado')
  if (d.bultos == null) return no('Escribí los bultos entregados')
  if (d.preparando > 0) return no('Preparando la foto…')
  if (d.fotos > 0 || d.conFotosPrevias) return { puede: true, boton: 'Confirmar entrega', sinFoto: false }
  if (!d.sinFoto) return no('Falta la foto del remito')
  if (d.sinFoto.motivo === 'otro' && !d.sinFoto.texto?.trim()) return no('Contá por qué no hay foto')
  return { puede: true, boton: 'Confirmar sin foto', sinFoto: true }
}

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`

/** "3 fotos · 12 remitos". */
export const textoConteo = (fotos: number, remitos: number) => [plural(fotos, 'foto', 'fotos'), remitos > 0 ? plural(remitos, 'remito', 'remitos') : null].filter(Boolean).join(' · ')

/** Cuántas fotos más se pueden sumar a esta entrega. */
export const lugarParaFotos = (fotos: number) => Math.max(0, MAX_FOTOS_POR_ENTREGA - fotos)

/** El borrador de una entrega (las fotos que ya sacó y el motivo), guardado en el teléfono hasta confirmar. */
export const claveBorrador = (paradaId: number) => `borrador:entrega:${paradaId}`

/** Un borrador de más de un día no se recupera (era de otra jornada, o quedó olvidado). */
export const VIGENCIA_BORRADOR_MS = 24 * 60 * 60_000
