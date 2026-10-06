/**
 * Cómo se lee una dirección de Odoo. Vienen escritas de mil maneras:
 *
 *   "Av. Int. Francisco Rabanal 2886, C1437 Cdad. Autónoma de Buenos Aires"
 *   "CALLE 11 NUMERO 4878/80/82 BERAZATEGUI BERAZATEGUI, 1884, BERAZATEGUI"
 *   "PADILLA 422 - Piso 2, Depto 5, 1414, CABA"
 *   "AV LIRIO 603 SAN FRANCISCO SOLANO - ALTE BROWN, -, SAN FRANCISCO SOLANO - ALTE BROWN"
 *   "Diagonal Lisandro de la Torre entre la Calle 24 y la Calle 26, 1880, PLATANOS (Berazategui)"
 *   "JUAN MANUEL DE ROSAS 5158, 1174, SAN JUSTO"   ← el CP dice CABA, la localidad dice La Matanza
 *
 * Esto las parte en calle, altura, entre calles, CP, localidad, partido y provincia, sin red. Qué
 * zona (provincia + partido/comuna) corresponde a la localidad lo resuelve geocodificador.ts.
 */

/** Mayúsculas, sin acentos, sin puntos ni signos, espacios simples. */
export function plano(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/Ñ/g, 'N')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// ───────────────────────────── CABA ─────────────────────────────

/** Los 48 barrios porteños (y cómo los escriben) → su comuna. */
const BARRIOS: Record<string, number> = {}
for (const [comuna, nombres] of [
  [1, 'RETIRO, SAN NICOLAS, PUERTO MADERO, SAN TELMO, MONTSERRAT, MONSERRAT, CONSTITUCION, MICROCENTRO, TRIBUNALES'],
  [2, 'RECOLETA, BARRIO NORTE'],
  [3, 'BALVANERA, SAN CRISTOBAL, ONCE, ABASTO'],
  [4, 'LA BOCA, BOCA, BARRACAS, PARQUE PATRICIOS, NUEVA POMPEYA, POMPEYA'],
  [5, 'ALMAGRO, BOEDO'],
  [6, 'CABALLITO'],
  [7, 'FLORES, PARQUE CHACABUCO, BAJO FLORES'],
  [8, 'VILLA SOLDATI, SOLDATI, VILLA RIACHUELO, VILLA LUGANO, LUGANO'],
  [9, 'LINIERS, MATADEROS, PARQUE AVELLANEDA'],
  [10, 'VILLA REAL, MONTE CASTRO, VERSALLES, FLORESTA, VELEZ SARSFIELD, VILLA LURO'],
  [11, 'VILLA GENERAL MITRE, VILLA GRAL MITRE, VILLA DEVOTO, DEVOTO, VILLA DEL PARQUE, VILLA SANTA RITA'],
  [12, 'COGHLAN, SAAVEDRA, VILLA URQUIZA, VILLA PUEYRREDON'],
  [13, 'NUNEZ, BELGRANO, COLEGIALES'],
  [14, 'PALERMO'],
  [15, 'CHACARITA, VILLA CRESPO, LA PATERNAL, PATERNAL, VILLA ORTUZAR, AGRONOMIA, PARQUE CHAS'],
] as const) {
  for (const n of nombres.split(', ')) BARRIOS[n] = comuna
}

const RX_CABA_TEXTO = /^(CABA|C A B A|CAP FED|CAPITAL FEDERAL|CAPITAL|CIUDAD AUTONOMA( DE)?( BUENOS AIRES| BS AS)?|CDAD AUTONOMA( DE)?( BUENOS AIRES| BS AS)?|C AUTONOMA( DE)?( BUENOS AIRES)?|CIUDAD DE BUENOS AIRES|CDAD DE BUENOS AIRES|CIUDAD AUTONOMA DE BS AS)$/

// ───────────────────────────── Conurbano ─────────────────────────────

