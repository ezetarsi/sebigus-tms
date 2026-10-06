/**
 * Visor de fotos a pantalla completa (los remitos firmados que manda el operario): zoom con la rueda, los botones o
 * doble clic (se acerca adonde está el mouse), arrastrar para recorrerla, flechas (y ← →) para pasar de una a otra,
 * la tira de miniaturas abajo y "Descargar". Esc cierra.
 *
 * También las miniaturas que lo abren (`Miniaturas`): unas pocas y "+N".
 */
import * as D from '@radix-ui/react-dialog'
import { ChevronLeft, ChevronRight, Download, Maximize2, Minus, Plus, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type PointerEvent as EventoPuntero, type WheelEvent } from 'react'
import { cn } from '@/lib/cn'

export type FotoVisor = {
  url: string
  /** La miniatura (si no hay, la foto entera achicada por el navegador). */
  mini?: string | null
  /** "Remito firmado", "Foto del lugar"… */
  titulo?: string
  /** "Juguetería A · 10:32" */
  detalle?: string
  /** Para bajarla (si no, la misma URL). */
  descargar?: string
}

const ZOOM_MIN = 1
const ZOOM_MAX = 6

type Vista = { z: number; x: number; y: number }
const AJUSTADA: Vista = { z: 1, x: 0, y: 0 }

