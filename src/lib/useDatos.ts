/**
 * Datos de la API con estado de carga/error y recarga. Simple a propósito (sin caché global).
 *
 * Mientras se pide otra ruta (otro período, otro vehículo) se siguen mostrando los datos que había,
 * pero si esa consulta FALLA se descartan: si no, el encabezado diría el período nuevo y los números
 * serían del anterior. Las pantallas muestran el error (con reintentar) cuando no hay datos.
 */
import { useCallback, useEffect, useReducer, useRef, type SetStateAction } from 'react'
import { get } from './api'

export type EstadoDatos<T> = {
  datos: T | null
  /** De qué ruta son los datos que hay. */
  de: string | null
  error: string | null
  cargando: boolean
}

export type AccionDatos<T> =
  | { tipo: 'inicio' }
  | { tipo: 'ok'; ruta: string; datos: T }
  | { tipo: 'error'; ruta: string; error: string }
  | { tipo: 'poner'; valor: SetStateAction<T | null> }

export function reducirDatos<T>(e: EstadoDatos<T>, a: AccionDatos<T>): EstadoDatos<T> {
  switch (a.tipo) {
    case 'inicio':
      return { ...e, cargando: true }
    case 'ok':
      return { datos: a.datos, de: a.ruta, error: null, cargando: false }
    case 'error':
      // Lo que había es de otra consulta: no se muestra como si fuera de ésta.
      return e.de === a.ruta ? { ...e, error: a.error, cargando: false } : { datos: null, de: null, error: a.error, cargando: false }
    case 'poner':
      return { ...e, datos: typeof a.valor === 'function' ? (a.valor as (d: T | null) => T | null)(e.datos) : a.valor }
  }
}

export function useDatos<T>(ruta: string | null) {
  const [estado, despachar] = useReducer(reducirDatos<T>, { datos: null, de: null, error: null, cargando: !!ruta })
  const vigente = useRef(0)

  const recargar = useCallback(async () => {
    if (!ruta) return
    const yo = ++vigente.current
    despachar({ tipo: 'inicio' })
    try {
      const d = await get<T>(ruta)
      if (yo === vigente.current) despachar({ tipo: 'ok', ruta, datos: d })
    } catch (e) {
      if (yo === vigente.current) despachar({ tipo: 'error', ruta, error: (e as Error).message })
    }
  }, [ruta])

  useEffect(() => {
    void recargar()
  }, [recargar])

  const setDatos = useCallback((valor: SetStateAction<T | null>) => despachar({ tipo: 'poner', valor }), [])

  return { datos: estado.datos, setDatos, error: estado.error, cargando: estado.cargando, recargar }
}
