/**
 * Qué es cada cosa en el mapa del planificador: los pines de lo pendiente (cliente o expreso, con sus avisos), las
 * paradas que ya están en un camión y qué número es cada uno. Se puede achicar (queda recordado en este navegador).
 */
import { Info, X } from 'lucide-react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { COLOR_REINTENTO, COLOR_REVISAR, urlPin } from '@/mapa/pines'

const CLAVE = 'tms:plan:leyenda'
const PIN_CLIENTE = urlPin('cliente')
const PIN_EXPRESO = urlPin('expreso')

function leer(): boolean {
  try {
    return localStorage.getItem(CLAVE) !== 'cerrada'
  } catch {
    return true
  }
}

export function Leyenda({ className, style }: { className?: string; style?: CSSProperties }) {
  const [abierta, setAbierta] = useState(leer)
  const cambiar = (v: boolean) => {
    setAbierta(v)
    try {
      localStorage.setItem(CLAVE, v ? 'abierta' : 'cerrada')
    } catch {
      /* sin almacenamiento: vale hasta recargar */
    }
  }
  if (!abierta)
    return (
      <button
        type="button"
        onClick={() => cambiar(true)}
        className={`vidrio flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] text-suave shadow-flota hover:text-texto ${className ?? ''}`}
        style={style}
      >
        <Info className="size-3.5" /> Qué es cada punto
      </button>
    )
  return (
    <div className={`vidrio flex max-w-[calc(100%-24px)] flex-wrap items-center gap-x-3.5 gap-y-1 rounded-2xl py-1.5 pr-1.5 pl-3 text-[11px] text-suave shadow-flota ${className ?? ''}`} style={style}>
      <Item icono={<img src={PIN_CLIENTE} alt="" className="h-[18px] w-auto" />}>Cliente (reparto propio)</Item>
      <Item icono={<img src={PIN_EXPRESO} alt="" className="h-[18px] w-auto" />}>Expreso</Item>
      <Item icono={<Insignia color={COLOR_REVISAR} />}>Revisar la ubicación</Item>
      <Item icono={<Insignia color={COLOR_REINTENTO} />}>No se entregó</Item>
      <Item icono={<span className="grid size-[18px] place-items-center rounded-full bg-magenta text-[9px] font-bold text-white ring-2 ring-white">3</span>}>
        En un camión (n.º de parada)
      </Item>
      <span className="text-tenue">
        <b className="font-semibold text-suave">298</b> al lado del pin = bultos · tamaño = bultos
      </span>
      <button type="button" aria-label="Achicar la leyenda" onClick={() => cambiar(false)} className="grid size-6 place-items-center rounded-full text-tenue hover:bg-superficie-2 hover:text-texto">
        <X className="size-3.5" />
      </button>
    </div>
  )
}

function Item({ icono, children }: { icono: ReactNode; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      {icono}
      {children}
    </span>
  )
}

function Insignia({ color }: { color: string }) {
  return <span className="size-3 rounded-full ring-2 ring-white" style={{ background: color }} />
}