export function VisorFotos({ fotos, indice, alCambiar }: { fotos: FotoVisor[]; indice: number | null; alCambiar: (i: number | null) => void }) {
  const abierto = indice != null && !!fotos[indice]
  const foto = abierto ? fotos[indice] : null
  const [v, setV] = useState<Vista>(AJUSTADA)
  const marco = useRef<HTMLDivElement>(null)
  const arrastre = useRef<{ x: number; y: number; vx: number; vy: number; id: number } | null>(null)
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    setV(AJUSTADA)
    setCargando(true)
  }, [indice])

  const ir = useCallback((d: number) => indice != null && alCambiar(Math.max(0, Math.min(fotos.length - 1, indice + d))), [indice, fotos.length, alCambiar])

  /** Acerca o aleja `factor` veces, dejando quieto el punto (cx, cy) de la pantalla (o el centro). */
  const zoom = useCallback((factor: number, cx?: number, cy?: number) => {
    setV((a) => {
      const z = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, a.z * factor))
      if (z === ZOOM_MIN) return AJUSTADA
      const r = marco.current?.getBoundingClientRect()
      const px = r && cx != null ? cx - (r.left + r.width / 2) : 0
      const py = r && cy != null ? cy - (r.top + r.height / 2) : 0
      return { z, x: px - ((px - a.x) * z) / a.z, y: py - ((py - a.y) * z) / a.z }
    })
  }, [])

  useEffect(() => {
    if (!abierto) return
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') ir(1)
      else if (e.key === 'ArrowLeft') ir(-1)
      else if (e.key === '+' || e.key === '=') zoom(1.4)
      else if (e.key === '-') zoom(1 / 1.4)
      else if (e.key === '0') setV(AJUSTADA)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', tecla)
    return () => window.removeEventListener('keydown', tecla)
  }, [abierto, ir, zoom])

  const rueda = (e: WheelEvent) => zoom(e.deltaY < 0 ? 1.18 : 1 / 1.18, e.clientX, e.clientY)
  const bajar = (e: EventoPuntero) => {
    if (v.z === 1 || e.button !== 0) return
    arrastre.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, id: e.pointerId }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const mover = (e: EventoPuntero) => {
    const a = arrastre.current
    if (!a || a.id !== e.pointerId) return
    setV((x) => ({ ...x, x: a.vx + e.clientX - a.x, y: a.vy + e.clientY - a.y }))
  }
  const soltar = () => void (arrastre.current = null)

  const boton = 'flex size-10 items-center justify-center rounded-xl text-white/85 transition hover:bg-white/10 hover:text-white disabled:opacity-30'
  return (
    <D.Root open={abierto} onOpenChange={(o) => !o && alCambiar(null)}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-[60] bg-black/90 backdrop-blur-sm" />
        <D.Content
          className="fixed inset-0 z-[60] flex flex-col text-white outline-none"
          onEscapeKeyDown={(e) => e.stopPropagation()}
          aria-describedby={undefined}
          data-visor-fotos
        >
          <div className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <D.Title className="truncate font-display text-base font-semibold">
                {foto?.titulo ?? 'Foto'} <span className="numeros font-normal text-white/60">· {indice != null ? indice + 1 : 0} de {fotos.length}</span>
              </D.Title>
              {foto?.detalle && <div className="truncate text-xs text-white/60">{foto.detalle}</div>}
            </div>
            <div className="flex items-center gap-1 rounded-xl bg-white/8 p-1">
              <button className={boton} onClick={() => zoom(1 / 1.4)} disabled={v.z <= ZOOM_MIN} aria-label="Alejar (−)" title="Alejar (−)">
                <Minus className="size-4" />
              </button>
              <span className="numeros w-12 text-center text-xs text-white/75">{Math.round(v.z * 100)} %</span>
              <button className={boton} onClick={() => zoom(1.4)} disabled={v.z >= ZOOM_MAX} aria-label="Acercar (+)" title="Acercar (+)">
                <Plus className="size-4" />
              </button>
              <button className={boton} onClick={() => setV(AJUSTADA)} disabled={v.z === 1} aria-label="Ver entera (0)" title="Ver entera (0)">
                <Maximize2 className="size-4" />
              </button>
            </div>
            {foto && (
              <a href={foto.descargar ?? foto.url} download className="flex h-10 items-center gap-2 rounded-xl bg-white/10 px-3 text-sm font-medium hover:bg-white/15" title="Descargar la foto">
                <Download className="size-4" /> Descargar
              </a>
            )}
            <D.Close className={cn(boton, 'bg-white/10')} aria-label="Cerrar (Esc)" title="Cerrar (Esc)">
              <X className="size-5" />
            </D.Close>
          </div>

          <div
            ref={marco}
            className={cn('relative flex min-h-0 flex-1 items-center justify-center overflow-hidden select-none', v.z > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in')}
            onWheel={rueda}
            onPointerDown={bajar}
            onPointerMove={mover}
            onPointerUp={soltar}
            onPointerCancel={soltar}
            onDoubleClick={(e) => (v.z > 1 ? setV(AJUSTADA) : zoom(2.5, e.clientX, e.clientY))}
          >
            {foto && (
              <img
                key={foto.url}
                src={foto.url}
                alt={foto.titulo ?? 'Foto'}
                draggable={false}
                onLoad={() => setCargando(false)}
                className={cn('max-h-full max-w-full object-contain shadow-2xl transition-opacity duration-200', cargando ? 'opacity-0' : 'opacity-100')}
                style={{ transform: `translate(${v.x}px, ${v.y}px) scale(${v.z})`, transition: arrastre.current ? 'none' : 'transform 120ms ease-out, opacity 200ms' }}
              />
            )}
            {cargando && <div className="absolute inset-0 m-auto size-10 animate-spin rounded-full border-2 border-white/20 border-t-white" />}
            {fotos.length > 1 && (
              <>
                <button
                  className="absolute top-1/2 left-4 flex size-12 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/15 transition hover:bg-black/75 disabled:opacity-0"
                  onClick={() => ir(-1)}
                  disabled={indice === 0}
                  aria-label="Foto anterior (←)"
                >
                  <ChevronLeft className="size-6" />
                </button>
                <button
                  className="absolute top-1/2 right-4 flex size-12 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/15 transition hover:bg-black/75 disabled:opacity-0"
                  onClick={() => ir(1)}
                  disabled={indice === fotos.length - 1}
                  aria-label="Foto siguiente (→)"
                >
                  <ChevronRight className="size-6" />
                </button>
              </>
            )}
          </div>

          <div className="flex items-center justify-center gap-2 overflow-x-auto px-4 py-3">
            {fotos.length > 1 &&
              fotos.map((f, i) => (
                <button
                  key={f.url}
                  onClick={() => alCambiar(i)}
                  className={cn('size-14 shrink-0 overflow-hidden rounded-lg ring-2 transition', i === indice ? 'ring-magenta' : 'opacity-60 ring-transparent hover:opacity-100')}
                  aria-label={`Ver la foto ${i + 1}`}
                >
                  <img src={f.mini ?? f.url} alt="" loading="lazy" className="size-full object-cover" />
                </button>
              ))}
            <span className="ml-3 hidden text-[11px] text-white/45 md:inline">Rueda o doble clic para acercar · arrastrá para moverla · ← → para pasar</span>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

/** Unas pocas miniaturas (y "+N"): tocar una abre el visor en esa foto. */
export function Miniaturas({ fotos, max = 3, tamano = 'size-7', alAbrir, className }: { fotos: FotoVisor[]; max?: number; tamano?: string; alAbrir: (i: number) => void; className?: string }) {
  const vistas = fotos.slice(0, fotos.length > max ? max - 1 : max)
  const resto = fotos.length - vistas.length
  return (
    <span className={cn('inline-flex items-center gap-1', className)}>
      {vistas.map((f, i) => (
        <button key={f.url} onClick={() => alAbrir(i)} className={cn('shrink-0 overflow-hidden rounded-md ring-1 ring-borde transition hover:ring-2 hover:ring-celeste', tamano)} title={f.titulo ?? 'Ver la foto'} aria-label={`Ver la foto ${i + 1}${f.titulo ? ` (${f.titulo})` : ''}`}>
          <img src={f.mini ?? f.url} alt="" loading="lazy" className="size-full object-cover" />
        </button>
      ))}
      {resto > 0 && (
        <button onClick={() => alAbrir(vistas.length)} className={cn('numeros flex shrink-0 items-center justify-center rounded-md bg-superficie-2 text-[10px] font-semibold text-suave ring-1 ring-borde hover:text-texto', tamano)} aria-label={`Ver ${resto} fotos más`}>
          +{resto}
        </button>
      )}
    </span>
  )
}
