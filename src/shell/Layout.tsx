/**
 * La cáscara: un riel de íconos a la izquierda y la pantalla a pantalla completa (el mapa manda).
 */
import * as Menu from '@radix-ui/react-dropdown-menu'
import { BadgeDollarSign, LogOut, MapPin, Moon, Radio, Route, Settings, Sun, Truck } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useLocation } from 'wouter'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { aplicarTema, useTema } from '@/lib/tema'
import { api } from '@/lib/api'
import { Pista } from '@/ui/Pista'

export const SECCIONES = [
  { ruta: '/planificar', nombre: 'Planificar', icono: Route },
  { ruta: '/vivo', nombre: 'En vivo', icono: Radio },
  { ruta: '/costos', nombre: 'Costos', icono: BadgeDollarSign },
  { ruta: '/destinos', nombre: 'Destinos', icono: MapPin },
  { ruta: '/flota', nombre: 'Flota', icono: Truck },
  { ruta: '/configuracion', nombre: 'Configuración', icono: Settings },
] as const

export function Layout({ children }: { children: ReactNode }) {
  const [ruta] = useLocation()
  const { usuario, salir } = useSesion()
  // Estado de React (no una lectura de localStorage al dibujar): el ícono y la pista cambian con cada clic.
  const oscuro = useTema() === 'dark'

  const cambiarTema = () => {
    const nuevo = oscuro ? 'light' : 'dark'
    aplicarTema(nuevo)
    void api('/api/auth/tema', { method: 'PUT', body: { tema: nuevo } }).catch(() => {})
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-fondo">
      <nav className="z-30 flex w-16 shrink-0 flex-col items-center gap-1 border-r border-borde bg-superficie py-3">
        <Link href="/planificar" className="mb-3 flex flex-col items-center gap-1" aria-label="Inicio">
          <img src="/icono.svg" alt="" className="size-9 rounded-xl" />
          <span className="confeti h-0.5 w-7 rounded-full" />
        </Link>
        {SECCIONES.map(({ ruta: r, nombre, icono: Icono }) => {
          const activa = ruta === r || ruta.startsWith(r + '/')
          return (
            <Pista key={r} texto={nombre} lado="right">
              <Link
                href={r}
                aria-label={nombre}
                className={cn(
                  'relative flex size-11 items-center justify-center rounded-xl text-tenue transition hover:bg-superficie-2 hover:text-texto',
                  activa && 'bg-magenta/12 text-magenta hover:bg-magenta/15 hover:text-magenta',
                )}
              >
                {activa && <span className="absolute top-2 bottom-2 -left-3 w-1 rounded-r-full bg-magenta" />}
                <Icono className="size-5" strokeWidth={activa ? 2.2 : 1.8} />
              </Link>
            </Pista>
          )
        })}
        <div className="flex-1" />
        <Pista texto={oscuro ? 'Tema claro' : 'Tema oscuro'} lado="right">
          <button onClick={cambiarTema} className="flex size-11 items-center justify-center rounded-xl text-tenue hover:bg-superficie-2 hover:text-texto" aria-label="Cambiar tema">
            {oscuro ? <Sun className="size-5" /> : <Moon className="size-5" />}
          </button>
        </Pista>
        <Menu.Root>
          <Menu.Trigger asChild>
            <button className="mt-1 flex size-10 items-center justify-center rounded-full bg-gradient-to-br from-magenta to-naranja font-display text-sm font-semibold text-white" aria-label="Mi cuenta">
              {usuario?.nombre.slice(0, 1).toUpperCase()}
            </button>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content side="right" align="end" sideOffset={10} className="z-50 min-w-52 rounded-xl border border-borde bg-superficie p-1.5 shadow-flota">
              <div className="px-2.5 py-2">
                <div className="text-sm font-semibold">{usuario?.nombre}</div>
                <div className="text-xs text-tenue">
                  {usuario?.usuario} · {usuario?.rol}
                </div>
              </div>
              <Menu.Separator className="my-1 h-px bg-borde" />
              <Menu.Item onSelect={() => void salir()} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-suave outline-none hover:bg-superficie-2 hover:text-texto">
                <LogOut className="size-4" /> Salir
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </nav>
      <main className="relative min-w-0 flex-1 overflow-hidden">{children}</main>
    </div>
  )
}
