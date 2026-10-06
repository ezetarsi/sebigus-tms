/**
 * Configuración: los parámetros del negocio, las franjas de tráfico, el depósito, la zona de reparto, los usuarios y el
 * estado del sistema (Odoo, mapa vial, la historia importada).
 */
import { Building, Gauge, Map as IconoMapa, Server, SlidersHorizontal, Users } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { FondoMarca } from '../costos/comun'
import { Deposito } from './Deposito'
import { Parametros } from './Parametros'
import { Sistema } from './Sistema'
import { Trafico } from './Trafico'
import { Usuarios } from './Usuarios'
import { Zona } from './Zona'

type Seccion = 'parametros' | 'trafico' | 'deposito' | 'zona' | 'usuarios' | 'sistema'

const SECCIONES: { id: Seccion; nombre: string; detalle: string; icono: ReactNode; soloAdmin?: boolean }[] = [
  { id: 'parametros', nombre: 'Parámetros', detalle: 'Horas, extra, carga, atención y costos', icono: <SlidersHorizontal className="size-4" /> },
  { id: 'trafico', nombre: 'Tráfico', detalle: 'Cuánto más se tarda según la hora', icono: <Gauge className="size-4" /> },
  { id: 'deposito', nombre: 'Depósito', detalle: 'De dónde salen y adónde vuelven', icono: <Building className="size-4" /> },
  { id: 'zona', nombre: 'Zona de reparto', detalle: 'Hasta dónde llegan los camiones', icono: <IconoMapa className="size-4" /> },
  { id: 'usuarios', nombre: 'Usuarios', detalle: 'Quién entra y qué puede hacer', icono: <Users className="size-4" />, soloAdmin: true },
  { id: 'sistema', nombre: 'Sistema', detalle: 'Odoo, mapa vial e historia', icono: <Server className="size-4" /> },
]

const CLAVE = 'tms:configuracion:seccion'

export function Configuracion() {
  const { usuario } = useSesion()
  const esAdmin = usuario?.rol === 'admin'
  const [seccion, setSeccionEstado] = useState<Seccion>(() => {
    try {
      return (localStorage.getItem(CLAVE) as Seccion) || 'parametros'
    } catch {
      return 'parametros'
    }
  })
  const setSeccion = (s: Seccion) => {
    setSeccionEstado(s)
    try {
      localStorage.setItem(CLAVE, s)
    } catch {
      /* modo privado */
    }
  }
  const visibles = SECCIONES.filter((s) => !s.soloAdmin || esAdmin)
  const actual = visibles.some((s) => s.id === seccion) ? seccion : 'parametros'

  return (
    <div className="relative h-full overflow-auto">
      <FondoMarca />
      <div className="relative mx-auto grid max-w-[1320px] gap-6 p-5 lg:grid-cols-[240px_minmax(0,1fr)] lg:p-7">
        <aside className="lg:sticky lg:top-7 lg:self-start">
          <h1 className="mb-4 font-display text-2xl font-semibold tracking-tight">Configuración</h1>
          <nav className="flex gap-1 overflow-x-auto lg:flex-col">
            {visibles.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSeccion(s.id)}
                aria-current={actual === s.id ? 'page' : undefined}
                className={cn(
                  'flex shrink-0 items-start gap-3 rounded-xl px-3 py-2.5 text-left transition',
                  actual === s.id ? 'vidrio text-texto shadow-flota' : 'text-suave hover:bg-superficie-2/60 hover:text-texto',
                )}
              >
                <span className={cn('mt-0.5', actual === s.id ? 'text-magenta' : 'text-tenue')}>{s.icono}</span>
                <span>
                  <span className="block text-sm font-medium">{s.nombre}</span>
                  <span className="hidden text-[11px] text-tenue lg:block">{s.detalle}</span>
                </span>
              </button>
            ))}
          </nav>
        </aside>
        <main className="min-w-0">
          {actual === 'parametros' && <Parametros />}
          {actual === 'trafico' && <Trafico />}
          {actual === 'deposito' && <Deposito />}
          {actual === 'zona' && <Zona />}
          {actual === 'usuarios' && esAdmin && <Usuarios />}
          {actual === 'sistema' && <Sistema />}
        </main>
      </div>
    </div>
  )
}

/** Una tarjeta de vidrio con título y bajada (las secciones de Configuración). */
export function Bloque({ titulo, bajada, children, derecha, className }: { titulo: string; bajada?: ReactNode; children: ReactNode; derecha?: ReactNode; className?: string }) {
  return (
    <section className={cn('vidrio rounded-xl2 p-5', className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold">{titulo}</h2>
          {bajada && <p className="mt-0.5 max-w-2xl text-sm text-suave">{bajada}</p>}
        </div>
        {derecha}
      </div>
      {children}
    </section>
  )
}
