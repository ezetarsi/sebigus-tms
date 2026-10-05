/**
 * Sesión del usuario (admin/analista/monitor). El chofer usa otra cosa: lib/chofer.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api, ErrorApi } from './api'
import { aplicarTema, type Tema } from './tema'

export type Rol = 'admin' | 'analista' | 'monitor'
export type Usuario = { id: number; usuario: string; nombre: string; rol: Rol; tema: Tema }

type Estado = {
  usuario: Usuario | null
  cargando: boolean
  ingresar: (usuario: string, contrasena: string) => Promise<void>
  salir: () => Promise<void>
  /** Puede editar (admin o analista). */
  puedeEditar: boolean
}

const Ctx = createContext<Estado | null>(null)

export function ProveedorSesion({ children }: { children: ReactNode }) {
  const [usuario, setUsuario] = useState<Usuario | null>(null)
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    api<{ usuario: Usuario }>('/api/auth/yo')
      .then((r) => {
        setUsuario(r.usuario)
        aplicarTema(r.usuario.tema)
      })
      .catch((e) => {
        if (!(e instanceof ErrorApi) || e.status !== 401) console.error(e)
      })
      .finally(() => setCargando(false))
  }, [])

  const ingresar = useCallback(async (u: string, c: string) => {
    const r = await api<{ usuario: Usuario }>('/api/auth/ingresar', { method: 'POST', body: { usuario: u, contrasena: c } })
    setUsuario(r.usuario)
    aplicarTema(r.usuario.tema)
  }, [])

  const salir = useCallback(async () => {
    await api('/api/auth/salir', { method: 'POST', body: {} }).catch(() => {})
    setUsuario(null)
  }, [])

  return (
    <Ctx.Provider value={{ usuario, cargando, ingresar, salir, puedeEditar: usuario?.rol === 'admin' || usuario?.rol === 'analista' }}>
      {children}
    </Ctx.Provider>
  )
}

export function useSesion(): Estado {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSesion fuera de ProveedorSesion')
  return v
}
