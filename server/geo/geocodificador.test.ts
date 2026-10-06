/**
 * Cómo se leen las direcciones de Odoo y cómo se elige el punto (Georef y Nominatim falsos).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase, type Database } from '../db/client'
import { geocache } from '../db/schema'
import { silentLogger } from '../log'
import { partirDireccion, variantesCalle } from './direcciones'
import { dentroDeAmba, GeocodificadorEncadenado, igualCalle, juzgarNominatim, mismaCalle, normalizarClave, type NominatimLugar } from './geocodificador'

describe('partirDireccion', () => {
  const casos: [string, Partial<ReturnType<typeof partirDireccion>>][] = [
    ['Av. Int. Francisco Rabanal 2886, C1437 Cdad. Autónoma de Buenos Aires', { nombreCalle: 'INT FRANCISCO RABANAL', altura: 2886, cp: 'C1437', esCaba: true }],
    ['CALLE 11 NUMERO 4878/80/82 BERAZATEGUI BERAZATEGUI, 1884, BERAZATEGUI', { nombreCalle: 'CALLE 11', altura: 4878, partido: 'Berazategui', esCaba: false }],
    ['CALLE 15 Nº 4697 BERAZATEGUI, 1884, BERAZATEGUI', { nombreCalle: 'CALLE 15', altura: 4697, partido: 'Berazategui' }],
    ['PADILLA 422 - Piso 2, Depto 5, 1414, CABA', { calle: 'PADILLA 422', esCaba: true, localidad: null }],
    ['AV LIRIO 603 SAN FRANCISCO SOLANO - ALTE BROWN, -, SAN FRANCISCO SOLANO - ALTE BROWN', { calle: 'LIRIO 603', localidad: 'SAN FRANCISCO SOLANO', partido: 'Almirante Brown' }],
    ['Diagonal Lisandro de la Torre entre la Calle 24 y la Calle 26, 1880, PLATANOS (Berazategui)', { nombreCalle: 'LISANDRO DE LA TORRE', altura: null, entre: ['CALLE 24', 'CALLE 26'], partido: 'Berazategui' }],
    // El CP dice CABA, la localidad dice La Matanza: manda la localidad.
    ['JUAN MANUEL DE ROSAS 5158, 1174, SAN JUSTO', { esCaba: false, localidad: 'SAN JUSTO', partido: 'La Matanza', provincia: '06' }],
    // Un barrio porteño gana aunque haya calles con ese nombre en el conurbano.
    ['LUJAN 2968, -, BARRACAS', { esCaba: true, comuna: 4, localidad: 'BARRACAS' }],
    ['RAMON FALCON 7283 , 1609, LINIERS', { esCaba: true, comuna: 9 }],
    // "Provincia de Buenos Aires" con un CP porteño: manda el CP.
    ['Av. San Pedrito 3434, C1437 Buenos Aires, Provincia de Buenos Aires', { calle: 'SAN PEDRITO 3434', esCaba: true }],
    ['C. Carlos M. Ramirez 2176, C1437FMY Cdad. Autónoma de Buenos Aires', { nombreCalle: 'CARLOS M RAMIREZ', cp: 'C1437FMY', esCaba: true }],
    ['MONTEAGUDO 663 PARQUE PATRICIOS CABA', { calle: 'MONTEAGUDO 663', esCaba: true, comuna: 4 }],
    ['DE LOS CONSTITUYENTES AV. 3100 CABA, 1427, CABA', { nombreCalle: 'DE LOS CONSTITUYENTES', altura: 3100 }],
    ['Maipu 7474 MORENO MORENO MORENO, 1664, MORENO', { calle: 'MAIPU 7474', partido: 'Moreno' }],
    ['GENERAL MARTIN DE GAINZA 801, UNIDAD FUNCIONAL 32, 1736, MORENO', { altura: 801, partido: 'Moreno' }],
    ['JUAN BAUTISTA ALBERDI 460 - PERICO, JUJUY, -, -', { localidad: 'PERICO', provincia: '38', esCaba: false }],
    ['Juncal 2869 - BARRIO : CC MIRAFLORES, 1640, Martinez', { calle: 'JUNCAL 2869', partido: 'San Isidro' }],
    ['Villegas 2071, 1686, Williams Morris', { localidad: 'WILLIAM C MORRIS', partido: 'Hurlingham' }],
    ['NAHUEL HUAPI 5447 (ENCALADA 2), -, Capital Federal', { calle: 'NAHUEL HUAPI 5447', esCaba: true }],
    ['25 de Mayo 1234, 1702, Ciudadela', { nombreCalle: '25 DE MAYO', altura: 1234, partido: 'Tres de Febrero' }],
    ['Castañon 3681/85, C1437 Cdad. Autónoma de Buenos Aires', { calle: 'CASTANON 3681' }],
    // "Parque San Martín" es una localidad de Merlo, no el partido General San Martín.
    ['Mitre 500, 1722, PARQUE SAN MARTIN', { localidad: 'PARQUE SAN MARTIN', partido: 'Merlo' }],
    ['Av. San Martín 2345, Parque San Martín, Merlo', { localidad: 'PARQUE SAN MARTIN', partido: 'Merlo' }],
    ['Mitre 500, 1722, PARQUE SAN MARTIN MERLO', { localidad: 'PARQUE SAN MARTIN', partido: 'Merlo' }],
    ['Mitre 500 PARQUE SAN MARTIN (Merlo)', { localidad: 'PARQUE SAN MARTIN', partido: 'Merlo' }],
    ['Belgrano 3250, VILLA SAN ISIDRO', { localidad: 'VILLA SAN ISIDRO', partido: null }],
    // Si nombra dos partidos, manda el de los paréntesis y si no el último (el más general).
    ['Mitre 500, 1722, SAN MARTIN, MERLO', { partido: 'Merlo' }],
    ['Mitre 500, MERLO (General San Martín)', { partido: 'General San Martín' }],
    // Sigue igual: localidad y partido pegados, y el partido solo.
    ['Belgrano 3250, 1650, San Martin', { partido: 'General San Martín' }],
    ['Lirio 603, VILLA ADELINA SAN ISIDRO', { localidad: 'VILLA ADELINA', partido: 'San Isidro' }],
  ]
  for (const [texto, esperado] of casos) {
    it(texto, () => expect(partirDireccion(texto)).toMatchObject(esperado))
  }

  it('las variantes van de la más fiel a la más suelta', () => {
    expect(variantesCalle('TTE GRAL JUAN DOMINGO PERON')).toEqual([
      { texto: 'TTE GRAL JUAN DOMINGO PERON', suelta: false },
      { texto: 'JUAN DOMINGO PERON', suelta: false },
      { texto: 'JUAN PERON', suelta: false },
      { texto: 'PERON', suelta: true },
    ])
    expect(variantesCalle('CARLOS M RAMIREZ').map((v) => v.texto)).toContain('CARLOS RAMIREZ')
    expect(variantesCalle('MONTE VERDE').map((v) => v.texto)).toContain('MONTEVERDE')
  })

  it('con números como los escribe Georef ("9 DE JULIO", "1RO DE MAYO"), justo después de la fiel', () => {
    expect(variantesCalle('NUEVE DE JULIO').map((v) => v.texto).slice(0, 2)).toEqual(['NUEVE DE JULIO', '9 DE JULIO'])
    expect(variantesCalle('1 DE MAYO').map((v) => v.texto).slice(0, 2)).toEqual(['1 DE MAYO', '1RO DE MAYO'])
    expect(variantesCalle('PRIMERO DE MAYO').map((v) => v.texto)).toContain('1RO DE MAYO')
    expect(variantesCalle('TRES DE FEBRERO').map((v) => v.texto)).toContain('3 DE FEBRERO')
    // Un número que no es una fecha queda como está.
    expect(variantesCalle('DON SEGUNDO SOMBRA').map((v) => v.texto)).not.toContain('DON 2 SOMBRA')
  })
})

describe('mismaCalle (lo que devolvió Georef de verdad)', () => {
  const casos: [string, string, boolean][] = [
    // Otra calle que comparte una palabra: no.
    ['25 DE MAYO', '947 1RO DE MAYO', false],
    ['SAN MARTIN', '810 MARTIN FIERRO', false],
    ['SAN MARTIN', 'CALLE 77 MARTIN LANGE', false],
    ['EVA PERON', '954 PRES JUAN D PERON', false],
    ['PRESIDENTE PERON', 'EVA PERON', false],
    ['DE MAYO', '25 DE MAYO', false],
    // La misma, escrita de otra forma: sí.
    ['25 DE MAYO', '256 25 DE MAYO', true],
    ['INT FRANCISCO RABANAL', 'AV INTENDENTE FRANCISCO RABANAL', true],
    ['INT FRANCISCO RABANAL', 'AV INT RABANAL', true],
    ['TTE GRAL JUAN DOMINGO PERON', 'TTE GRAL JUAN D PERON', true],
    ['CARLOS M RAMIREZ', 'CARLOS MARIA RAMIREZ', true],
    // Las de la foto de Producción, como las devuelve Georef.
    ['GRAL JOSE MARIA PIRAN', 'GRL PIRAN', true],
    ['HIPOLITO IRIGOYEN', 'H YRIGOYEN', true],
    ['DOCTOR PEDRO BALINA', 'DR PEDRO LUIS BALINA', true],
    ['STA CATALINA', 'SANTA CATALINA', true],
    ['OSCAR NATALIO BONAVENA', 'OSCAR BONAVENA (EX ELIA)', true],
    ['JUAN MANUEL DE ROSAS', 'BRIG JUAN M DE ROSAS RUTA NAC 3', true],
    ['RUTA 3', 'BRIG JUAN M DE ROSAS RUTA NAC 3', true],
    ['RUTA 4', 'BRIG JUAN M DE ROSAS RUTA NAC 3', false],
    ['MITRE', 'CALLE 54 MITRE', true],
    ['CALLE 54', 'CALLE 54 MITRE', true],
    ['CALLE 11', 'CALLE 11', true],
    ['HIPOLITO IRIGOYEN', 'HIPOLITO YRIGOYEN', true],
    ['LISANDRO DE LA TORRE', 'DIAG LISANDRO DE LA TORRE', true],
    // Los números escritos de otra forma ("1°", "1ro", "primero", "nueve"): la misma calle.
    ['1 DE MAYO', '947 1RO DE MAYO', true],
    ['PRIMERO DE MAYO', '947 1RO DE MAYO', true],
    ['TRES DE FEBRERO', '3 DE FEBRERO', true],
    ['NUEVE DE JULIO', 'AV 9 DE JULIO', true],
    ['VEINTICINCO DE MAYO', '256 25 DE MAYO', true],
    ['TREINTA Y TRES ORIENTALES', '33 ORIENTALES', true],
    // …pero otro número es otra calle.
    ['NUEVE DE JULIO', '14 DE JULIO', false],
    ['1 DE MAYO', '256 25 DE MAYO', false],
  ]
  for (const [pedida, georef, esperado] of casos) {
    it(`${pedida} ${esperado ? '=' : '≠'} ${georef}`, () => expect(mismaCalle(pedida, georef)).toBe(esperado))
  }
})

describe('igualCalle (se llama como la pedida, no sólo la contiene)', () => {
  const casos: [string, string, boolean][] = [
    ['SAN MARTIN', 'AV SAN MARTIN', true],
    ['SAN MARTIN', 'SAN MARTIN DE TOURS', false],
    ['SAN MARTIN', 'R DE ESCALADA DE SAN MARTIN', false],
    ['PERON', 'PRESIDENTE PERON', false],
    ['PERON', 'AV 125 EVA PERON', false],
    ['EVA PERON', 'AV 125 EVA PERON', true],
    ['HIPOLITO IRIGOYEN', 'H YRIGOYEN', true],
    ['1 DE MAYO', '947 1RO DE MAYO', true],
    ['CALLE 11', 'CALLE 11', true],
  ]
  for (const [pedida, georef, esperado] of casos) {
    it(`${pedida} ${esperado ? '=' : '≠'} ${georef}`, () => expect(igualCalle(pedida, georef)).toBe(esperado))
  }
})

describe('juzgarNominatim (lo que Nominatim devolvió de verdad, con addressdetails)', () => {
  const casa = (road: string, numero: string | undefined, display: string): NominatimLugar => ({ lat: '-34.64', lon: '-58.54', display_name: display, addresstype: 'place', type: 'house', address: { road, house_number: numero } })

  it('otra calle con la casa no sirve, aunque Nominatim la dé por casa', () => {
    // "1 DE MAYO 1500" → la casa 1 de "25 de Mayo"; "Corrientes 1170" → la estación Corrientes, en Av. Pueyrredón.
    expect(juzgarNominatim(partirDireccion('1° de Mayo 1500, 1702, Ciudadela'), casa('256 - 25 de Mayo', '1', '1, 256 - 25 de Mayo, Ciudadela, Partido de Tres de Febrero, Buenos Aires'))).toBeNull()
    expect(juzgarNominatim(partirDireccion('Corrientes 1170, 1043, caba'), { ...casa('Avenida Pueyrredón', undefined, 'Corrientes, Avenida Pueyrredón, Balvanera, Ciudad Autónoma de Buenos Aires'), type: 'station', addresstype: 'railway' })).toBeNull()
  })

  it('la misma calle escrita entera sí ("Avenida Brigadier General Juan Manuel de Rosas")', () => {
    const r = juzgarNominatim(partirDireccion('JUAN MANUEL DE ROSAS 5158, 1174, SAN JUSTO'), casa('Avenida Brigadier General Juan Manuel de Rosas', '5158', '5158, Avenida Brigadier General Juan Manuel de Rosas, San Justo, Partido de La Matanza, Buenos Aires'))
    expect(r).toMatchObject({ precision: 'exacta', dudosa: false })
  })

  it('una calle numerada no se compara por el nombre ("CALLE 844" de Solano es "José Andrés López")', () => {
    const r = juzgarNominatim(partirDireccion('CALLE 844 NRO. 2439  , -, SAN FRANCISCO SOLANO'), casa('Avenida José Andrés López', '2439', '2439, Avenida José Andrés López, San Francisco Solano, Partido de Quilmes, Buenos Aires'))
    expect(r).toMatchObject({ precision: 'exacta' })
  })

  it('si la casa es otra altura, no es exacta', () => {
    const r = juzgarNominatim(partirDireccion('Pergamino 3751, Villa Soldati'), casa('Pergamino', '120', '120, Pergamino, Villa Soldati, Ciudad Autónoma de Buenos Aires'))
    expect(r).toMatchObject({ precision: 'calle', dudosa: true, motivo: expect.stringMatching(/altura 3751.*120/) })
  })
})

// ───────────────────────────── Georef y Nominatim falsos ─────────────────────────────

type Dir = { calle: string; altura: number | null; lat: number; lng: number; dep: string; prov: string; provNombre?: string }
const calles: Dir[] = [
  // Como la tiene Georef de verdad: con altura sale "AV INT RABANAL"; los tramos sin altura, con el nombre entero.
  { calle: 'AV INT RABANAL', altura: 2886, lat: -34.6628, lng: -58.4359, dep: 'Comuna 8', prov: '02' },
  { calle: 'AV INTENDENTE FRANCISCO RABANAL', altura: 1500, lat: -34.655, lng: -58.42, dep: 'Comuna 4', prov: '02' },
  // Tres de Febrero: 25 de Mayo llega hasta el 900; con 1500 sólo está "1ro de Mayo", a 9 km.
  { calle: '256 25 DE MAYO', altura: 900, lat: -34.636, lng: -58.541, dep: 'Tres de Febrero', prov: '06' },
  { calle: '947 1RO DE MAYO', altura: 1500, lat: -34.565, lng: -58.61, dep: 'Tres de Febrero', prov: '06' },
  // San Martín: "PERON 1200" está en dos calles distintas, a 4 km (como en Georef de verdad).
  { calle: 'PRESIDENTE PERON', altura: 1200, lat: -34.5628, lng: -58.5323, dep: 'General San Martín', prov: '06' },
  { calle: 'AV 125 EVA PERON', altura: 1200, lat: -34.5713, lng: -58.5714, dep: 'General San Martín', prov: '06' },
  { calle: 'AV 125 EVA PERON', altura: 1250, lat: -34.5717, lng: -58.571, dep: 'General San Martín', prov: '06' },
  { calle: 'PRESIDENTE PERON', altura: 1300, lat: -34.5635, lng: -58.533, dep: 'General San Martín', prov: '06' },
  { calle: 'AV 125 EVA PERON', altura: 1300, lat: -34.572, lng: -58.5705, dep: 'General San Martín', prov: '06' },
  // CABA: el 2900 de "SAN MARTIN" está en la avenida y en dos calles que la contienen.
  { calle: 'AV SAN MARTIN', altura: 2900, lat: -34.6024, lng: -58.4666, dep: 'Comuna 11', prov: '02' },
  { calle: 'SAN MARTIN DE TOURS', altura: 2900, lat: -34.5786, lng: -58.4047, dep: 'Comuna 14', prov: '02' },
  { calle: 'R DE ESCALADA DE SAN MARTIN', altura: 2900, lat: -34.6154, lng: -58.4782, dep: 'Comuna 11', prov: '02' },
  // Números: Georef no encuentra "1 DE MAYO" ni "NUEVE DE JULIO" (los tiene así).
  { calle: '9 DE JULIO', altura: 500, lat: -34.7825, lng: -58.4016, dep: 'Lomas de Zamora', prov: '06' },
  { calle: '14 DE JULIO', altura: 500, lat: -34.766, lng: -58.3766, dep: 'Lomas de Zamora', prov: '06' },
  { calle: '3 DE FEBRERO', altura: 1000, lat: -34.5693, lng: -58.443, dep: 'Comuna 14', prov: '02' },
  // Georef la tiene más corta que Odoo ("GRAL JOSE MARIA PIRAN").
  { calle: 'GRL PIRAN', altura: 46, lat: -34.69, lng: -58.51, dep: 'La Matanza', prov: '06' },
  // Zárate y Campana son AMBA (y el mapa vial de OSRM los tiene).
  { calle: 'JOSE MARTI', altura: 1645, lat: -34.0975, lng: -59.0275, dep: 'Zárate', prov: '06' },
  { calle: 'COLON', altura: 1958, lat: -29.14, lng: -59.26, dep: 'Goya', prov: '18' },
  { calle: 'PERGAMINO', altura: 3751, lat: -34.668, lng: -58.436, dep: 'Comuna 8', prov: '02' },
  { calle: 'PERGAMINO', altura: 3751, lat: -34.9, lng: -58.0, dep: 'La Plata', prov: '06' },
  { calle: 'BELGRANO', altura: 3250, lat: -34.57, lng: -58.53, dep: 'General San Martín', prov: '06' },
  { calle: 'BELGRANO', altura: 3250, lat: -34.53, lng: -58.56, dep: 'General San Martín', prov: '06' },
]
const llamadas: string[] = []
let georefCaido = false

const fetchFalso: typeof fetch = async (entrada) => {
  const url = new URL(String(entrada))
  llamadas.push(url.pathname + url.search)
  const q = url.searchParams
  const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'Content-Type': 'application/json' } })
  if (url.hostname === 'georef.falso') {
    if (georefCaido) return new Response('caído', { status: 503 })
    if (url.pathname.endsWith('/localidades')) {
      const nombre = (q.get('nombre') ?? '').toUpperCase()
      if (nombre === 'GOYA') return json({ localidades: [{ nombre: 'Goya', provincia_id: '18', departamento_nombre: 'Goya' }] })
      return json({ localidades: [] })
    }
    if (url.pathname.endsWith('/direcciones')) {
      const texto = (q.get('direccion') ?? '').toUpperCase()
      const m = /^(.*?)\s*(\d+)?$/.exec(texto)!
      const nombre = m[1]
      const altura = m[2] ? Number(m[2]) : null
      // Como Georef: todas las palabras buscadas (con tolerancia de una letra) y la altura.
      const parecida = (a: string, b: string) => a === b || (a.length === b.length && [...a].filter((c, i) => c !== b[i]).length <= 1)
      const encontradas = calles.filter(
        (c) =>
          nombre.split(' ').every((w) => c.calle.split(' ').some((x) => parecida(w, x))) &&
          (altura == null || c.altura === altura) &&
          (!q.get('provincia') || q.get('provincia') === c.prov) &&
          (!q.get('departamento') || q.get('departamento') === c.dep),
      )
      return json({
        direcciones: encontradas.map((c) => ({
          ubicacion_lat: c.lat,
          ubicacion_lon: c.lng,
          nomenclatura: `${c.calle} ${altura ?? ''}, ${c.dep}`,
          altura_valor: altura,
          calle_nombre: c.calle,
          departamento_nombre: c.dep,
          provincia_id: c.prov,
          provincia_nombre: c.prov === '02' ? 'Ciudad Autónoma de Buenos Aires' : 'Buenos Aires',
        })),
      })
    }
  }
  if (url.hostname === 'nominatim.falso') {
    const texto = q.get('q') ?? ''
    if (texto.startsWith('COLECTORA ESTE')) return json([{ lat: '-34.35', lon: '-58.78', display_name: 'Colectora Este 2348, Escobar, Buenos Aires', addresstype: 'building' }])
    if (texto.startsWith('PERON 1300,')) return json([{ lat: '-34.5721', lon: '-58.5703', display_name: 'Avenida 125 Eva Perón 1300, Villa Ballester, Partido de General San Martín, Buenos Aires', addresstype: 'building' }])
    if (texto.startsWith('BELGRANO 100, GLEW')) return json([{ lat: '-34.886', lon: '-58.383', display_name: 'Belgrano 100, Glew, Almirante Brown, Buenos Aires', addresstype: 'building' }])
    return json([])
  }
  return new Response('no', { status: 404 })
}

let database: Database
let geo: GeocodificadorEncadenado
beforeAll(async () => {
  database = await openDatabase({ pgliteDir: null })
  geo = new GeocodificadorEncadenado(database.db, silentLogger, {
    orden: ['georef', 'nominatim'],
    fetch: fetchFalso,
    georefUrl: 'http://georef.falso/api',
    nominatimUrl: 'http://nominatim.falso',
    pausaNominatimMs: 0,
  })
})
afterAll(async () => database?.close())

describe('GeocodificadorEncadenado', () => {
  it('encuentra "Av. Int. Francisco Rabanal" sacando el tipo y el título', async () => {
    const r = await geo.geocodificar({ texto: 'Av. Int. Francisco Rabanal 2886, C1437 Cdad. Autónoma de Buenos Aires' })
    expect(r).toMatchObject({ fuente: 'georef', precision: 'exacta', dudosa: false, departamento: 'Comuna 8' })
  })

  it('no acepta una calle parecida que no es (ROLON ≠ COLON)', async () => {
    const r = await geo.geocodificar({ texto: 'JOSE JACINTO ROLON 1958, 3450, GOYA' })
    expect(r).toBeNull()
  })

  it('sin localidad, si aparece en CABA y en provincia, queda dudosa', async () => {
    const r = await geo.geocodificar({ texto: 'Pergamino 3751, Módulo 47, Nave B.' })
    expect(r?.dudosa).toBe(true)
    expect(r?.motivo).toMatch(/no dice la localidad/)
  })

  it('dos calles con el mismo nombre y altura en el partido: dudosa', async () => {
    const r = await geo.geocodificar({ texto: 'Belgrano 3250, 1650, San Martin' })
    expect(r).toMatchObject({ dudosa: true, motivo: expect.stringMatching(/más de un lugar/) })
  })

  it('si Georef no tiene la altura, no se queda con otra calle que comparte una palabra ("25 de Mayo" ≠ "1ro de Mayo")', async () => {
    const r = await geo.geocodificar({ texto: '25 de Mayo 1500, 1702, Ciudadela' })
    // La calle pedida, sin la altura y para revisar; no la otra calle como si fuera exacta.
    expect(r).toMatchObject({ precision: 'calle', dudosa: true, motivo: expect.stringMatching(/altura 1500/) })
    expect(r?.lat).toBeCloseTo(-34.636, 3)
  })

  it('una variante más corta no acepta otra calle ("Presidente Perón" ≠ "Eva Perón")', async () => {
    // El 1250 sólo lo tiene Eva Perón: queda la calle pedida, sin la altura y para revisar.
    const r = await geo.geocodificar({ texto: 'Presidente Peron 1250, 1650, San Martin' })
    expect(r).toMatchObject({ precision: 'calle', dudosa: true, normalizada: expect.stringMatching(/^PRESIDENTE PERON/) })
  })

  it('un nombre corto que está en dos calles distintas no se adivina ("Perón": Presidente Perón y Eva Perón)', async () => {
    const r = await geo.geocodificar({ texto: 'Peron 1200, 1650, San Martin' })
    expect(r).toMatchObject({ fuente: 'georef', dudosa: true, motivo: expect.stringMatching(/más de una calle.*PRESIDENTE PERON.*EVA PERON/) })
  })

  it('…y Nominatim no lo resuelve: también adivina con el mismo nombre corto', async () => {
    // Nominatim devuelve la casa en Eva Perón, pero eso no dice que la dirección sea ésa.
    const r = await geo.geocodificar({ texto: 'Peron 1300, 1650, San Martin' })
    expect(r).toMatchObject({ fuente: 'georef', dudosa: true, motivo: expect.stringMatching(/más de una calle/) })
    expect(r).not.toHaveProperty('entreCalles')
  })

  it('la que se llama como la pedida manda sobre las que la contienen ("San Martín" → "AV SAN MARTIN")', async () => {
    const r = await geo.geocodificar({ texto: 'San Martin 2900, CABA' })
    expect(r).toMatchObject({ precision: 'exacta', dudosa: false, normalizada: expect.stringMatching(/^AV SAN MARTIN/) })
    expect((await geo.geocodificar({ texto: 'Eva Peron 1200, 1650, San Martin' }))?.normalizada).toMatch(/EVA PERON/)
  })

  it('encuentra las calles con números escritos de otra forma ("1° de Mayo", "Nueve de Julio", "Tres de Febrero")', async () => {
    expect(await geo.geocodificar({ texto: '1° de Mayo 1500, 1702, Ciudadela' })).toMatchObject({ precision: 'exacta', dudosa: false, normalizada: expect.stringMatching(/1RO DE MAYO/) })
    expect(await geo.geocodificar({ texto: 'Nueve de Julio 500, Lomas de Zamora' })).toMatchObject({ precision: 'exacta', dudosa: false, normalizada: expect.stringMatching(/^9 DE JULIO/) })
    expect(await geo.geocodificar({ texto: 'Tres de Febrero 1000, CABA' })).toMatchObject({ precision: 'exacta', dudosa: false, departamento: 'Comuna 14' })
  })

  it('con sólo el apellido la encuentra si es la misma calle escrita más corta', async () => {
    const r = await geo.geocodificar({ texto: 'GRAL JOSE MARIA PIRAN 46, 1770, TAPIALES' })
    expect(r).toMatchObject({ fuente: 'georef', precision: 'exacta', dudosa: false, departamento: 'La Matanza' })
  })

  it('sin altura no la da por exacta: sólo la calle, para revisar', async () => {
    const r = await geo.geocodificar({ texto: 'Av. Int. Francisco Rabanal, CABA' })
    expect(r).toMatchObject({ precision: 'calle', dudosa: true, motivo: 'La dirección no tiene altura: sólo la calle.' })
  })

  it('lo que Georef no tiene lo busca en Nominatim', async () => {
    const r = await geo.geocodificar({ texto: 'COLECTORA ESTE RAMAL ESCOBAR 2348, 1625, ESCOBAR' })
    expect(r).toMatchObject({ fuente: 'nominatim', precision: 'exacta', dudosa: false })
  })

  it('usa el caché y "volver a geocodificar" lo saltea', async () => {
    const texto = 'Av. Int. Francisco Rabanal 2886, C1437 Cdad. Autónoma de Buenos Aires'
    const antes = llamadas.length
    await geo.geocodificar({ texto })
    expect(llamadas.length).toBe(antes)
    await geo.geocodificar({ texto }, { sinCache: true })
    expect(llamadas.length).toBeGreaterThan(antes)
  })

  it('si Georef está caído no guarda un "no encontrado"', async () => {
    georefCaido = true
    try {
      const texto = 'Pergamino 3751, C1437 Cdad. Autónoma de Buenos Aires'
      expect(await geo.geocodificar({ texto })).toBeNull()
      georefCaido = false
      expect(await geo.geocodificar({ texto })).toMatchObject({ precision: 'exacta', departamento: 'Comuna 8' })
    } finally {
      georefCaido = false
    }
  })

  it('"estricto": si un proveedor no respondió, lanza en vez de devolver lo que haya (para no corregir un punto guardado a medias)', async () => {
    georefCaido = true
    try {
      const texto = 'COLECTORA ESTE RAMAL ESCOBAR 2348, 1625, ESCOBAR'
      // Sin "estricto", lo de Nominatim; con "estricto", el error (y no se guarda nada en el caché).
      await expect(geo.geocodificar({ texto }, { sinCache: true, estricto: true })).rejects.toThrow(/no respondió/)
      expect(await geo.geocodificar({ texto }, { sinCache: true })).toMatchObject({ fuente: 'nominatim' })
    } finally {
      georefCaido = false
    }
  })

  it('un "no encontrado" guardado con las reglas viejas se vuelve a buscar (con las nuevas quizás aparece)', async () => {
    const texto = 'Eva Peron 1250, 1650, San Martin'
    await database.db.insert(geocache).values({ clave: normalizarClave(texto), lat: null, lng: null, fuente: 'ninguno', precision: null, respuesta: null })
    expect(await geo.geocodificar({ texto })).toMatchObject({ fuente: 'georef', precision: 'exacta', normalizada: expect.stringMatching(/EVA PERON/) })
  })

  it('Zárate y Campana están dentro del AMBA (no quedan para revisar por eso)', async () => {
    expect(dentroDeAmba(-34.0975, -59.0275)).toBe(true) // Zárate
    expect(dentroDeAmba(-34.165, -58.959)).toBe(true) // Campana
    expect(dentroDeAmba(-32.95, -60.65)).toBe(false) // Rosario
    expect(dentroDeAmba(-35.57, -58.01)).toBe(false) // Chascomús
    const r = await geo.geocodificar({ texto: 'JOSÉ MARTI 1645, -, ZARATE' })
    expect(r).toMatchObject({ fuente: 'georef', precision: 'exacta', dudosa: false, departamento: 'Zárate' })
  })

  it('buscar con Georef caído igual ofrece lo de Nominatim (aunque la localidad no esté en el diccionario)', async () => {
    georefCaido = true
    try {
      const lista = await geo.buscar('Belgrano 100, Glew')
      expect(lista).toHaveLength(1)
      expect(lista[0]).toMatchObject({ fuente: 'nominatim', precision: 'exacta' })
    } finally {
      georefCaido = false
    }
  })

  it('con GEOCODER=nominatim, buscar no le pregunta nada a Georef', async () => {
    const soloNominatim = new GeocodificadorEncadenado(database.db, silentLogger, { orden: ['nominatim'], fetch: fetchFalso, georefUrl: 'http://georef.falso/api', nominatimUrl: 'http://nominatim.falso', pausaNominatimMs: 0 })
    const antes = llamadas.length
    const lista = await soloNominatim.buscar('Belgrano 100, Glew')
    expect(lista).toHaveLength(1)
    expect(llamadas.slice(antes).some((l) => l.includes('/api/'))).toBe(false)
  })

  it('buscar devuelve candidatos sin repetir, los del AMBA primero', async () => {
    const lista = await geo.buscar('Pergamino 3751')
    expect(lista.length).toBe(2)
    expect(lista[0].departamento).toBe('Comuna 8')
    expect(lista.every((c) => c.fuente === 'georef')).toBe(true)
  })
})
