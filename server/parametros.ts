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

export async function leerParametros(db: Executor): Promise<Parametros> {
  const [fila] = await db.select().from(config).where(eq(config.clave, 'parametros'))
  const guardado = (fila?.valor ?? {}) as Partial<Parametros>
  return { ...PARAMETROS_POR_DEFECTO, ...guardado }
}

export async function guardarParametros(db: Executor, cambios: Partial<Parametros>, usuarioId: number | null): Promise<Parametros> {
  const actual = await leerParametros(db)
  const nuevo = { ...actual, ...cambios }
  await db
    .insert(config)
    .values({ clave: 'parametros', valor: nuevo, por: usuarioId })
    .onConflictDoUpdate({ target: config.clave, set: { valor: nuevo, actualizado: new Date(), por: usuarioId } })
  return nuevo
}

/** Minutos de atención de una parada según los parámetros (si el destino no tiene los suyos). */
export function atencionEstimada(p: Parametros, bultos: number, esExpreso: boolean): number {
  const base = esExpreso ? p.atencionExpresoMin : p.atencionBaseMin
  return Math.round((base + p.atencionPorBultoMin * bultos) * 10) / 10
}
