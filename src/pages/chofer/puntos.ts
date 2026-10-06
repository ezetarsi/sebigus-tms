/**
 * Las paradas en el mapa y en la lista del chofer. El estado se ve con colores propios que NO dependen
 * del color de la jornada (una jornada verde no hace que lo pendiente parezca entregado):
 *   la que toca: magenta · estás acá: naranja · por hacer: gris oscuro · entregada: verde · no entregada: rojo.
 *
 * En el mapa, las paradas de la misma cuadra (Constitución 2510, 2523 y 2574) van en un solo círculo con
 * sus números ("1-3·5") en vez de tres círculos encimados donde no se lee ninguno.
 */
import { estaCerrada, metrosEntre, type ParadaChofer } from '@shared/chofer'

export type EstadoPunto = 'actual' | 'en_destino' | 'pendiente' | 'entregada' | 'no_entregada'

/** Colores del mapa (MapLibre pinta con hex). Lo pendiente cambia con el tema para que se vea sobre el mapa claro y el oscuro. */
export function coloresEstado(oscuro: boolean): Record<EstadoPunto, string> {
  return {
    actual: '#df1484',
    en_destino: '#f08a01',
    pendiente: oscuro ? '#5d6072' : '#2a2230',
    entregada: '#41ab34',
    no_entregada: '#ef4444',
  }
}

/** Lo mismo en la lista (clases de la paleta). */
export const CLASE_ESTADO: Record<EstadoPunto, string> = {
  actual: 'bg-magenta text-white',
  en_destino: 'bg-naranja text-white',
  pendiente: 'bg-texto text-fondo',
  entregada: 'bg-verde text-white',
  no_entregada: 'bg-rojo text-white',
}

export function estadoVisible(p: ParadaChofer, actualId: number | null): EstadoPunto {
  if (p.estado === 'entregada' || p.estado === 'parcial') return 'entregada'
  if (p.estado === 'no_entregada') return 'no_entregada'
  if (p.estado === 'en_destino') return 'en_destino'
  return p.id === actualId ? 'actual' : 'pendiente'
}

/** Cuánto importa ver un punto: la que toca arriba de todo, después lo por hacer (en orden) y al final lo cerrado. */
function relevancia(e: EstadoPunto, numero: number): number {
  if (e === 'actual') return 1000
  if (e === 'en_destino') return 900
  if (e === 'pendiente') return 500 - numero
  return 100 - numero / 1000
}

/** "1-3·5": los números de un grupo, con los seguidos juntos. */
export function etiquetaNumeros(ns: number[]): string {
  const orden = [...new Set(ns)].sort((a, b) => a - b)
  const tramos: string[] = []
  for (let i = 0; i < orden.length; ) {
    let k = i
    while (k + 1 < orden.length && orden[k + 1] === orden[k] + 1) k++
    if (k - i >= 2) tramos.push(`${orden[i]}-${orden[k]}`)
    else for (let x = i; x <= k; x++) tramos.push(String(orden[x]))
    i = k + 1
  }
  return tramos.join('·')
}

export type PuntoMapa = { ids: number[]; etiqueta: string; estado: EstadoPunto; relevancia: number; actual: boolean; lng: number; lat: number }

/**
 * Distancia hasta la que dos paradas van en el mismo círculo: una cuadra. Con el mapa a toda la ruta, dos
 * círculos a menos de esto se pisan y no se lee ninguno.
 */
export const RADIO_GRUPO_M = 100

/**
 * Los círculos del mapa. El número es el de la parada en toda la jornada (el mismo de "PARADA 3 DE 8"),
 * aunque alguna no tenga el punto en el mapa.
 */
export function puntosDelMapa(paradas: ParadaChofer[], actualId: number | null, radioM = RADIO_GRUPO_M): PuntoMapa[] {
  const grupos: { lng: number; lat: number; miembros: { p: ParadaChofer; numero: number; estado: EstadoPunto }[] }[] = []
  paradas.forEach((p, i) => {
    if (p.destino.lat == null || p.destino.lng == null) return
    const m = { p, numero: i + 1, estado: estadoVisible(p, actualId) }
    // Cerca de alguna del grupo (no sólo de la primera), sin estirarse por toda una avenida: a menos del doble de todas.
    const aca = { lat: p.destino.lat, lng: p.destino.lng }
    const d = (o: { p: ParadaChofer }) => metrosEntre({ lat: o.p.destino.lat!, lng: o.p.destino.lng! }, aca)
    const g = grupos.find((x) => x.miembros.some((o) => d(o) < radioM) && x.miembros.every((o) => d(o) < 2 * radioM))
    if (g) g.miembros.push(m)
    else grupos.push({ lng: p.destino.lng, lat: p.destino.lat, miembros: [m] })
  })
  return grupos.map((g) => {
    const porRelevancia = [...g.miembros].sort((a, b) => relevancia(b.estado, b.numero) - relevancia(a.estado, a.numero))
    const top = porRelevancia[0]
    const abiertos = g.miembros.filter((m) => !estaCerrada(m.p.estado))
    // Todo cerrado: verde si se entregó algo, rojo si no se entregó nada.
    const estado: EstadoPunto = abiertos.length ? top.estado : g.miembros.some((m) => m.estado === 'entregada') ? 'entregada' : 'no_entregada'
    return {
      ids: g.miembros.map((m) => m.p.id),
      etiqueta: etiquetaNumeros(g.miembros.map((m) => m.numero)),
      estado,
      relevancia: relevancia(estado, top.numero),
      actual: g.miembros.some((m) => m.estado === 'actual' || m.estado === 'en_destino'),
      lng: top.p.destino.lng!,
      lat: top.p.destino.lat!,
    }
  })
}
