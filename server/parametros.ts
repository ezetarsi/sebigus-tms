/**
 * Parámetros de negocio editables desde Configuración (tabla `config`). Cada uno tiene su valor por
 * defecto acá: si nadie lo tocó, vale el de este archivo.
 */
import { eq } from 'drizzle-orm'
import type { FranjaTrafico, RedondeoExtra } from '../shared/optimizador/tipos'
import type { Executor } from './db/client'
import { config } from './db/schema'

export type Parametros = {
  /** Hora de citación por defecto (minutos: 420 = 7:00). */
  inicioMin: number
  /** Horas pagas por jornada, en minutos. */
  pagasMin: number
  /** Extra máxima que el sugerido puede usar (0 = todo dentro de las 8 h). */
  extraMaxMin: number
  /** Costo del servicio por día cuando el vehículo no tiene el suyo. */
  costoServicio: number
  /** % del servicio que vale cada hora extra. */
  pctHoraExtra: number
  redondeoExtra: RedondeoExtra
  /** Minutos de carga en el depósito antes de cada vuelta. */
  cargaMin: number
  cargaMinPorBulto: number
  vueltasMax: number
  /** Atención en el cliente: base + por bulto. */
  atencionBaseMin: number
  atencionPorBultoMin: number
  /** Atención en un expreso (suelen tener fila). */
  atencionExpresoMin: number
  /** Capacidad por vuelta cuando el vehículo no tiene la suya. */
  capacidadBultos: number
  /** Costo estimado del Uber/remis del operario cuando se libera en la última entrega. */
  costoRegresoOperario: number
  costoKm: number
  trafico: FranjaTrafico[]
  /** Tiempo del optimizador. */
  optimizarMs: number
}

export const PARAMETROS_POR_DEFECTO: Parametros = {
  inicioMin: 7 * 60,
  pagasMin: 8 * 60,
  extraMaxMin: 0,
  costoServicio: 676_141,
  pctHoraExtra: 10,
  redondeoExtra: { tipo: 'hora_cercana', toleranciaMin: 10 },
  cargaMin: 45,
  // Calibrado con las horas reales de 22 camiones-día (docs/benchmark.md): la carga crece con los bultos.
  cargaMinPorBulto: 0.32,
  vueltasMax: 2,
  atencionBaseMin: 10,
  atencionPorBultoMin: 0.25,
  atencionExpresoMin: 25,
  // La vuelta más cargada que se vio en Odoo fueron 190 bultos (no hay capacidades cargadas: confirmar por vehículo en Flota).
  capacidadBultos: 200,
  costoRegresoOperario: 15_000,
  costoKm: 0,
  trafico: [
    { desde: 0, hasta: 7 * 60, factor: 1.1 },
    { desde: 7 * 60, hasta: 10 * 60, factor: 1.45 },
    { desde: 10 * 60, hasta: 16 * 60, factor: 1.3 },
    { desde: 16 * 60, hasta: 19 * 60 + 30, factor: 1.5 },
    { desde: 19 * 60 + 30, hasta: 24 * 60, factor: 1.15 },
  ],
  optimizarMs: 3000,
}

/**
 * En la base se guarda SÓLO lo que el analista cambió (`{ formato: 2, valores: {...} }`): lo demás
 * sigue al valor de este archivo, así un valor recalibrado en un deploy llega a todas las
 * instalaciones. Las versiones anteriores guardaban el objeto entero (lo cambiado más todos los
 * valores por defecto de ese momento) y con eso congelaban todo.
 */
type Guardado = { formato: 2; valores: Partial<Parametros> }

/** Valores por defecto de versiones anteriores (docs/benchmark.md los recalibró). */
const POR_DEFECTO_ANTES: Partial<Record<keyof Parametros, unknown[]>> = {
  cargaMinPorBulto: [0],
  capacidadBultos: [400],
}

const igual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Sin las claves que valen lo mismo que el valor por defecto (ésas no son del analista). */
function sinLosDeFabrica(valores: Partial<Parametros>, tambienLosDeAntes = false): Partial<Parametros> {
  const propios: Record<string, unknown> = {}
  for (const [clave, v] of Object.entries(valores)) {
    if (v === undefined || !(clave in PARAMETROS_POR_DEFECTO)) continue
    const k = clave as keyof Parametros
    if (igual(v, PARAMETROS_POR_DEFECTO[k])) continue
    if (tambienLosDeAntes && POR_DEFECTO_ANTES[k]?.some((x) => igual(x, v))) continue
    propios[clave] = v
  }
  return propios as Partial<Parametros>
}

/** Lo que cambió el analista, a partir de lo guardado (de este formato o del anterior). */
function propiosDe(valor: unknown): Partial<Parametros> {
  if (!valor || typeof valor !== 'object') return {}
  const v = valor as Partial<Guardado>
  if (v.formato === 2 && v.valores && typeof v.valores === 'object') return v.valores
  // Formato anterior: el objeto entero. Lo que coincide con un valor de fábrica (de ahora o de antes)
  // lo había guardado el sistema, no el analista.
  return sinLosDeFabrica(valor as Partial<Parametros>, true)
}

export async function leerParametros(db: Executor): Promise<Parametros> {
  const [fila] = await db.select().from(config).where(eq(config.clave, 'parametros'))
  return { ...PARAMETROS_POR_DEFECTO, ...propiosDe(fila?.valor) }
}

/**
 * Suma los cambios a lo que ya había cambiado el analista. En una transacción con la fila
 * bloqueada: si dos analistas guardan a la vez, no se pisan (cada uno suma lo suyo).
 */
export async function guardarParametros(db: Executor, cambios: Partial<Parametros>, usuarioId: number | null): Promise<Parametros> {
  return db.transaction(async (tx) => {
    await tx.insert(config).values({ clave: 'parametros', valor: { formato: 2, valores: {} } satisfies Guardado, por: usuarioId }).onConflictDoNothing()
    const [fila] = await tx.select().from(config).where(eq(config.clave, 'parametros')).for('update')
    const valores = sinLosDeFabrica({ ...propiosDe(fila?.valor), ...cambios })
    await tx
      .update(config)
      .set({ valor: { formato: 2, valores } satisfies Guardado, actualizado: new Date(), por: usuarioId })
      .where(eq(config.clave, 'parametros'))
    return { ...PARAMETROS_POR_DEFECTO, ...valores }
  })
}

/** Minutos de atención de una parada según los parámetros (si el destino no tiene los suyos). */
export function atencionEstimada(p: Parametros, bultos: number, esExpreso: boolean): number {
  const base = esExpreso ? p.atencionExpresoMin : p.atencionBaseMin
  return Math.round((base + p.atencionPorBultoMin * bultos) * 10) / 10
}