/** Partidos del AMBA (nombre de Georef) y cómo los escriben. */
export const PARTIDOS_AMBA: Record<string, string> = {}
for (const [nombre, alias] of [
  ['Almirante Brown', 'ALTE BROWN, ALMTE BROWN, ALM BROWN, A BROWN'],
  ['Avellaneda', ''],
  ['Berazategui', ''],
  ['Berisso', ''],
  ['Brandsen', 'CORONEL BRANDSEN, CNEL BRANDSEN'],
  ['Campana', ''],
  ['Cañuelas', ''],
  ['Ensenada', ''],
  ['Escobar', ''],
  ['Esteban Echeverría', 'E ECHEVERRIA, ECHEVERRIA'],
  ['Exaltación de la Cruz', ''],
  ['Ezeiza', ''],
  ['Florencio Varela', 'F VARELA, FCIO VARELA'],
  ['General Las Heras', 'GRAL LAS HERAS'],
  ['General Rodríguez', 'GRAL RODRIGUEZ'],
  ['General San Martín', 'SAN MARTIN, GRAL SAN MARTIN, GRL SAN MARTIN'],
  ['Hurlingham', ''],
  ['Ituzaingó', ''],
  ['José C. Paz', 'JOSE C PAZ, JOSE CLEMENTE PAZ, J C PAZ'],
  ['La Matanza', 'MATANZA'],
  ['La Plata', ''],
  ['Lanús', ''],
  ['Lomas de Zamora', 'LOMAS'],
  ['Luján', ''],
  ['Malvinas Argentinas', 'MALVINAS ARG'],
  ['Marcos Paz', ''],
  ['Merlo', ''],
  ['Moreno', ''],
  ['Morón', ''],
  ['Pilar', ''],
  ['Presidente Perón', 'PTE PERON, PRES PERON'],
  ['Quilmes', ''],
  ['San Fernando', ''],
  ['San Isidro', ''],
  ['San Miguel', ''],
  ['San Vicente', ''],
  ['Tigre', ''],
  ['Tres de Febrero', '3 DE FEBRERO, TRES DE FEB'],
  ['Vicente López', 'V LOPEZ, VTE LOPEZ, VICENTE LOPEZ'],
  ['Zárate', ''],
] as const) {
  PARTIDOS_AMBA[plano(nombre)] = nombre
  for (const a of alias.split(', ').filter(Boolean)) PARTIDOS_AMBA[a] = nombre
}

