/**
 * "Repetir el día": a la hora repetida, cada camión dice cómo estaba (y "Terminó" después de su último
 * tramo, no "sin datos"); la lista y los números de arriba cuentan lo de esa hora.
 */
import { describe, expect, it } from 'vitest'
import type { DetalleJornada, JornadaVivo } from '@shared/chofer'
import type { SegmentoEstado } from '@shared/seguimiento'
import { estadoParadaEn, fotoEn, kpiEn, rangoRepeticion } from './repetir'

const H = (h: number, m = 0) => Date.UTC(2026, 9, 6, 3 + h, m)
const iso = (ms: number) => new Date(ms).toISOString()

const segmentos: SegmentoEstado[] = [
  { estado: 'en_deposito', desde: H(7), hasta: H(7, 40) },
  { estado: 'manejando', desde: H(7, 40), hasta: H(8) },
  { estado: 'en_cliente', desde: H(8), hasta: H(8, 15), paradaId: 1 },
  { estado: 'manejando', desde: H(8, 15), hasta: H(8, 40) },
  { estado: 'terminada', desde: H(8, 40), hasta: H(8, 40) + 1000 },
]
const parada = (estado: string, llegada: number | null, salida: number | null) => ({ estado, llegadaAuto: llegada ? iso(llegada) : null, salidaReal: salida ? iso(salida) : null, salidaAuto: null })
const detalle = {
  finReal: iso(H(8, 40)),
  segmentos,
  paradas: [parada('entregada', H(8), H(8, 14)), parada('no_entregada', H(8, 25), H(8, 30))],
} as unknown as DetalleJornada
const jornada = { finReal: iso(H(8, 40)), paradas: { total: 2 } } as unknown as JornadaVivo

describe('repetir el día', () => {
  it('cada parada como estaba a esa hora', () => {
    const p = detalle.paradas[0]
    expect(estadoParadaEn(p, H(7, 50))).toBe('pendiente')
    expect(estadoParadaEn(p, H(8, 5))).toBe('en_destino')
    expect(estadoParadaEn(p, H(8, 20))).toBe('entregada')
  })

  it('el estado de cada camión a esa hora, y "Terminó" después de su último tramo (no "sin datos")', () => {
    expect(fotoEn(jornada, detalle, H(6)).estado).toBe('Todavía no salió')
    expect(fotoEn(jornada, detalle, H(7, 10))).toMatchObject({ grupo: 'cargando', cerradas: 0 })
    expect(fotoEn(jornada, detalle, H(8, 5))).toMatchObject({ grupo: 'en_cliente', estado: 'En cliente', cerradas: 0 })
    expect(fotoEn(jornada, detalle, H(8, 20))).toMatchObject({ grupo: 'en_ruta', cerradas: 1, entregadas: 1 })
    const despues = fotoEn(jornada, detalle, H(9, 30))
    expect(despues).toMatchObject({ grupo: 'termino', estado: 'Terminó', termino: H(8, 40), cerradas: 2, noEntregadas: 1 })
  })

  it('sin la hora de fin (no terminó), después del último tramo dice lo último que se supo', () => {
    const sinFin = { ...detalle, finReal: null, segmentos: segmentos.slice(0, 4) }
    expect(fotoEn({ ...jornada, finReal: null }, sinFin, H(9)).estado).toBe('Manejando (sin datos)')
  })

  it('la repetición llega hasta que terminó el último camión (su "Terminé" es después de su último punto)', () => {
    const conRecorrido = (desde: number, hasta: number, finReal: number | null) => ({ recorrido: [[-58.4, -34.6, desde], [-58.41, -34.61, hasta]] as [number, number, number][], finReal: finReal ? iso(finReal) : null })
    const r = rangoRepeticion([conRecorrido(H(7), H(8, 39), H(8, 40)), conRecorrido(H(7, 5), H(8, 50), H(8, 50) + 4000), undefined, conRecorrido(H(7, 10), H(8, 30), null)])
    expect(r).toEqual({ desde: H(7), hasta: H(8, 50) + 4000 })
    // Al final de la repetición, el último en terminar también dice "Terminó".
    const ultimo = { ...detalle, finReal: iso(H(8, 50) + 4000) }
    expect(fotoEn({ ...jornada, finReal: ultimo.finReal }, ultimo, r!.hasta)).toMatchObject({ grupo: 'termino', estado: 'Terminó' })
    // Sin recorridos, no hay nada para repetir.
    expect(rangoRepeticion([undefined, { recorrido: [], finReal: null }])).toBeNull()
  })

  it('los números de arriba a esa hora', () => {
    const fotos = [fotoEn(jornada, detalle, H(8, 20)), fotoEn(jornada, detalle, H(9, 30)), fotoEn(jornada, detalle, H(6))]
    expect(kpiEn(fotos)).toEqual({ enRuta: 1, total: 6, cerradas: 3 })
  })
})
