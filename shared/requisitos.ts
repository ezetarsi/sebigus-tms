/**
 * Requisitos de un destino y habilidades de un vehículo.
 *
 * Una parada que "requiere" algo sólo la puede hacer un vehículo que lo tiene ('hidrogrua',
 * 'entra_caba'…). Los que empiezan con `no_` son al revés: "no_semi" = no puede ir un vehículo con
 * la habilidad 'semi' (el depósito no tiene dónde estacionar un semi).
 *
 * El optimizador (shared/optimizador: el sugerido, evaluarJornada y su penalidad) y la confirmación
 * del plan comparan con `cumpleRequisitos`: no lo repitas a mano en otro lado.
 */

/** Las que sugiere Flota (server/flota) y las que tienen sentido en un destino. */
export const REQUISITOS_SUGERIDOS: { codigo: string; nombre: string }[] = [
  { codigo: 'no_semi', nombre: 'No entra semi' },
  { codigo: 'entra_caba', nombre: 'Vehículo que entra a CABA' },
  { codigo: 'once', nombre: 'Habilitado para Once' },
  { codigo: 'hidrogrua', nombre: 'Con hidrogrúa' },
  { codigo: 'rampa', nombre: 'Con rampa' },
  { codigo: 'autoelevador', nombre: 'Con autoelevador' },
  { codigo: 'refrigerado', nombre: 'Refrigerado' },
]

/**
 * "Entra a CABA" → "entra_caba". Es LA forma de pasar un texto a código: la usan los requisitos de
 * un destino (Destinos) y las habilidades de un vehículo (Flota, `slugHabilidad`), así lo que se
 * escribe igual en los dos lados coincide.
 */
export function codigoRequisito(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    // "Entra a Once" y también "entra_a_once" (como quedaba guardado antes en los destinos).
    .replace(/^entra[\s_]+a[\s_]+/, 'entra_')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
}

/**
 * Los requisitos de un destino como se guardan: cada uno en su código, sin repetir ni vacíos, hasta
 * 10. Lo usan el PATCH de Destinos (del lado del servidor) y la pasada que corrige lo ya guardado
 * con la regla vieja ("entra_a_once" → "entra_once").
 */
export function normalizarRequisitos(textos: readonly string[]): string[] {
  return [...new Set(textos.map(codigoRequisito).filter(Boolean))].slice(0, 10)
}

/** Cómo se muestra un código ("no_semi" → "No entra semi"). */
export function nombreRequisito(codigo: string): string {
  const conocido = REQUISITOS_SUGERIDOS.find((r) => r.codigo === codigo)
  if (conocido) return conocido.nombre
  if (codigo.startsWith('no_')) return `Sin ${codigo.slice(3).replace(/_/g, ' ')}`
  const t = codigo.replace(/_/g, ' ')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Lo que pide una parada y un vehículo con estas habilidades no cumple (vacío: puede ir). */
export function requisitosQueFaltan(requiere: readonly string[], habilidades: readonly string[]): string[] {
  return requiere.filter((r) => (r.startsWith('no_') ? habilidades.includes(r.slice(3)) : !habilidades.includes(r)))
}

/** ¿Un vehículo con estas habilidades puede ir a una parada que requiere esto? */
export function cumpleRequisitos(requiere: readonly string[], habilidades: readonly string[]): boolean {
  return requisitosQueFaltan(requiere, habilidades).length === 0
}

/** "Semi", "SEMIRREMOLQUE", "Camion Logincor SEMI" (y no "seminuevo"). */
const RX_SEMI = /\bsemi(?:rremolque|remolque)?\b/i

/**
 * Lo que se sabe del vehículo sin que nadie lo cargue en Flota: es un semi si Odoo (o Flota) dice que
 * su tipo es Semi o si se llama "… SEMI". En Odoo los semis no traen habilidades: sin esto, "No entra
 * semi" no dejaba afuera a ninguno.
 */
export function habilidadesDeducidas(v: { tipo?: string | null; nombre?: string | null }): string[] {
  return (v.tipo && RX_SEMI.test(v.tipo)) || (v.nombre && RX_SEMI.test(v.nombre)) ? ['semi'] : []
}

/**
 * LAS habilidades de un vehículo: las cargadas en Flota más las deducidas de su tipo y su nombre. Las
 * usan el sugerido, la validación y la confirmación del plan (releídas del vehículo cada vez: si se
 * corrigen en Flota, el plan del día se entera sin sacar el camión).
 */
export function habilidadesVehiculo(v: { habilidades: readonly string[]; tipo?: string | null; nombre?: string | null }): string[] {
  return [...new Set([...v.habilidades, ...habilidadesDeducidas(v)])]
}

/**
 * Un requisito que no cambia nada con la flota que hay: un "No …" que ningún vehículo tiene (no deja
 * afuera a nadie) o uno que ningún vehículo cumple (no puede ir nadie). null = sí tiene efecto.
 * `flota` son las habilidades de cada vehículo que reparte (activo y que no es un retiro).
 */
export function requisitoSinEfecto(codigo: string, flota: readonly (readonly string[])[]): 'no_excluye' | 'nadie_cumple' | null {
  if (!flota.length) return null
  const habilidad = codigo.startsWith('no_') ? codigo.slice(3) : codigo
  if (flota.some((h) => h.includes(habilidad))) return null
  return codigo.startsWith('no_') ? 'no_excluye' : 'nadie_cumple'
}
