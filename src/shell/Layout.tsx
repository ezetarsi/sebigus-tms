/**
 * La cáscara: un riel de íconos a la izquierda y la pantalla a pantalla completa (el mapa manda).
 */
import * as Menu from '@radix-ui/react-dropdown-menu'
import { BadgeDollarSign, Check, LogOut, Map as IconoMapa, MapPin, Moon, Radio, Route, Settings, Sun, Truck } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useLocation } from 'wouter'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { aplicarTema, aplicarTemaMapa, useTema, useTemaMapa, useTemaMapaElegido, type TemaMapa } from '@/lib/tema'
import { api } from '@/lib/api'
import { Pista } from '@/ui/Pista'
import { BotonDemo, CortinaDemo, FranjaDemo, PanelDemo } from '@/demo/PanelDemo'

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
        {/* El modo demo (admin y analista): datos de mentira para mostrar el TMS, sólo para quien lo prende. */}
        <BotonDemo />
        {/* Dos interruptores: el tema de toda la interfaz y, aparte, el del mapa. */}
        <Pista texto={oscuro ? 'Interfaz clara' : 'Interfaz oscura'} lado="right">
          <button onClick={cambiarTema} className="flex size-11 items-center justify-center rounded-xl text-tenue hover:bg-superficie-2 hover:text-texto" aria-label="Cambiar el tema de la interfaz">
            {oscuro ? <Sun className="size-5" /> : <Moon className="size-5" />}
          </button>
        </Pista>
        <InterruptorMapa />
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
      {/* Con la demo prendida, arriba la franja que lo dice (y el panel flotante de la demo). */}
      <div className="flex min-w-0 flex-1 flex-col">
        <FranjaDemo />
        <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden">{children}</main>
      </div>
      <PanelDemo />
      <CortinaDemo />
    </div>
  )
}

const OPCIONES_MAPA: { valor: TemaMapa; nombre: string; detalle: string }[] = [
  { valor: 'igual', nombre: 'Igual que la interfaz', detalle: 'Cambia junto con el tema de arriba' },
  { valor: 'dark', nombre: 'Mapa oscuro', detalle: 'Siempre oscuro' },
  { valor: 'light', nombre: 'Mapa claro', detalle: 'Siempre claro' },
]

/** El tema del mapa, aparte del de la interfaz (se guarda en este navegador). */
function InterruptorMapa() {
  const elegido = useTemaMapaElegido()
  const efectivo = useTemaMapa()
  const texto = elegido === 'igual' ? `Mapa ${efectivo === 'dark' ? 'oscuro' : 'claro'} (igual que la interfaz)` : `Mapa ${efectivo === 'dark' ? 'oscuro' : 'claro'}`
  return (
    <Menu.Root>
      <Pista texto={texto} lado="right">
        <Menu.Trigger asChild>
          <button className="relative flex size-11 items-center justify-center rounded-xl text-tenue outline-none hover:bg-superficie-2 hover:text-texto data-[state=open]:bg-superficie-2 data-[state=open]:text-texto" aria-label="Tema del mapa">
            <IconoMapa className="size-5" />
            <span
              className={cn(
                'absolute right-1.5 bottom-1.5 flex size-4 items-center justify-center rounded-full border border-borde',
                efectivo === 'dark' ? 'bg-[#1b1d26] text-[#e8e8ef]' : 'bg-[#f6f2ec] text-[#2a2230]',
              )}
            >
              {efectivo === 'dark' ? <Moon className="size-2.5" /> : <Sun className="size-2.5" />}
            </span>
            {elegido !== 'igual' && <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-celeste" />}
          </button>
        </Menu.Trigger>
      </Pista>
      <Menu.Portal>
        <Menu.Content side="right" align="end" sideOffset={10} className="z-50 min-w-60 rounded-xl border border-borde bg-superficie p-1.5 shadow-flota">
          <div className="px-2.5 pt-1.5 pb-2 text-[11px] font-medium tracking-wide text-tenue uppercase">Tema del mapa</div>
          {OPCIONES_MAPA.map((o) => (
            <Menu.Item
              key={o.valor}
              onSelect={() => aplicarTemaMapa(o.valor)}
              className="flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-sm outline-none hover:bg-superficie-2 data-[highlighted]:bg-superficie-2"
            >
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-magenta">{elegido === o.valor && <Check className="size-4" />}</span>
              <span>
                <span className="block font-medium text-texto">{o.nombre}</span>
                <span className="block text-xs text-tenue">{o.detalle}</span>
              </span>
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
