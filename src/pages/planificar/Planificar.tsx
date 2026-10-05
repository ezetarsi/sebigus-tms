/**
 * Planificar (versión base): los pedidos pendientes agrupados por destino, en el mapa.
 * La pantalla completa (jornadas, conectar puntos, sugerido, línea de tiempo) la construye el
 * módulo del planificador sobre esto.
 */
import type { FeatureCollection } from 'geojson'
import { MapPin, Package, RefreshCw } from 'lucide-react'
import { useMemo } from 'react'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import { entero, numero } from '@/lib/formato'
import { useDatos } from '@/lib/useDatos'
import { useVivo } from '@/lib/vivo'
import { Mapa, useCapa, useFuente } from '@/mapa/Mapa'
import { Boton } from '@/ui/Boton'
import { Cargando } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { Panel } from '@/ui/Panel'

type Destino = { id: number; nombre: string; direccion: string; lat: number | null; lng: number | null; esExpreso: boolean; geoRevisar: boolean }
type Pedido = { id: number; nombre: string; bultos: number; clienteNombre: string; expreso: string | null; estado: string }
type Fila = { pedido: Pedido; destino: Destino | null }

export type GrupoDestino = { destino: Destino; pedidos: Pedido[]; bultos: number }

export function agrupar(filas: Fila[]): GrupoDestino[] {
  const m = new Map<number, GrupoDestino>()
  for (const f of filas) {
    if (!f.destino) continue
    const g = m.get(f.destino.id) ?? { destino: f.destino, pedidos: [], bultos: 0 }
    g.pedidos.push(f.pedido)
    g.bultos += f.pedido.bultos
    m.set(f.destino.id, g)
  }
  return [...m.values()].sort((a, b) => b.bultos - a.bultos)
}

function CapasDestinos({ grupos }: { grupos: GrupoDestino[] }) {
  const fc = useMemo<FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: grupos
        .filter((g) => g.destino.lat != null)
        .map((g) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [g.destino.lng!, g.destino.lat!] },
          properties: { id: g.destino.id, bultos: g.bultos, expreso: g.destino.esExpreso, revisar: g.destino.geoRevisar },
        })),
    }),
    [grupos],
  )
  useFuente('destinos', fc)
  useCapa({
    id: 'destinos-halo',
    type: 'circle',
    source: 'destinos',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['get', 'bultos'], 1, 9, 400, 26], 'circle-color': '#df1484', 'circle-opacity': 0.18, 'circle-blur': 0.6 },
  })
  useCapa({
    id: 'destinos-punto',
    type: 'circle',
    source: 'destinos',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['get', 'bultos'], 1, 4, 400, 12],
      'circle-color': ['case', ['get', 'revisar'], '#f08a01', ['get', 'expreso'], '#00a8e2', '#df1484'],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1.5,
    },
  })
  return null
}

export function Planificar() {
  const { datos, cargando, recargar } = useDatos<Fila[]>('/api/pedidos?estados=pendiente')
  useVivo(['pedidos'], (e) => {
    if (e.tipo === 'sincronizado' || e.tipo === 'destino-ubicado') void recargar()
  })
  const grupos = useMemo(() => agrupar(datos ?? []), [datos])
  const sinUbicar = grupos.filter((g) => g.destino.lat == null).length
  const bultos = grupos.reduce((s, g) => s + g.bultos, 0)

  const sincronizar = async () => {
    try {
      await post('/api/sistema/sincronizar')
      toast.success('Odoo leído')
      void recargar()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return (
    <div className="relative h-full w-full">
      <Mapa>
        <CapasDestinos grupos={grupos} />
      </Mapa>
      <Panel className="absolute top-4 bottom-4 left-4 z-10 flex w-[360px] flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-borde p-4">
          <div>
            <h1 className="text-base font-semibold">Para entregar</h1>
            <p className="text-xs text-suave numeros">
              {entero(datos?.length ?? 0)} remitos · {entero(grupos.length)} destinos · {numero(bultos)} bultos
            </p>
          </div>
          <Boton tamano="icono" variante="fantasma" onClick={sincronizar} aria-label="Leer Odoo">
            <RefreshCw className="size-4" />
          </Boton>
        </div>
        {sinUbicar > 0 && <div className="border-b border-borde bg-naranja/10 px-4 py-2 text-xs text-naranja">Ubicando {sinUbicar} destinos en el mapa…</div>}
        <div className="min-h-0 flex-1 overflow-auto">
          {cargando && !datos ? (
            <Cargando />
          ) : (
            grupos.map((g) => (
              <div key={g.destino.id} className="flex items-start gap-3 border-b border-borde/60 px-4 py-2.5 hover:bg-superficie-2/60">
                <MapPin className={`mt-0.5 size-4 shrink-0 ${g.destino.esExpreso ? 'text-celeste' : 'text-magenta'}`} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{g.destino.nombre}</div>
                  <div className="truncate text-xs text-tenue">{g.destino.direccion}</div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <Insignia tono="magenta">
                    <Package className="size-3" />
                    {numero(g.bultos)}
                  </Insignia>
                  <span className="text-[10px] text-tenue">{g.pedidos.length} rem.</span>
                </div>
              </div>
            ))
          )}
        </div>
      </Panel>
    </div>
  )
}
