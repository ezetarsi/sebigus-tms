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

function slug(texto: string): string {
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
 * Otras formas de escribir uno de los sugeridos: su nombre ("Habilitado para Once", "Con hidrogrúa")
 * y "Entra a Once", que es la habilidad 'once' (no otra distinta).
 */
const ALIAS: Record<string, string> = Object.fromEntries([
  ...REQUISITOS_SUGERIDOS.map((r) => [slug(r.nombre), r.codigo]),
  ['entra_once', 'once'],
  ['no_entra_once', 'no_once'],
])

/** El código de siempre de algo ya guardado ('entra_once' de antes → 'once'). */
export function canonico(codigo: string): string {
  return ALIAS[codigo] ?? codigo
}

/**
 * "Entra a CABA" → "entra_caba". Es LA forma de pasar un texto a código: la usan los requisitos de
 * un destino (Destinos) y las habilidades de un vehículo (Flota, `slugHabilidad`), así lo que se
 * escribe igual en los dos lados coincide. Los sugeridos quedan en su código aunque se escriba el
 * nombre ("Entra a Once" → 'once').
 */
export function codigoRequisito(texto: string): string {
  return canonico(slug(texto))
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

/**
 * ¿Un vehículo con estas habilidades puede ir a una parada que requiere esto? Compara por el código
 * de siempre (`canonico`): un 'entra_once' guardado antes sigue siendo 'once'.
 */
export function cumpleRequisitos(requiere: readonly string[], habilidades: readonly string[]): boolean {
  if (!requiere.length) return true
  const tiene = (h: string) => habilidades.some((x) => x === h || canonico(x) === h)
  return requiere.every((r0) => {
    const r = canonico(r0)
    return r.startsWith('no_') ? !tiene(r.slice(3)) : tiene(r)
  })
}
