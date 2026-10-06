/**
 * La propuesta del sugerido, superpuesta: el mapa, la línea de tiempo y los números muestran cómo
 * quedaría; acá van el antes y el después, lo que queda afuera con su motivo y Aplicar / Descartar.
 * Si no cambia nada, lo dice y sólo ofrece cerrarla.
 */
import { motion } from 'motion/react'
import { Check, CircleCheck, Sparkles, X } from 'lucide-react'
import type { CSSProperties } from 'react'
import type { DestinoPlan, Propuesta } from '@shared/planes/tipos'
import { cn } from '@/lib/cn'
import { duracion, entero, km, numero, pesos } from '@/lib/formato'
import { Boton } from '@/ui/Boton'
import { Panel } from '@/ui/Panel'
import { agruparSinAsignar, compararResumen, POR_BULTOS, type ClaveComparada } from './modelo'

/** Ancho del panel (el aviso de arriba le deja el lugar). */
export const ANCHO_PROPUESTA = 420

const TITULOS: Record<Propuesta['modo'], string> = {
  completar: 'Completar lo que falta',
  reoptimizar: 'Reoptimizar respetando lo fijado',
  menos: 'Usar menos camiones',
  orden: 'Mejor orden',
}

/** El título de la propuesta: el modo, o "Completar sólo <camión>" si se pidió para el elegido. */
export function tituloPropuesta(modo: Propuesta['modo'], soloCamion: string | null): string {
  return soloCamion && modo === 'completar' ? `Completar sólo ${soloCamion}` : TITULOS[modo]
}

const FILAS: Record<ClaveComparada, { etiqueta: string; formato: (n: number) => string }> = {
  camiones: { etiqueta: 'Camiones', formato: entero },
  paradas: { etiqueta: 'Paradas', formato: entero },
  sinAsignar: { etiqueta: 'Sin asignar', formato: entero },
  metros: { etiqueta: 'Kilómetros', formato: km },
  pagoMin: { etiqueta: 'Horas pagas', formato: duracion },
  extraMin: { etiqueta: 'Extra', formato: (n) => (n > 0.5 ? duracion(n) : '0') },
  costo: { etiqueta: 'Costo', formato: pesos },
  porBulto: { etiqueta: 'Por bulto', formato: pesos },
}

/** Por qué no hay nada para cambiar, según lo que se pidió. */
function porQueNada(p: Propuesta): string {
  if (p.modo === 'menos') return 'No encontré cómo dejar un camión sin usar: todos hacen falta.'
  // Los motivos son de cada destino (horas, capacidad, lo que pide…): van abajo, no se resumen en uno solo.
  if (p.modo === 'completar') return p.sinAsignar.length ? 'Ningún pendiente entra en los camiones del día; abajo, por qué.' : 'No quedan pendientes para sumar.'
  return 'Lo que armaste ya es lo mejor que encontré.'
}

export function PanelPropuesta({
  propuesta,
  titulo,
  sinCambios,
  destinos,
  alAplicar,
  alDescartar,
  className,
  style,
}: {
  propuesta: Propuesta
  titulo: string
  /** No cambia nada (la misma asignación o los mismos números): no hay nada para aplicar. */
  sinCambios: boolean
  destinos: Map<number, DestinoPlan>
  alAplicar: () => void
  alDescartar: () => void
  className?: string
  style?: CSSProperties
}) {
  const { antes, despues } = propuesta
  const filas = compararResumen(antes, despues)
  const grupos = agruparSinAsignar(propuesta.sinAsignar, destinos)
  const sinMenos = propuesta.modo === 'menos' && despues.camiones >= antes.camiones
  return (
    <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className={className} style={style}>
      <Panel className="flex max-h-[calc(100vh-120px)] flex-col p-4" style={{ width: ANCHO_PROPUESTA }}>
        <div className="flex items-start gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-celeste/15 text-celeste">
            <Sparkles className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-display text-sm font-semibold">Propuesta: {titulo}</div>
            <div className="text-[11px] text-tenue">
              Vista previa en el mapa y en la línea de tiempo · {(propuesta.ms / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} s
            </div>
          </div>
        </div>

        {sinCambios && (
          <div className="mt-3 flex gap-2 rounded-lg bg-verde/10 px-3 py-2 text-xs text-verde">
            <CircleCheck className="mt-px size-4 shrink-0" />
            <span>
              <b className="font-semibold">No hay nada para cambiar.</b>{' '}
              <span className="text-suave">
                {porQueNada(propuesta)}
              </span>
            </span>
          </div>
        )}
        {!sinCambios && sinMenos && (
          <div className="mt-3 rounded-lg bg-naranja/10 px-3 py-2 text-xs text-naranja">No encontré cómo dejar un camión sin usar; esto es lo mejor con los mismos camiones.</div>
        )}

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
            {filas.map((f) => {
              const { etiqueta, formato } = FILAS[f.clave]
              const dif = f.despues - f.antes
              return (
                <tr key={f.clave} className="border-t border-borde/60">
                  <td className="py-1 text-suave">{etiqueta}</td>
                  <td className="py-1 text-right text-tenue">{formato(f.antes)}</td>
                  <td className="py-1 text-right font-semibold">{formato(f.despues)}</td>
                  <td className={cn('py-1 text-right font-medium', f.igual ? 'text-tenue' : f.mejor ? 'text-verde' : 'text-rojo')}>
                    {f.igual ? '=' : `${dif > 0 ? '+' : '−'}${formato(Math.abs(dif))}`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>

        {grupos.length > 0 && (
          <div className="mt-3 min-h-0 overflow-y-auto overscroll-contain border-t border-borde pt-2.5">
            <div className="text-[10px] font-medium tracking-wide text-tenue uppercase">
              Quedan pendientes · {entero(propuesta.sinAsignar.length)} destino{propuesta.sinAsignar.length === 1 ? '' : 's'}
            </div>
            <ul className="mt-1.5 space-y-2">
              {grupos.map((g) => {
                // Los que no entran por los bultos, con sus bultos (para ver cuánto se pasan).
                const nombre = (d: DestinoPlan) => (g.motivo === POR_BULTOS ? `${d.nombre} (${numero(d.bultos)} b.)` : d.nombre)
                return (
                  <li key={g.motivo} className="text-[11px] leading-snug">
                    <div className="text-suave">
                      {g.motivo} <span className="text-tenue numeros">· {entero(g.destinos.length)}</span>
                    </div>
                    <div className="mt-0.5 truncate text-tenue" title={g.destinos.map(nombre).join('\n')}>
                      {g.destinos.slice(0, 3).map(nombre).join(' · ')}
                      {g.destinos.length > 3 ? ` y ${entero(g.destinos.length - 3)} más` : ''}
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        <div className="mt-3 flex shrink-0 gap-2">
          {sinCambios ? (
            <Boton variante="secundario" className="flex-1 justify-center" icono={<X className="size-4" />} onClick={alDescartar}>
              Cerrar
            </Boton>
          ) : (
            <>
              <Boton variante="primario" className="flex-1 justify-center" icono={<Check className="size-4" />} onClick={alAplicar}>
                Aplicar
              </Boton>
              <Boton variante="secundario" icono={<X className="size-4" />} onClick={alDescartar}>
                Descartar
              </Boton>
            </>
          )}
        </div>
      </Panel>
    </motion.div>
  )
}
