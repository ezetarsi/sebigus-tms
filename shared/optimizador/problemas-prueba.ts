/**
 * Problemas de ruteo sintéticos (para los tests y para medir el optimizador). No lo usa la app.
 * Puntos al azar alrededor del depósito, matriz por distancia × rodeo a velocidad urbana, como
 * MotorDistancia del servidor.
 */
import { crearAzar } from './azar'
import type { FranjaTrafico, JornadaOpt, Matriz, ParadaOpt, ProblemaRuteo } from './tipos'

export const TRAFICO_PRUEBA: FranjaTrafico[] = [
  { desde: 0, hasta: 420, factor: 1.1 },
  { desde: 420, hasta: 600, factor: 1.45 },
  { desde: 600, hasta: 960, factor: 1.3 },
  { desde: 960, hasta: 1170, factor: 1.5 },
  { desde: 1170, hasta: 1440, factor: 1.15 },
]

export function jornadaPrueba(id: string, cambios: Partial<JornadaOpt> = {}): JornadaOpt {
  return {
    id,
    inicio: 420,
    cargaMin: 45,
    cargaMinPorBulto: 0,
    pagasMin: 480,
    extraMaxMin: 120,
    capacidadBultos: 200,
    vueltasMax: 2,
    finModo: 'ultima_entrega',
    costoServicio: 676_141,
    costoHoraExtra: 67_614,
    redondeoExtra: { tipo: 'hora_cercana', toleranciaMin: 10 },
    costoRegresoOperario: 15_000,
    costoKm: 0,
    citada: true,
    habilidades: [],
    ...cambios,
  }
}

/** Matriz entre puntos en km (x, y) con el depósito primero: 1,35 de rodeo a 28 km/h. */
export function matrizDePuntos(puntos: [number, number][], kmh = 28, rodeo = 1.35): Matriz {
  const n = puntos.length
  const duracion = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  const distancia = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue
      const km = Math.hypot(puntos[i][0] - puntos[j][0], puntos[i][1] - puntos[j][1]) * rodeo
      distancia[i][j] = Math.round(km * 1000)
      duracion[i][j] = Math.round((km / kmh) * 3600)
    }
  }
  return { duracion, distancia }
}

export type OpcionesPrueba = {
  paradas: number
  jornadas: number
  semilla?: number
  radioKm?: number
  bultos?: [number, number]
  /** Fracción de paradas con ventana horaria. */
  conVentanas?: number
  jornada?: Partial<JornadaOpt>
  tiempoLimiteMs?: number
  iteracionesMax?: number
}

export function problemaPrueba(o: OpcionesPrueba): ProblemaRuteo {
  const azar = crearAzar(o.semilla ?? 1)
  const radio = o.radioKm ?? 18
  const [bMin, bMax] = o.bultos ?? [5, 40]
  const puntos: [number, number][] = [[0, 0]]
  const paradas: ParadaOpt[] = []
  for (let i = 0; i < o.paradas; i++) {
    const ang = azar() * Math.PI * 2
    const r = radio * Math.sqrt(azar())
    puntos.push([Math.cos(ang) * r, Math.sin(ang) * r])
    const bultos = Math.round(bMin + azar() * (bMax - bMin))
    const ventana = azar() < (o.conVentanas ?? 0)
    const desde = 420 + Math.round(azar() * 240)
    paradas.push({
      id: `p${i + 1}`,
      nodo: i + 1,
      bultos,
      atencionMin: Math.round((10 + 0.25 * bultos) * 10) / 10,
      ventanas: ventana ? [{ desde, hasta: desde + 180 }] : [],
      requiere: [],
      prioridad: 1,
    })
  }
  return {
    jornadas: Array.from({ length: o.jornadas }, (_, k) => jornadaPrueba(`j${k + 1}`, o.jornada)),
    paradas,
    matriz: matrizDePuntos(puntos),
    trafico: TRAFICO_PRUEBA,
    objetivo: { penalidadSinAsignar: 100_000_000, pesoKm: 100, pesoBalance: 0 },
    tiempoLimiteMs: o.tiempoLimiteMs ?? 3000,
    iteracionesMax: o.iteracionesMax,
    semilla: o.semilla ?? 1,
  }
}