/** Localidades que Georef no encuentra por cómo se escriben. */
const LOCALIDADES_ALIAS: Record<string, string> = {
  MONTEGRANDE: 'MONTE GRANDE',
  'ING BUDGE': 'INGENIERO BUDGE',
  'SAN FCO SOLANO': 'SAN FRANCISCO SOLANO',
  'GRAL PACHECO': 'GENERAL PACHECO',
  'GRAL RODRIGUEZ': 'GENERAL RODRIGUEZ',
  'CDOR SARRATEA': 'CONTADOR SARRATEA',
  'WILLIAMS MORRIS': 'WILLIAM C MORRIS',
  'WILLIAM MORRIS': 'WILLIAM C MORRIS',
}
/** Localidades del conurbano que no figuran como tales en Georef → su partido. */
const LOCALIDAD_A_PARTIDO: Record<string, string> = {
  'INGENIERO BUDGE': 'Lomas de Zamora',
  'VILLA FIORITO': 'Lomas de Zamora',
  FIORITO: 'Lomas de Zamora',
  'SAN JUSTO': 'La Matanza',
  'RAMOS MEJIA': 'La Matanza',
  TAPIALES: 'La Matanza',
  'LA TABLADA': 'La Matanza',
  'ISIDRO CASANOVA': 'La Matanza',
  'GONZALEZ CATAN': 'La Matanza',
  'GREGORIO DE LAFERRERE': 'La Matanza',
  LAFERRERE: 'La Matanza',
  'MONTE GRANDE': 'Esteban Echeverría',
  'LUIS GUILLON': 'Esteban Echeverría',
  BURZACO: 'Almirante Brown',
  ADROGUE: 'Almirante Brown',
  CLAYPOLE: 'Almirante Brown',
  'RAFAEL CALZADA': 'Almirante Brown',
  'JOSE MARMOL': 'Almirante Brown',
  LONGCHAMPS: 'Almirante Brown',
  BERNAL: 'Quilmes',
  EZPELETA: 'Quilmes',
  'DON BOSCO': 'Quilmes',
  'QUILMES OESTE': 'Quilmes',
  'LANUS OESTE': 'Lanús',
  'LANUS ESTE': 'Lanús',
  'REMEDIOS DE ESCALADA': 'Lanús',
  'VALENTIN ALSINA': 'Lanús',
  GERLI: 'Avellaneda',
  SARANDI: 'Avellaneda',
  WILDE: 'Avellaneda',
  'DOCK SUD': 'Avellaneda',
  'VILLA DOMINICO': 'Avellaneda',
  PLATANOS: 'Berazategui',
  HUDSON: 'Berazategui',
  RANELAGH: 'Berazategui',
  'GRAND BOURG': 'Malvinas Argentinas',
  'LOS POLVORINES': 'Malvinas Argentinas',
  'PABLO NOGUES': 'Malvinas Argentinas',
  TORTUGUITAS: 'Malvinas Argentinas',
  TRUJUI: 'Moreno',
  'PASO DEL REY': 'Moreno',
  'FRANCISCO ALVAREZ': 'Moreno',
  CASTELAR: 'Morón',
  HAEDO: 'Morón',
  'EL PALOMAR': 'Morón',
  'VILLA SARMIENTO': 'Morón',
  CIUDADELA: 'Tres de Febrero',
  CASEROS: 'Tres de Febrero',
  'SANTOS LUGARES': 'Tres de Febrero',
  'MARTIN CORONADO': 'Tres de Febrero',
  'WILLIAM C MORRIS': 'Hurlingham',
  'VILLA TESEI': 'Hurlingham',
  BOULOGNE: 'San Isidro',
  MARTINEZ: 'San Isidro',
  'BECCAR': 'San Isidro',
  'VILLA ADELINA': 'San Isidro',
  OLIVOS: 'Vicente López',
  'FLORIDA': 'Vicente López',
  MUNRO: 'Vicente López',
  'VILLA MARTELLI': 'Vicente López',
  BENAVIDEZ: 'Tigre',
  'GENERAL PACHECO': 'Tigre',
  'DON TORCUATO': 'Tigre',
  'EL TALAR': 'Tigre',
  BELLA: 'San Miguel',
  'BELLA VISTA': 'San Miguel',
  'MUNIZ': 'San Miguel',
  'VILLA BALLESTER': 'General San Martín',
  'JOSE LEON SUAREZ': 'General San Martín',
  'SAN ANDRES': 'General San Martín',
  'VILLA LYNCH': 'General San Martín',
  'BELEN DE ESCOBAR': 'Escobar',
  GARIN: 'Escobar',
  'DEL VISO': 'Pilar',
  'PRESIDENTE DERQUI': 'Pilar',
  'PARQUE SAN MARTIN': 'Merlo',
  'TRISTAN SUAREZ': 'Ezeiza',
  'CIUDAD EVITA': 'La Matanza',
  'VILLA MADERO': 'La Matanza',
  'ALDO BONZI': 'La Matanza',
  'LOMAS DEL MIRADOR': 'La Matanza',
  'VILLA LUZURIAGA': 'La Matanza',
  'BANFIELD': 'Lomas de Zamora',
  TEMPERLEY: 'Lomas de Zamora',
  TURDERA: 'Lomas de Zamora',
  LLAVALLOL: 'Lomas de Zamora',
}

// ───────────────────────────── Provincias ─────────────────────────────

/** Id de provincia de Georef por nombre. */
export const PROVINCIAS: Record<string, string> = {
  'BUENOS AIRES': '06',
  'PROVINCIA DE BUENOS AIRES': '06',
  'PCIA DE BUENOS AIRES': '06',
  'PCIA BS AS': '06',
  'BS AS': '06',
  CATAMARCA: '10',
  CORDOBA: '14',
  CORRIENTES: '18',
  CHACO: '22',
  CHUBUT: '26',
  'ENTRE RIOS': '30',
  FORMOSA: '34',
  JUJUY: '38',
  'LA PAMPA': '42',
  'LA RIOJA': '46',
  MENDOZA: '50',
  MISIONES: '54',
  NEUQUEN: '58',
  'RIO NEGRO': '62',
  SALTA: '66',
  'SAN JUAN': '70',
  'SAN LUIS': '74',
  'SANTA CRUZ': '78',
  'SANTA FE': '82',
  'SANTIAGO DEL ESTERO': '86',
  'TIERRA DEL FUEGO': '94',
  TUCUMAN: '90',
}

/** Primera letra del CPA → provincia. */
const LETRA_CPA: Record<string, string> = {
  A: '66', B: '06', C: '02', D: '74', E: '30', F: '46', G: '86', H: '22', J: '70', K: '10', L: '42', M: '50', N: '54',
  P: '34', Q: '58', R: '62', S: '82', T: '90', U: '26', V: '94', W: '18', X: '14', Y: '38', Z: '78',
}

// ───────────────────────────── La calle ─────────────────────────────

