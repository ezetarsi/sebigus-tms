/**
 * La app del chofer con una jornada del modo demo (su token empieza con "demo~": server/auth.ts, PREFIJO_TOKEN_DEMO):
 * la hora es la del reloj de la demo, que puede ir acelerado o en pausa. Las marcas, el GPS y lo que se muestra van con
 * esa hora (lib/reloj): lo que marca el teléfono cae en el día de la demo y no en el de verdad. Con una jornada real no
 * hace nada.
 */
import { useEffect } from 'react'
import { fijarRelojDemo } from '@/lib/reloj'
import { pedir } from './conexion'

export const esTokenDemo = (token: string | null | undefined): boolean => !!token?.startsWith('demo~')

/** `alCambiar`: cada vez que se sabe la hora de la demo (para redibujar lo que depende de "ahora"). */
export function useRelojDemoChofer(token: string, alCambiar?: () => void): void {
  useEffect(() => {
    if (!esTokenDemo(token)) return
    let vigente = true
    const leer = async () => {
      try {
        const r = await pedir<{ ahora: number; velocidad: number; pausado: boolean }>('/api/chofer/reloj', { token, ms: 8_000 })
        if (!vigente) return
        fijarRelojDemo(r)
        alCambiar?.()
      } catch {
        /* sin señal: sigue con la última hora que supo */
      }
    }
    void leer()
    const t = setInterval(() => void leer(), 15_000)
    return () => {
      vigente = false
      clearInterval(t)
      fijarRelojDemo(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])
}
