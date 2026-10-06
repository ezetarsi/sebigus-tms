/**
 * La propuesta del sugerido, superpuesta: el mapa, la línea de tiempo y los números muestran cómo
 * quedaría; acá van el antes y el después con Aplicar / Descartar.
 */
import { motion } from 'motion/react'
import { Check, Sparkles, X } from 'lucide-react'
import type { CSSProperties } from 'react'
import type { Propuesta, ResumenPlan } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { duracion, entero, km, pesos } from '@/lib/formato'
import { Boton } from '@/ui/Boton'
import { Panel } from '@/ui/Panel'

/** Ancho del panel (el aviso de arriba le deja el lugar). */
export const ANCHO_PROPUESTA = 420

const TITULOS: Record<Propuesta['modo'], string> = {
  completar: 'Completar lo que falta',
  reoptimizar: 'Reoptimizar respetando lo fijado',
  menos: 'Usar menos camiones',
  orden: 'Mejor orden',
}

type Fila = { etiqueta: string; valor: (r: ResumenPlan) => number; formato: (n: number) => string; mejorSiBaja: boolean }

const FILAS: Fila[] = [
  { etiqueta: 'Camiones', valor: (r) => r.camiones, formato: entero, mejorSiBaja: true },
  { etiqueta: 'Paradas', valor: (r) => r.paradas, formato: entero, mejorSiBaja: false },
  { etiqueta: 'Sin asignar', valor: (r) => r.sinAsignar, formato: entero, mejorSiBaja: true },
  { etiqueta: 'Kilómetros', valor: (r) => r.metros, formato: km, mejorSiBaja: true },
  { etiqueta: 'Horas pagas', valor: (r) => r.pagoMin, formato: duracion, mejorSiBaja: true },
  { etiqueta: 'Extra', valor: (r) => r.extraMin, formato: (n) => (n > 0.5 ? duracion(n) : '0'), mejorSiBaja: true },
  { etiqueta: 'Costo', valor: (r) => r.costo, formato: pesos, mejorSiBaja: true },
  { etiqueta: 'Por bulto', valor: (r) => (r.bultos ? r.costo / r.bultos : 0), formato: pesos, mejorSiBaja: true },
]

export function PanelPropuesta({
  propuesta,
  alAplicar,
  alDescartar,
  className,
  style,
}: {
  propuesta: Propuesta
  alAplicar: () => void
  alDescartar: () => void
  className?: string
  style?: CSSProperties
}) {
  const { antes, despues } = propuesta
  return (
    <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className={className} style={style}>
      <Panel className="p-4" style={{ width: ANCHO_PROPUESTA }}>
        <div className="flex items-start gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-celeste/15 text-celeste">
            <Sparkles className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-display text-sm font-semibold">Propuesta: {TITULOS[propuesta.modo]}</div>
            <div className="text-[11px] text-tenue">
              Vista previa en el mapa y en la línea de tiempo · {(propuesta.ms / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} s
            </div>
          </div>
        </div>
        <table className="mt-3 w-full text-xs numeros">
          <thead>
            <tr className="text-[10px] tracking-wide text-tenue uppercase">
              <th className="pb-1 text-left font-medium" />
              <th className="pb-1 text-right font-medium">Antes</th>
              <th className="pb-1 text-right font-medium">Después</th>
              <th className="pb-1 text-right font-medium">Diferencia</th>
            </tr>
          </thead>
          <tbody>
            {FILAS.map((f) => {
              const a = f.valor(antes)
              const d = f.valor(despues)
              const dif = d - a
              const igual = Math.abs(dif) < (f.etiqueta === 'Kilómetros' ? 50 : f.etiqueta.includes('Costo') || f.etiqueta === 'Por bulto' ? 1 : 0.5)
              const mejor = f.mejorSiBaja ? dif < 0 : dif > 0
              return (
                <tr key={f.etiqueta} className="border-t border-borde/60">
                  <td className="py-1 text-suave">{f.etiqueta}</td>
                  <td className="py-1 text-right text-tenue">{f.formato(a)}</td>
                  <td className="py-1 text-right font-semibold">{f.formato(d)}</td>
                  <td className={cn('py-1 text-right font-medium', igual ? 'text-tenue' : mejor ? 'text-verde' : 'text-rojo')}>
                    {igual ? '=' : `${dif > 0 ? '+' : '−'}${f.formato(Math.abs(dif))}`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {propuesta.sinAsignar.length > 0 && (
          <div className="mt-2 text-[11px] text-tenue">
            {propuesta.sinAsignar.length} destino(s) no entran sin pasarse de horas, capacidad u horario: quedan pendientes.
          </div>
        )}
        <div className="mt-3 flex gap-2">
          <Boton variante="primario" className="flex-1 justify-center" icono={<Check className="size-4" />} onClick={alAplicar}>
            Aplicar
          </Boton>
          <Boton variante="secundario" icono={<X className="size-4" />} onClick={alDescartar}>
            Descartar
          </Boton>
        </div>
      </Panel>
    </motion.div>
  )
}
