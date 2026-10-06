/**
 * Los datos del destino como vienen de Odoo, listos para el chofer: la dirección sin basura ("-",
 * códigos postales repetidos, "Cdad. Autónoma de Buenos Aires" y la localidad dos veces) y los
 * teléfonos uno por uno (en Odoo suele haber dos o tres en el mismo campo: "4941-0763 / 11 3158-9100").
 */

const sinAcentos = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Las formas de escribir la Ciudad de Buenos Aires que trae Odoo. */
const CABA = /(?:^|(?<=[\s,(]))(?:c(?:iu)?dad\.?\s+aut[oó]noma\s+(?:de\s+)?(?:buenos\s+aires|bs\.?\s*as\.?)|ciudad\s+de\s+buenos\s+aires|capital\s+federal|cap\.?\s+fed\.?|c\.\s?a\.\s?b\.\s?a\.?|caba)(?=$|[\s,.;)])/gi

/** Código postal nuevo (C1437, C1437EOF, B1636ABC, CP1437): no le sirve al chofer y en Odoo aparece repetido. */
const CPA = /\b(?:CP\s?\d{4}|[A-Z]\d{4}[A-Z]{0,3})\b/g

/** Un pedazo escrito dos o más veces seguidas ("JOSE C. PAZ JOSE C. PAZ"), desde el principio de una palabra. */
const REPETIDO = /(?<!\S)(\S.{2,}?)(?:\s+\1)+(?=\s|$)/gi

/**
 * "LUJAN 2968, -, BARRACAS" → "LUJAN 2968, BARRACAS"; "Gral. Cerri 690, C1168ADB Cdad. Autónoma de
 * Buenos Aires" → "Gral. Cerri 690, CABA"; "CONSTITUCION 2523 , 1137, Capital Federal" → "CONSTITUCION
 * 2523, CABA". Un número solo entre comas es el código postal viejo (o un "0"); pegado a la calle es la altura.
 */
export function limpiarDireccion(direccion: string | null | undefined): string {
  if (!direccion) return ''
  const partes: string[] = []
  let enCaba = false
  for (const cruda of direccion.split(',')) {
    // "Capital Federal Capital Federal", "3100 CABA, 1427, CABA": CABA va una sola vez, al final.
    const parte = cruda
      .replace(CPA, ' ')
      .replace(CABA, () => ((enCaba = true), ' '))
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[-–\s]+|[-–\s]+$/g, '')
      .replace(REPETIDO, '$1')
    if (!parte || /^[-–.\s]*$/.test(parte) || /^\d{1,5}$/.test(parte)) continue
    if (partes.some((p) => sinAcentos(p) === sinAcentos(parte))) continue
    partes.push(parte)
  }
  if (enCaba) partes.push('CABA')
  return partes.join(', ')
}

/** La dirección limpia y la localidad sólo si no está ya ("· CABA" no se suma a "…, Capital Federal"). */
export function direccionLegible(direccion: string | null | undefined, localidad: string | null | undefined): string {
  const d = limpiarDireccion(direccion)
  const l = limpiarDireccion(localidad)
  if (!l) return d
  if (!d) return l
  return sinAcentos(d).includes(sinAcentos(l)) ? d : `${d} · ${l}`
}

const comparable = (t: string) => sinAcentos(t).replace(/[\s,.]+/g, ' ').trim()

/**
 * El nombre del destino sin la calle que Odoo le pega a las direcciones de entrega ("BKN GROUP S.R.L., CONSTITUCION
 * 2574"): la dirección ya va abajo, y en la lista el nombre entero no entra. Sólo si lo de después de la coma es
 * el principio de la dirección; si no ("PEREZ, JUAN"), queda como está.
 */
export function nombreLegible(nombre: string | null | undefined, direccion: string | null | undefined): string {
  const n = (nombre ?? '').trim()
  const i = n.lastIndexOf(',')
  if (i <= 0) return n
  const cola = comparable(n.slice(i + 1))
  if (cola.length < 4 || !/\d/.test(cola)) return n
  const dir = [comparable(limpiarDireccion(direccion)), comparable(direccion ?? '')]
  return dir.some((d) => d.startsWith(cola)) ? n.slice(0, i).trim() : n
}

/** Para buscarla en Maps o Waze cuando el destino no tiene el punto: con la localidad, separada por coma. */
export const direccionParaBuscar = (direccion: string | null | undefined, localidad: string | null | undefined) => direccionLegible(direccion, localidad).replace(' · ', ', ')

export type Telefono = { ver: string; tel: string }

/**
 * Los teléfonos de un campo de Odoo, en orden y sin repetir: "4941-0763 / 11 3158-9100" son dos, igual que
 * "0362-4439020  0362-154712490" o "1124153954 - 1168029756"; "011-4952-2940" es uno. Lo que tiene menos de 6
 * cifras (un interno, "/ 1991") no es un número para llamar.
 */
export function telefonosDe(texto: string | null | undefined): Telefono[] {
  if (!texto) return []
  const vistos = new Set<string>()
  const lista: Telefono[] = []
  for (const parte of texto.split(/\s*[/,;|]\s*|\s+-\s*|\s*-\s+|\s{2,}|\s+(?:y|o)\s+/i)) {
    const ver = parte.split(/\b(?:int|interno|ext)\b/i)[0].trim().replace(/[\s-]+$/, '')
    const cifras = ver.replace(/\D/g, '')
    if (cifras.length < 6 || cifras.length > 15) continue
    const tel = (ver.startsWith('+') ? '+' : '') + cifras
    if (vistos.has(tel)) continue
    vistos.add(tel)
    lista.push({ ver, tel })
  }
  return lista
}
