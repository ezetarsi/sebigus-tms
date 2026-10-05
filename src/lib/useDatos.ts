/**
 * Datos de la API con estado de carga/error y recarga. Simple a propósito (sin caché global).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { get } from './api'

export function useDatos<T>(ruta: string | null) {
  const [datos, setDatos] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cargando, setCargando] = useState(!!ruta)
  const vigente = useRef(0)

  const recargar = useCallback(async () => {
    if (!ruta) return
    const yo = ++vigente.current
    setCargando(true)
    try {
      const d = await get<T>(ruta)
      if (yo === vigente.current) {
        setDatos(d)
        setError(null)
      }
    } catch (e) {
      if (yo === vigente.current) setError((e as Error).message)
    } finally {
      if (yo === vigente.current) setCargando(false)
    }
  }, [ruta])

  useEffect(() => {
    void recargar()
  }, [recargar])

  return { datos, setDatos, error, cargando, recargar }
}