/** Tipos de vía: Georef no los quiere en la búsqueda ("Av. San Pedrito 3434" no lo encuentra). */
const TIPOS = new Set(['AV', 'AVDA', 'AVENIDA', 'BV', 'BVD', 'BLVD', 'BOULEVARD', 'BULEVAR', 'PJE', 'PSJE', 'PASAJE', 'DIAG', 'DIAGONAL', 'C', 'CALLE', 'CNO', 'CAMINO'])
/** Títulos: Georef los guarda abreviados ("AV INT RABANAL", "TTE GRAL JUAN D PERON"). */
export const TITULOS = new Set(
  (
    'INT INTENDENTE INTEDENTE GRAL GRL GENERAL TTE TENIENTE DR DOCTOR DRA DOCTORA PROF PROFESOR ING INGENIERO CNEL CORONEL ' +
    'PTE PRESIDENTE PRES GOB GDOR GOBERNADOR ALTE ALMIRANTE BRIG BRIGADIER COMOD COMODORO CAP CAPITAN CPTAN SGTO SARGENTO CABO ' +
    'MONS MONSENOR PBRO PRESBITERO PADRE FRAY SOR HNO HERMANO MTRO MAESTRO CMTE CMDTE COMANDANTE MAYOR MY CDTE TENIENTE ' +
    'SUBTTE SUBTENIENTE GDOR DIP DIPUTADO SEN SENADOR CONCEJAL ARQ ARQUITECTO LIC LICENCIADO CDOR CONTADOR'
  ).split(' '),
)
/** Abreviaturas de los nombres de calle → la palabra entera (Odoo y Georef abrevian distinto: "DR"/"DOCTOR", "STA"/"SANTA"). */
export const ABREVIATURAS: Record<string, string> = {}
for (const [entera, abrev] of [
  ['INTENDENTE', 'INT INTEDENTE'],
  ['GENERAL', 'GRAL GRL'],
  ['TENIENTE', 'TTE'],
  ['SUBTENIENTE', 'SUBTTE'],
  ['DOCTOR', 'DR'],
  ['DOCTORA', 'DRA'],
  ['PROFESOR', 'PROF'],
  ['INGENIERO', 'ING'],
  ['CORONEL', 'CNEL'],
  ['PRESIDENTE', 'PTE PRES'],
  ['GOBERNADOR', 'GOB GDOR'],
  ['ALMIRANTE', 'ALTE'],
  ['BRIGADIER', 'BRIG'],
  ['COMODORO', 'COMOD'],
  ['CAPITAN', 'CAP CPTAN'],
  ['SARGENTO', 'SGTO'],
  ['MONSENOR', 'MONS'],
  ['PRESBITERO', 'PBRO'],
  ['HERMANO', 'HNO'],
  ['MAESTRO', 'MTRO'],
  ['COMANDANTE', 'CMTE CMDTE CDTE'],
  ['MAYOR', 'MY'],
  ['DIPUTADO', 'DIP'],
  ['SENADOR', 'SEN'],
  ['ARQUITECTO', 'ARQ'],
  ['LICENCIADO', 'LIC'],
  ['CONTADOR', 'CDOR'],
  ['SANTA', 'STA'],
  ['SANTO', 'STO'],
  ['NUESTRA', 'NTRA'],
  ['SENORA', 'SRA'],
] as const) {
  for (const a of abrev.split(' ')) ABREVIATURAS[a] = entera
}

// ───────────────────────────── Números en los nombres ─────────────────────────────

const CARDINALES: Record<string, number> = {}
'UNO DOS TRES CUATRO CINCO SEIS SIETE OCHO NUEVE DIEZ ONCE DOCE TRECE CATORCE QUINCE DIECISEIS DIECISIETE DIECIOCHO DIECINUEVE VEINTE VEINTIUNO VEINTIDOS VEINTITRES VEINTICUATRO VEINTICINCO VEINTISEIS VEINTISIETE VEINTIOCHO VEINTINUEVE'
  .split(' ')
  .forEach((x, i) => (CARDINALES[x] = i + 1))
const DECENAS: Record<string, number> = { TREINTA: 30, CUARENTA: 40, CINCUENTA: 50, SESENTA: 60, SETENTA: 70, OCHENTA: 80, NOVENTA: 90 }
const PRIMERO = new Set(['PRIMERO', 'PRIMERA', 'PRIMER'])

