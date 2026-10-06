/**
 * Lo que la pantalla Destinos sabe de un destino y cómo lo clasifica.
 */
import type { TipoEntrega } from '@shared/alcance'
import type { Ventana } from '@shared/optimizador/tipos'

export type Destino = {
  id: number
  clave: string
  odooPartnerId: number | null
  nombre: string
  direccion: string
  localidad: string | null
  cp: string | null
  provincia: string | null
  lat: number | null
  lng: number | null
  geoFuente: string | null
  geoPrecision: string | null
  geoRevisar: boolean
  geoNormalizada: string | null
  geoMotivo: string | null
  zona: string | null
  esExpreso: boolean
  /** El punto cae fuera de la zona de reparto (Configuración): no se rutea. */
  fueraDeZona: boolean
  ventanas: Ventana[]
  atencionMin: number | null
  atencionAprendidaMin: number | null
  requiere: string[]
  telefono: string | null
  notas: string | null
  actualizado: string
}

/**
 * retiros y repartoPropio: cuántos de sus remitos pendientes son de cada tipo. bultosPorPlanificar:
 * los que Planificar ofrece para meter en un camión (pendientes sin parada y no entregados, sin los
 * retiros); con ésos estima la atención.
 */
export type FilaDestino = { destino: Destino; pendientes: number; entregas: number; bultosPendientes: number; bultosPorPlanificar: number; retiros: number; repartoPropio: number }

export type Candidato = { lat: number; lng: number; etiqueta: string; precision: 'exacta' | 'calle' | 'localidad'; fuente: 'georef' | 'nominatim'; departamento?: string; provincia?: string }

export type RemitoDestino = {
  id: number
  nombre: string
  clienteNombre: string
  bultos: number
  estado: string
  fechaCarga: string | null
  expreso: string | null
  venta: string | null
  tipoEntrega: TipoEntrega
}

/** Cómo está el punto de un destino (para el color, la insignia y los filtros). */
export type EstadoGeo = 'sin_ubicar' | 'revisar' | 'manual' | 'exacta' | 'calle'

export function estadoGeo(d: Destino): EstadoGeo {
  if (d.lat == null || d.lng == null) return 'sin_ubicar'
  if (d.geoRevisar) return 'revisar'
  if (d.geoFuente === 'manual') return 'manual'
  return d.geoPrecision === 'exacta' ? 'exacta' : 'calle'
}

export const ESTADOS_GEO: Record<EstadoGeo, { nombre: string; tono: 'rojo' | 'naranja' | 'magenta' | 'verde' | 'amarillo'; color: string }> = {
  sin_ubicar: { nombre: 'Sin ubicar', tono: 'rojo', color: '#ef4444' },
  revisar: { nombre: 'A revisar', tono: 'naranja', color: '#f08a01' },
  manual: { nombre: 'Marcado a mano', tono: 'magenta', color: '#df1484' },
  exacta: { nombre: 'Exacta', tono: 'verde', color: '#41ab34' },
  calle: { nombre: 'Sólo la calle', tono: 'amarillo', color: '#eab308' },
}

export type Filtro = 'todos' | 'revisar' | 'sin_ubicar' | 'fuera_de_zona' | 'expresos' | 'pendientes'

export const FILTROS: { id: Filtro; nombre: string }[] = [
  { id: 'todos', nombre: 'Todos' },
  { id: 'revisar', nombre: 'A revisar' },
  { id: 'sin_ubicar', nombre: 'Sin ubicar' },
  { id: 'fuera_de_zona', nombre: 'Fuera de zona' },
  { id: 'expresos', nombre: 'Expresos' },
  { id: 'pendientes', nombre: 'Con pedidos' },
]

export function pasaFiltro(f: FilaDestino, filtro: Filtro): boolean {
  const e = estadoGeo(f.destino)
  switch (filtro) {
    case 'revisar':
      return e === 'revisar' || e === 'calle'
    case 'sin_ubicar':
      return e === 'sin_ubicar'
    case 'fuera_de_zona':
      return f.destino.fueraDeZona
    case 'expresos':
      return f.destino.esExpreso
    case 'pendientes':
      return f.pendientes > 0
    default:
      return true
  }
}

/** El aviso del geocodificador "queda fuera del AMBA" dice lo mismo que el de fuera de zona: se muestra uno solo. */
export function repiteZona(motivo: string | null): boolean {
  return !!motivo && /fuera del amba/i.test(motivo)
}

/** Para buscar sin importar acentos ni mayúsculas. */
export function plano(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

/** "Origen" legible de un punto. */
export function fuenteLegible(d: Pick<Destino, 'geoFuente' | 'geoMotivo' | 'geoRevisar' | 'lat'>): string {
  switch (d.geoFuente) {
    case 'georef':
      return 'Georef (mapa oficial)'
    case 'nominatim':
      return 'OpenStreetMap'
    case 'manual':
      return 'Marcado a mano'
    case 'odoo':
      return 'Odoo'
    default:
      // Sin fuente pero con el aviso del geocodificador: se buscó y no se encontró (no es que falte buscarlo).
      if (d.lat == null && (d.geoMotivo || d.geoRevisar)) return 'Se buscó y no se encontró'
      return 'Todavía no se buscó'
  }
}
