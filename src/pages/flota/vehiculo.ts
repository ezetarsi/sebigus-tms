/**
 * Cuentas de la pantalla Flota sin React (para probarlas): cómo se muestran las patentes y las
 * habilidades, y qué se revisa antes de guardar un vehículo (lo mismo que exige el servidor, con un
 * mensaje que dice qué arreglar en vez del "Datos inválidos" genérico).
 */
import { canonico, codigoRequisito, nombreRequisito } from '@shared/requisitos'
import { leerNumero } from '@/lib/formato'

/** Los nombres cortos de las habilidades de un vehículo (los requisitos de un destino dicen "Con hidrogrúa"). */
const NOMBRES_HABILIDAD: Record<string, string> = {
  entra_caba: 'Entra a CABA',
  once: 'Entra a Once',
  semi: 'Semi',
  hidrogrua: 'Hidrogrúa',
  rampa: 'Rampa',
  autoelevador: 'Autoelevador',
  refrigerado: 'Refrigerado',
}

/** "once" (o el 'entra_once' guardado antes) → "Entra a Once". */
export function nombreHabilidad(h: string): string {
  const c = canonico(h)
  return NOMBRES_HABILIDAD[c] ?? nombreRequisito(c)
}

/** Lo que se escribe en "Otra habilidad" → su código, el mismo que los requisitos de un destino ("Entra a Once" → 'once'). */
export const codigoHabilidad = codigoRequisito

/** Las habilidades como se guardan: cada una en su código de siempre, sin repetir. */
export function habilidadesNormales(hs: readonly string[]): string[] {
  return [...new Set(hs.map((h) => canonico(codigoRequisito(h))).filter(Boolean))]
}

/** Las que se ofrecen para sumar: sin las "No …" (ésas son requisitos de un destino, no algo que un vehículo tiene). */
export function habilidadesParaSumar(todas: readonly string[], tiene: readonly string[]): string[] {
  const ya = new Set(habilidadesNormales(tiene))
  return habilidadesNormales(todas).filter((h) => !h.startsWith('no_') && !ya.has(h))
}

const plana = (p: string | null | undefined) => (p ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/** "AWH238 · semi AB123CD · Chasis 10p": el semi sólo si tiene patente propia (Odoo a veces repite la del tractor o pone "-"). */
export function patentesDe(v: { patente: string | null; patenteSemi: string | null; tipo: string | null }): string {
  const semi = plana(v.patenteSemi)
  const conSemi = semi.length >= 5 && semi !== plana(v.patente)
  return [v.patente?.trim(), conSemi && `semi ${v.patenteSemi!.trim()}`, v.tipo?.trim()].filter(Boolean).join(' · ') || 'Sin patente'
}

export type FormVehiculo = { nombre: string; capacidadBultos: string; capacidadKg: string; costoServicio: string; pctHoraExtra: string }
export type CampoVehiculo = keyof FormVehiculo
export type ValoresVehiculo = { nombre: string; capacidadBultos: number | null; capacidadKg: number | null; costoServicio: number | null; pctHoraExtra: number | null }

/**
 * Lo que manda "Guardar" y, por campo, qué hay que arreglar. Los límites son los del servidor
 * (server/flota: capacidades de 1 en adelante; % de 0 a 100). Vacío = usa el valor general.
 */
export function validarVehiculo(f: FormVehiculo, generales: { capacidadBultos: number }): { valores: ValoresVehiculo; errores: Partial<Record<CampoVehiculo, string>> } {
  const errores: Partial<Record<CampoVehiculo, string>> = {}
  const leer = (campo: CampoVehiculo, minimo: number, maximo: number, mensajes: { numero: string; minimo: string; maximo: string }) => {
    const t = f[campo].trim()
    if (!t) return null
    const n = leerNumero(t)
    if (n == null) {
      errores[campo] = mensajes.numero
      return null
    }
    if (n < minimo) errores[campo] = mensajes.minimo
    else if (n > maximo) errores[campo] = mensajes.maximo
    return n
  }
  const capB = leer('capacidadBultos', 1, 10_000, {
    numero: 'Escribí cuántos bultos entran (sólo el número).',
    minimo: `Tiene que entrar al menos 1 bulto. Dejala vacía para usar la general (${generales.capacidadBultos}).`,
    maximo: 'Hasta 10.000 bultos por vuelta.',
  })
  const capK = leer('capacidadKg', 1, 100_000, {
    numero: 'Escribí los kilos (sólo el número).',
    minimo: 'Tiene que ser de al menos 1 kg. Dejala vacía si no hay límite de peso.',
    maximo: 'Hasta 100.000 kg.',
  })
  const costo = leer('costoServicio', 0, 1e9, { numero: 'Escribí el costo en pesos (sólo el número).', minimo: 'El costo no puede ser negativo.', maximo: 'Revisá el costo: es demasiado.' })
  const pct = leer('pctHoraExtra', 0, 100, { numero: 'Escribí el porcentaje (ej. 10 o 9,5).', minimo: 'El % no puede ser negativo.', maximo: 'Es un porcentaje del servicio: de 0 a 100.' })
  if (!f.nombre.trim()) errores.nombre = 'Poné un nombre para reconocerlo.'
  return {
    valores: {
      nombre: f.nombre.trim(),
      capacidadBultos: capB != null ? Math.round(capB) : null,
      capacidadKg: capK != null ? Math.round(capK) : null,
      costoServicio: costo,
      pctHoraExtra: pct,
    },
    errores,
  }
}