/**
 * Los números de un nombre de calle en cifras, para comparar cómo lo escribe Odoo con cómo lo tiene
 * Georef: "1RO DE MAYO" / "1 DE MAYO" / "PRIMERO DE MAYO" → "1 DE MAYO"; "NUEVE DE JULIO" → "9 DE
 * JULIO"; "TREINTA Y TRES ORIENTALES" → "33 ORIENTALES". Una palabra suelta que es un número sólo se
 * pasa si es una fecha (va seguida de "DE"): "DON SEGUNDO SOMBRA" o "LAS CUATRO" quedan como están.
 */
export function enCifras(ts: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i]
    const ordinal = /^(\d+)(?:RO|RA|ER|ERA|DO|DA|TO|TA|MO|MA|VO|VA|NO|NA)$/.exec(t)
    if (ordinal) out.push(String(Number(ordinal[1])))
    else if (DECENAS[t] && ts[i + 1] === 'Y' && (CARDINALES[ts[i + 2]] ?? 10) < 10) {
      out.push(String(DECENAS[t] + CARDINALES[ts[i + 2]]))
      i += 2
    } else if (ts[i + 1] === 'DE' && (CARDINALES[t] || DECENAS[t] || PRIMERO.has(t))) out.push(String(CARDINALES[t] ?? DECENAS[t] ?? 1))
    else out.push(t)
  }
  return out
}

/** Cómo escribe Georef los números de un nombre: "NUEVE DE JULIO" → "9 DE JULIO"; el 1 de las fechas, "1RO DE MAYO". */
function comoGeoref(ts: string[]): string[] {
  return enCifras(ts).map((x, i, xs) => (x === '1' && xs[i + 1] === 'DE' ? '1RO' : x))
}

/** Lo que viene después de la altura y no es una dirección. */
const RX_RUIDO =
  /\b(PISO|P|PB|PA|DTO|DPTO|DEPTO|DEPARTAMENTO|DEP|UF|U F|UNIDAD FUNCIONAL|UNIDAD|LOCAL|LOC|OF|OFICINA|TIMBRE|TORRE|BLOCK|MODULO|MOD|NAVE|GALPON|DEPOSITO|DEP|PORTON|PUERTA|LOTE|MZ|MZA|MANZANA|CASA|BARRIO PRIVADO|CC|COUNTRY|PARCELA|ENTRADA|INTERNO|INT)\b/

export type DireccionPartida = {
  /** La calle con su altura, limpia ("SAN PEDRITO 3434"); sin altura si no tiene. */
  calle: string
  /** Sólo el nombre de la calle, como venía (sin tipo ni ruido): "INT FRANCISCO RABANAL". */
  nombreCalle: string
  altura: number | null
  /** "X entre A y B": las dos calles. */
  entre: [string, string] | null
  /** El código postal tal cual (C1437FMY, 1884). */
  cp: string | null
  /** Los 4 números del CP. */
  cp4: number | null
  /** La localidad o el barrio ("SAN FRANCISCO SOLANO", "BARRACAS"). */
  localidad: string | null
  /** El partido si vino aparte ("ALTE BROWN", el de "(Berazategui)"). */
  partido: string | null
  /** Provincia de Georef si la dirección la dice o el CP la delata. */
  provincia: string | null
  esCaba: boolean
  /** Comuna, si la localidad es un barrio porteño. */
  comuna: number | null
}

const esNumero = (t: string) => /^\d+[A-Z]?$/.test(t)
/** Lo que antecede al número de una calle numerada ("CALLE 15", "DIAGONAL 74", "RUTA 8"). */
const PREFIJOS_NUMERADA = new Set(['CALLE', 'DIAGONAL', 'DIAG', 'AV', 'AVDA', 'AVENIDA', 'RUTA', 'RN', 'RP', 'PASAJE', 'PJE', 'C'])
const RX_CP = /^(?:CP\s*)?([A-Z]?)\s?(\d{4})(?:\s?([A-Z]{3})(?=\s|$))?/

/** Saca repeticiones ("JOSE C PAZ JOSE C PAZ" → "JOSE C PAZ"). */
export function sinRepetir(s: string): string {
  const t = s.split(' ').filter(Boolean)
  for (let n = Math.floor(t.length / 2); n >= 1; n--) {
    for (let i = 0; i + 2 * n <= t.length; i++) {
      if (t.slice(i, i + n).join(' ') === t.slice(i + n, i + 2 * n).join(' ')) {
        t.splice(i + n, n)
        return sinRepetir(t.join(' '))
      }
    }
  }
  return t.join(' ')
}

