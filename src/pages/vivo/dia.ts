/**
 * Qué día muestra En vivo. Si nadie eligió otra fecha, sigue al día real: al pasar la medianoche
 * avanza solo (el monitor de la pared queda prendido de un día para el otro). La pantalla de control
 * muestra siempre hoy.
 */
import { useEffect, useState } from 'react'
import { hoyBA } from '@/lib/reloj'

/** La fecha en pantalla: la elegida a mano o, si no, hoy. En la pantalla de control, siempre hoy. */
export function fechaVisible(elegida: string | null, hoy: string, control: boolean): string {
  return control || !elegida ? hoy : elegida
}

/** Lo que queda elegido al tocar el calendario: elegir hoy es volver a seguir el día (null). */
export function eleccionFecha(valor: string, hoy: string): string | null {
  return !valor || valor === hoy ? null : valor
}

/** Hoy en Buenos Aires, que cambia solo a la medianoche (con el modo demo, el hoy de la demo). */
export function useHoy(cadaMs = 30_000): string {
  const [hoy, setHoy] = useState(() => hoyBA())
  useEffect(() => {
    const t = setInterval(() => setHoy(hoyBA()), cadaMs)
    const alVolver = () => document.visibilityState === 'visible' && setHoy(hoyBA())
    document.addEventListener('visibilitychange', alVolver)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', alVolver)
    }
  }, [cadaMs])
  return hoy
}
