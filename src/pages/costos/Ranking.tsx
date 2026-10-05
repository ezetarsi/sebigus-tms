/**
 * Quién cuesta cuánto: por transportista, vehículo o área, ordenado por la medida elegida.
 */
import { useMemo, useState } from 'react'
import { numero, pesos, pesosCorto, pct } from '@/lib/formato'
import type { Grupo } from '@shared/costos'
import { horas, Segmentado } from './comun'
import { BarraHorizontal } from './Graficos'

type Medida = 'total' | 'porBulto' | 'extra'
type Por = 'transportista' | 'vehiculo' | 'area'

const MEDIDAS: Record<Medida, { etiqueta: string; valor: (g: Grupo) => number | null; texto: (g: Grupo) => string; clase: string }> = {
  total: { etiqueta: 'Costo', valor: (g) => g.total, texto: (g) => pesosCorto(g.total), clase: 'bg-[var(--g-1)]' },
  porBulto: { etiqueta: '$ por bulto', valor: (g) => g.costoPorBulto, texto: (g) => (g.costoPorBulto != null ? pesos(g.costoPorBulto) : 'sin bultos'), clase: 'bg-[var(--g-3)]' },
  extra: { etiqueta: 'Extra', valor: (g) => g.extra, texto: (g) => pesosCorto(g.extra), clase: 'bg-[var(--g-2)]' },
}

export function Ranking({ grupos }: { grupos: Record<Por, Grupo[]> }) {
  const [por, setPor] = useState<Por>('transportista')
  const [medida, setMedida] = useState<Medida>('total')
  const m = MEDIDAS[medida]
  const filas = useMemo(() => [...grupos[por]].sort((a, b) => (m.valor(b) ?? -1) - (m.valor(a) ?? -1)), [grupos, por, m])
  const max = Math.max(0, ...filas.map((g) => m.valor(g) ?? 0))

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 pb-3">
        <h2 className="font-display text-base font-semibold">Quién cuesta cuánto</h2>
        <Segmentado
          etiqueta="Agrupar por"
          tamano="sm"
          valor={por}
          alCambiar={setPor}
          opciones={[
            { id: 'transportista', etiqueta: 'Transportista' },
            { id: 'vehiculo', etiqueta: 'Vehículo' },
            { id: 'area', etiqueta: 'Área' },
          ]}
        />
      </div>
      <div className="px-4 pb-2">
        <Segmentado etiqueta="Medida" tamano="sm" valor={medida} alCambiar={setMedida} opciones={(Object.keys(MEDIDAS) as Medida[]).map((k) => ({ id: k, etiqueta: MEDIDAS[k].etiqueta }))} />
      </div>
      <ul className="min-h-0 flex-1 space-y-3 overflow-auto px-4 pt-1 pb-4">
        {filas.map((g) => (
          <li key={g.clave}>
            <div className="mb-1 flex items-baseline justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2">
                {g.color && <span className="size-2.5 shrink-0 rounded-full" style={{ background: g.color }} />}
                <span className="truncate text-sm font-medium">{g.nombre}</span>
              </span>
              <span className="shrink-0 font-display text-sm font-semibold numeros">{m.texto(g)}</span>
            </div>
            <BarraHorizontal valor={m.valor(g) ?? 0} max={max} clase={m.clase} />
            <div className="mt-1 text-[11px] text-tenue numeros">
              {g.jornadas} {g.jornadas === 1 ? 'jornada' : 'jornadas'} · {numero(g.bultos)} bultos · extra {horas(g.extraPagaMin, 0)} en {g.jornadasConExtra}
              {g.total > 0 && g.extra > 0 && ` (${pct(g.extra / g.total)} del costo)`}
            </div>
          </li>
        ))}
        {!filas.length && <li className="py-6 text-center text-sm text-suave">Sin jornadas en el rango.</li>}
      </ul>
    </div>
  )
}