/** `aparte`: el partido vino entre paréntesis ("PLATANOS (Berazategui)"): ése manda. */
type Lugar = { localidad?: string; partido?: string; provincia?: string; caba?: boolean; comuna?: number; aparte?: boolean }

/**
 * Con qué empiezan las localidades cuyo nombre termina como un partido: "PARQUE SAN MARTIN" (Merlo)
 * no es "PARQUE" en el partido de San Martín, es todo el nombre de la localidad.
 */
const PREFIJOS_LOCALIDAD = new Set(['PARQUE', 'VILLA', 'BARRIO', 'BO'])

/** ¿Este texto es un lugar conocido (CABA, un barrio, un partido del AMBA, una provincia)? */
function comoLugar(texto: string): Lugar | null {
  const t = sinRepetir(plano(texto))
  if (!t || /^\d+$/.test(t)) return null
  if (RX_CABA_TEXTO.test(t)) return { caba: true }
  if (BARRIOS[t]) return { caba: true, localidad: t, comuna: BARRIOS[t] }
  if (t === 'BUENOS AIRES') return { provincia: 'BA?' }
  if (PROVINCIAS[t]) return { provincia: PROVINCIAS[t] }
  if (PARTIDOS_AMBA[t]) return { partido: PARTIDOS_AMBA[t], localidad: t }
  return null
}

/**
 * Los lugares de un pedazo de texto, reconociendo los conocidos desde el final:
 * "PARQUE PATRICIOS CABA" → barrio + CABA; "SAN FRANCISCO SOLANO ALTE BROWN" → localidad + partido.
 * Lo que queda adelante sin reconocer es la localidad (salvo con soloConocidos).
 */
function lugaresDe(texto: string, soloConocidos = false): Lugar[] {
  let t = sinRepetir(plano(texto)).split(' ').filter(Boolean)
  const out: Lugar[] = []
  while (t.length) {
    let hallado = false
    for (let k = Math.min(5, t.length); k >= 1; k--) {
      const l = comoLugar(t.slice(t.length - k).join(' '))
      if (l?.partido && PREFIJOS_LOCALIDAD.has(t[t.length - k - 1] ?? '')) continue
      if (l) {
        out.unshift(l)
        t = t.slice(0, t.length - k)
        hallado = true
        break
      }
    }
    if (!hallado) break
  }
  const resto = t.join(' ')
  if (resto && !soloConocidos && /[A-Z]{3}/.test(resto)) out.unshift({ localidad: sinRepetir(resto) })
  return out
}

/**
 * "Av. Crovara 101, 1766, La Tablada" → { calle: 'CROVARA 101', altura: 101, cp: '1766', localidad: 'LA TABLADA', … }.
 */
