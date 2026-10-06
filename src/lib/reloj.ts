/**
 * La hora de la pantalla. Normalmente, la de verdad. Con el modo demo prendido, la del reloj de la demo, que puede ir
 * acelerado (x5, x20) o estar en pausa: así las cuentas regresivas de En vivo, la línea de "ahora" de la línea de
 * tiempo y el "hoy" de cada pantalla van con los camiones de la demo. La fija ProveedorDemo (src/demo) con lo que dice
 * el servidor cada pocos segundos.
 *
 * Se ancla a la hora de este navegador al recibir la respuesta (no a la del servidor): si el reloj de la PC está
 * corrido, la demo igual se ve bien.
 */
import { fechaBA, minutoBA } from '@shared/tiempo'

type Ancla = { demo: number; local: number; velocidad: number; pausado: boolean }

let ancla: Ancla | null = null

/** La hora de la demo (o null para volver a la de verdad). */
export function fijarRelojDemo(r: { ahora: number; velocidad: number; pausado: boolean } | null, local = Date.now()): void {
  ancla = r ? { demo: r.ahora, local, velocidad: r.velocidad, pausado: r.pausado } : null
}

/** ¿La pantalla anda con el reloj de la demo? */
export const conRelojDemo = (): boolean => ancla != null

/** Ahora (ms): el de la demo si está prendida, si no el de verdad. */
export function ahoraMs(local = Date.now()): number {
  if (!ancla) return local
  if (ancla.pausado) return ancla.demo
  return ancla.demo + (local - ancla.local) * ancla.velocidad
}

export const ahora = (): Date => new Date(ahoraMs())

/** Hoy (aaaa-mm-dd, Buenos Aires) con la hora de la pantalla. */
export const hoyBA = (): string => fechaBA(ahora())

/** El minuto del día (Buenos Aires) con la hora de la pantalla. */
export const minutoAhora = (): number => minutoBA(ahora())
