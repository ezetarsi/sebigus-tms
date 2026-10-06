/**
 * Números que escribe el analista, a la argentina: punto de miles y coma decimal ("676.141",
 * "1.234,5", "7,5"). Sin React: se prueba con vitest.
 */

/**
 * Lee un número escrito a la argentina. Vacío → null; lo que no es un número → NaN.
 *
 *  - "676.141" → 676141 · "1.000" → 1000 · "1.234,56" → 1234,56 · "7,5" → 7,5 · "$ 84.000" → 84000
 *  - Un punto que no separa miles de a tres es decimal ("7.5" → 7,5; "0.500" → 0,5).
 *  - "3OO", "300 b", "1,2,3" o "12.34.5" → NaN.
 */
export function leerNumero(texto: string): number | null {
  const s = texto.trim().replace(/^\$/, '').replace(/\s+/g, '')
  if (s === '') return null
  // Miles con punto (de a tres) y, opcional, decimales con coma.
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) && !s.startsWith('0.')) return Number(s.replace(/\./g, '').replace(',', '.'))
  // Sin miles, con coma decimal opcional ("676141", "7,5", ",5").
  if (/^\d*(,\d+)?$/.test(s) && /\d/.test(s)) return Number(`0${s}`.replace(',', '.'))
  // Un solo punto que no puede ser de miles: decimal ("7.5").
  if (/^\d+\.\d+$/.test(s)) return Number(s)
  return Number.NaN
}

const sinMiles = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2, useGrouping: false })
const conMiles = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 })

/** Un número para mostrar en un campo, a la argentina ("676.141", "7,5"). */
export function escribirNumero(n: number | null | undefined, opciones: { miles?: boolean } = {}): string {
  if (n == null || !Number.isFinite(n)) return ''
  return (opciones.miles === false ? sinMiles : conMiles).format(n)
}

export type ReglaCampo = {
  /** Cómo se llama el campo en la pantalla (para el mensaje). */
  etiqueta: string
  /** Qué vale si queda vacío (null = "sin límite"). Sin esto, vacío es un error. */
  vacio?: number | null
  entero?: boolean
  min?: number
  max?: number
}

/** Lee un campo numérico: el valor, o el error para mostrarle al analista. Nunca manda NaN ni lo borra. */
export function leerCampo(texto: string, regla: ReglaCampo): { valor: number | null } | { error: string } {
  const n = leerNumero(texto)
  if (n == null) return 'vacio' in regla ? { valor: regla.vacio ?? null } : { error: `Completá «${regla.etiqueta}».` }
  if (Number.isNaN(n)) return { error: `«${regla.etiqueta}»: «${texto.trim()}» no es un número. Usá punto para los miles y coma para los decimales.` }
  if (regla.entero && !Number.isInteger(n)) return { error: `«${regla.etiqueta}» va sin decimales.` }
  if (regla.min != null && n < regla.min) return { error: `«${regla.etiqueta}» tiene que ser por lo menos ${escribirNumero(regla.min)}.` }
  if (regla.max != null && n > regla.max) return { error: `«${regla.etiqueta}» no puede pasar de ${escribirNumero(regla.max)}.` }
  return { valor: n }
}

/** Los campos numéricos de Editar camión, tal como se escriben. */
export type CamposJornada = {
  capacidadBultos: string
  vueltasMax: string
  extraMaxMin: string
  pagasHoras: string
  cargaMin: string
  costoServicio: string
  costoHoraExtra: string
  costoRegresoOperario: string
}

export type NumerosJornada = {
  capacidadBultos: number | null
  vueltasMax: number
  extraMaxMin: number
  pagasMin: number
  cargaMin: number
  costoServicio: number
  costoHoraExtra: number
  costoRegresoOperario: number
}

/** Las reglas de cada campo (las mismas que valida el servidor, con mensajes para el analista). */
const REGLAS: Record<keyof CamposJornada, ReglaCampo> = {
  capacidadBultos: { etiqueta: 'Bultos por vuelta', vacio: null, entero: true, min: 1, max: 10_000 },
  vueltasMax: { etiqueta: 'Vueltas máximas', vacio: 1, entero: true, min: 1, max: 6 },
  extraMaxMin: { etiqueta: 'Extra máxima', vacio: 0, entero: true, min: 0, max: 600 },
  pagasHoras: { etiqueta: 'Horas pagas', vacio: 8, min: 1, max: 24 },
  cargaMin: { etiqueta: 'Minutos de carga', vacio: 0, entero: true, min: 0, max: 300 },
  costoServicio: { etiqueta: 'Servicio por el día', vacio: 0, min: 0, max: 100_000_000 },
  costoHoraExtra: { etiqueta: 'Hora extra', vacio: 0, min: 0, max: 100_000_000 },
  costoRegresoOperario: { etiqueta: 'Uber del operario', vacio: 0, min: 0, max: 10_000_000 },
}

/**
 * Lee los números de Editar camión. Si alguno no se entiende devuelve el error (no se guarda nada):
 * un texto inválido en «Bultos por vuelta» nunca deja el camión sin límite de capacidad.
 */
export function leerNumerosJornada(f: CamposJornada): { valores: NumerosJornada } | { error: string } {
  const v: Partial<Record<keyof CamposJornada, number | null>> = {}
  for (const k of Object.keys(REGLAS) as (keyof CamposJornada)[]) {
    const r = leerCampo(f[k], REGLAS[k])
    if ('error' in r) return r
    v[k] = r.valor
  }
  return {
    valores: {
      capacidadBultos: v.capacidadBultos ?? null,
      vueltasMax: v.vueltasMax!,
      extraMaxMin: v.extraMaxMin!,
      pagasMin: Math.round(v.pagasHoras! * 60),
      cargaMin: v.cargaMin!,
      costoServicio: v.costoServicio!,
      costoHoraExtra: v.costoHoraExtra!,
      costoRegresoOperario: v.costoRegresoOperario!,
    },
  }
}