export function partirDireccion(texto: string): DireccionPartida {
  let t = texto.normalize('NFC').replace(/\s+/g, ' ').trim()
  // Lo que va entre paréntesis: un partido ("(Berazategui)") o ruido ("(GALPON)", "(ENCALADA 2)").
  const parentesis: string[] = []
  t = t.replace(/\(([^)]*)\)/g, (_, adentro: string) => {
    parentesis.push(adentro)
    return ' '
  })
  t = t
    .replace(/[°º]/g, ' ')
    .replace(/\bN\s*(?=\d)/g, ' ')
    .replace(/\bS\s*\/\s*N\b/gi, ' ')
  const partes = t
    .split(/\s*,\s*|\s+-\s+|\s*;\s*/)
    .map((p) => p.trim())
    .filter(Boolean)

  const salida: DireccionPartida = { calle: '', nombreCalle: '', altura: null, entre: null, cp: null, cp4: null, localidad: null, partido: null, provincia: null, esCaba: false, comuna: null }
  const lugares: Lugar[] = []
  let cpProvincia: string | null = null

  /** Un CP (y lo que venga pegado atrás: "C1437 Cdad. Autónoma de Buenos Aires"). */
  const verCp = (p: string): boolean => {
    const pl = plano(p)
    const m = RX_CP.exec(pl)
    if (!m) return false
    if (!salida.cp) {
      salida.cp = m[1] + m[2] + (m[3] ?? '')
      salida.cp4 = Number(m[2])
      if (m[1]) cpProvincia = LETRA_CPA[m[1]] ?? null
    }
    const resto = pl.slice(m[0].length).trim()
    if (resto) analizarLugar(resto)
    return true
  }
  const analizarLugar = (p: string) => {
    const pl = plano(p)
    if (!pl || /^0+$/.test(pl) || /^(BARRIO|B)\b/.test(pl)) return
    if (RX_CP.test(pl) && verCp(pl)) return
    const iRuido = pl.search(RX_RUIDO)
    if (iRuido === 0) {
      lugares.push(...lugaresDe(pl, true))
      return
    }
    lugares.push(...lugaresDe(iRuido > 0 ? pl.slice(0, iRuido) : pl))
  }

  // ── La primera parte es la calle (con su altura y, a veces, la localidad pegada atrás).
  const primera = (partes.shift() ?? '').replace(/(\d+)(\s*[/-]\s*\d+)+/g, '$1')
  let tokens = plano(primera).split(' ').filter(Boolean)

  // "X entre A y B" / "X esq. A": se separa antes de buscar la altura.
  const iEntre = tokens.findIndex((x, i) => i > 0 && (x === 'ENTRE' || x === 'ESQ' || x === 'ESQUINA'))
  if (iEntre > 0) {
    const resto = tokens.slice(iEntre + 1).filter((x) => x !== 'LA' && x !== 'EL' && x !== 'LAS' && x !== 'LOS')
    if (tokens[iEntre] === 'ENTRE') {
      const iY = resto.indexOf('Y')
      if (iY > 0) salida.entre = [resto.slice(0, iY).join(' '), resto.slice(iY + 1).join(' ')]
    } else if (resto.length) salida.entre = [resto.join(' '), '']
    tokens = tokens.slice(0, iEntre)
  }

  let iAltura = -1
  for (let i = 0; i < tokens.length; i++) {
    if (!esNumero(tokens[i])) continue
    if (i === 0) continue // "25 DE MAYO 123", "15 1234" (calle numerada)
    const previo = tokens[i - 1]
    const marcado = /^(NRO|NUM|NUMERO|NO)$/.test(previo)
    if (!marcado && i === 1 && PREFIJOS_NUMERADA.has(previo)) continue // "CALLE 15", "DIAGONAL 74", "RUTA 8"
    if (!marcado && tokens[i + 1] === 'DE') continue // "CALLE 25 DE MAYO"
    if (!marcado && previo === 'KM') continue
    iAltura = i
    break
  }
  let nombreTokens = iAltura >= 0 ? tokens.slice(0, iAltura) : tokens
  const despues = iAltura >= 0 ? tokens.slice(iAltura + 1) : []
  if (iAltura >= 0) salida.altura = Number(tokens[iAltura].replace(/\D.*$/, ''))
  nombreTokens = nombreTokens.filter((x) => !/^(NRO|NUM|NUMERO)$/.test(x))
  if (nombreTokens.at(-1) === 'SN') nombreTokens.pop()
  // "DE LOS CONSTITUYENTES AV." → el tipo al final también se va.
  while (nombreTokens.length > 1 && TIPOS.has(nombreTokens.at(-1)!) && nombreTokens.at(-1) !== 'CALLE') nombreTokens.pop()
  // Tipo adelante: se va, salvo "CALLE 15" (la calle numerada se llama así en Georef).
  while (nombreTokens.length > 1 && TIPOS.has(nombreTokens[0]) && !(nombreTokens[0] === 'CALLE' && esNumero(nombreTokens[1]))) nombreTokens.shift()
  salida.nombreCalle = nombreTokens.join(' ')
  salida.calle = [salida.nombreCalle, salida.altura ?? ''].join(' ').trim()

  // Lo que quedó pegado después de la altura: un CP, ruido (piso, nave, depósito) o la localidad.
  if (despues.length) {
    const sinCp = despues.filter((x) => {
      if (/^[A-Z]?\d{4}[A-Z]{0,3}$/.test(x)) {
        verCp(x)
        return false
      }
      return true
    })
    if (sinCp.length) analizarLugar(sinCp.join(' '))
  }
  for (const p of partes) {
    if (/^[-.]+$/.test(p)) continue
    analizarLugar(p)
  }
  for (const p of parentesis) {
    const l = comoLugar(p)
    if (l?.partido) lugares.push({ partido: l.partido, aparte: true })
    else if (l) lugares.push(l)
    else if (!RX_RUIDO.test(plano(p)) && !/\d/.test(p) && plano(p)) lugares.push({ localidad: plano(p) })
  }

  // ── De todo lo que pareció un lugar, qué queda.
  const caba = lugares.some((l) => l.caba)
  const barrio = lugares.find((l) => l.comuna)
  // Si nombra más de un partido: el de los paréntesis y, si no, el último (lo más general va al final).
  const partidos = lugares.filter((l) => l.partido)
  const partido = (partidos.find((l) => l.aparte) ?? partidos.at(-1))?.partido ?? null
  const provinciaTexto = lugares.find((l) => l.provincia && l.provincia !== 'BA?')?.provincia ?? null
  const localidades = lugares.filter((l) => l.localidad && !l.caba && !l.partido).map((l) => l.localidad!)
  const localidad = localidades[0] ?? lugares.find((l) => l.localidad && !l.caba)?.localidad ?? null

  // CABA: si nombra un barrio, si lo dice (y no nombra otro lugar), o si el CP es porteño y no nombra
  // otro lugar. "Provincia de Buenos Aires" con un CP porteño es un error de carga: manda el CP.
  const cpCaba = (salida.cp4 != null && salida.cp4 >= 1000 && salida.cp4 < 1500) || cpProvincia === '02'
  const otroLugar = Boolean(partido || (provinciaTexto && provinciaTexto !== '06') || localidades.length)
  salida.esCaba = Boolean(barrio) || (caba && !otroLugar) || (cpCaba && !otroLugar)
  salida.comuna = salida.esCaba ? (barrio?.comuna ?? null) : null
  salida.localidad = salida.esCaba ? (barrio?.localidad ?? null) : localidad
  salida.partido = salida.esCaba ? null : partido
  if (salida.esCaba) salida.provincia = '02'
  else if (provinciaTexto) salida.provincia = provinciaTexto
  else if (partido) salida.provincia = '06'
  else if (cpProvincia && cpProvincia !== '02') salida.provincia = cpProvincia
  else if (salida.cp4 != null && ((salida.cp4 >= 1600 && salida.cp4 < 2000) || (salida.cp4 >= 6000 && salida.cp4 < 8200) || (salida.cp4 >= 2800 && salida.cp4 < 2815))) salida.provincia = '06'
  if (salida.localidad && LOCALIDADES_ALIAS[salida.localidad]) salida.localidad = LOCALIDADES_ALIAS[salida.localidad]
  if (!salida.partido && salida.localidad && LOCALIDAD_A_PARTIDO[salida.localidad] && (!salida.provincia || salida.provincia === '06')) {
    salida.partido = LOCALIDAD_A_PARTIDO[salida.localidad]
    salida.provincia = '06'
  }
  return salida
}

/**
 * Variantes del nombre de la calle para Georef, de la más fiel a la más suelta:
 *   "INT FRANCISCO RABANAL" → ["INT FRANCISCO RABANAL", "FRANCISCO RABANAL", "FRANCISCO RABANAL"→ sin repetir, "RABANAL"]
 * La última (sólo el apellido) es una apuesta: si con ella aparecen varias calles, la dirección queda dudosa.
 */
export function variantesCalle(nombre: string): { texto: string; suelta: boolean }[] {
  const t = nombre.split(' ').filter(Boolean)
  const out: { texto: string; suelta: boolean }[] = []
  const agregar = (ts: string[], suelta = false) => {
    const s = ts.join(' ').trim()
    if (s && !out.some((o) => o.texto === s)) out.push({ texto: s, suelta })
  }
  agregar(t)
  // Georef no encuentra "NUEVE DE JULIO" ni "1 DE MAYO": los tiene como "9 DE JULIO" y "1RO DE MAYO".
  agregar(comoGeoref(t))
  const sinTitulos = t.filter((x, i) => !TITULOS.has(x) || i === t.length - 1)
  agregar(sinTitulos)
  const conIniciales = sinTitulos.filter((x) => x.length > 1 || esNumero(x))
  const sinIniciales = conIniciales.length ? conIniciales : sinTitulos
  agregar(sinIniciales)
  const significativas = sinIniciales.filter((x) => !['DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y'].includes(x))
  if (significativas.length > 2) agregar([significativas[0], significativas.at(-1)!])
  // "MONTE VERDE" → "MONTEVERDE" (Georef escribe algunas pegadas).
  if (significativas.length === 2 && significativas.every((x) => x.length >= 4 && !esNumero(x))) agregar([significativas.join('')])
  if (significativas.length > 1 && !esNumero(significativas.at(-1)!) && significativas.at(-1)!.length >= 4) agregar([significativas.at(-1)!], true)
  return out
}
