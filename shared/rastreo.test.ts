/**
 * Rastreador GPS y teléfono en la misma jornada (shared/seguimiento.ts, trazaUnica / analizarRecorrido): el rastreador
 * manda, el teléfono cubre sus huecos si anda con el camión, el olvidado en el depósito no ensucia, y un rastreador
 * quieto que manda espaciado no es "sin señal".
 */
import { describe, expect, it } from 'vitest'
import { calcularAlertas, proyectar, type DatosAlertas, type ResumenLiviano } from './chofer'
import { rastreadorCallado, textoDistanciaDeposito, type RastreadorDeJornada } from './rastreo'
import { AJUSTES_SEGUIMIENTO, analizarRecorrido, HUECO_RASTREADOR_MS, trazaUnica, type EntradaAnalisis, type ParadaSeguimiento, type PuntoGps } from './seguimiento'

const FECHA = '2026-10-01'
const T = (min: number) => Date.UTC(2026, 9, 1, 3) + min * 60_000

type LL = { lat: number; lng: number }
const DEP: LL = { lat: -34.67, lng: -58.42 }
const A: LL = { lat: -34.652, lng: -58.42 }
const B: LL = { lat: -34.652, lng: -58.4 }
const C: LL = { lat: -34.634, lng: -58.4 }

function dist(a: LL, b: LL) {
  const rad = Math.PI / 180
  const s = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(s))
}

/** El recorrido del camión, un punto cada 4 s (lo que vería un teléfono). */
class Viaje {
  puntos: PuntoGps[] = []
  constructor(
    public t: number,
    public pos: LL,
  ) {}
  ir(a: LL, kmh = 30) {
    const v = kmh / 3.6
    const n = Math.max(1, Math.round(dist(this.pos, a) / v / 4))
    for (let i = 1; i <= n; i++) {
      this.t += 4000
      this.puntos.push({ ts: this.t, lat: this.pos.lat + ((a.lat - this.pos.lat) * i) / n, lng: this.pos.lng + ((a.lng - this.pos.lng) * i) / n, velocidad: v, precision: 8 })
    }
    this.pos = a
    return this
  }
  quieto(min: number) {
    for (let i = 0; i < Math.round((min * 60) / 4); i++) {
      this.t += 4000
      this.puntos.push({ ts: this.t, lat: this.pos.lat, lng: this.pos.lng, velocidad: 0, precision: 10 })
    }
    return this
  }
}

/** Lo que manda un rastreador del mismo recorrido: un punto cada 30 s andando y cada `quietoSeg` quieto. */
function comoRastreador(ps: PuntoGps[], id = 'gps:1', quietoSeg = 180): PuntoGps[] {
  const out: PuntoGps[] = []
  for (const p of ps) {
    const u = out.at(-1)
    const quieto = (p.velocidad ?? 0) < 1
    if (!u || p.ts - u.ts >= (quieto && (u.velocidad ?? 0) < 1 ? quietoSeg : 30) * 1000) out.push({ ...p, lat: p.lat + 0.00003, precision: 6, dispositivo: id })
  }
  return out
}

const telefono = (ps: PuntoGps[], id = 'tel') => ps.map((p) => ({ ...p, ts: p.ts + 1500, dispositivo: id }))

const parada = (id: number, ll: LL, orden: number): ParadaSeguimiento => ({
  id,
  vuelta: 1,
  orden,
  nombre: `P${id}`,
  ...ll,
  estado: 'pendiente',
  llegadaBoton: null,
  salidaBoton: null,
  etaLlegada: null,
  etaSalida: null,
  manejoPlanMin: null,
  metrosPlan: null,
})

const entrada = (puntos: PuntoGps[], extra: Partial<EntradaAnalisis> = {}): EntradaAnalisis => ({
  fecha: FECHA,
  inicioMin: 420,
  cargaMin: 45,
  deposito: DEP,
  paradas: [parada(1, A, 1), parada(2, B, 2), parada(3, C, 3)],
  planGeometria: null,
  trafico: [{ desde: 0, hasta: 1440, factor: 1 }],
  puntos,
  latidos: [],
  ahora: Math.max(...puntos.map((p) => p.ts)) + 1000,
  finReal: null,
  ajustes: AJUSTES_SEGUIMIENTO,
  ...extra,
})

describe('rastreador y teléfono en la misma jornada', () => {
  // Carga en el depósito, A (12 min), B (10 min), sigue hacia C.
  const camion = new Viaje(T(415), DEP).quieto(40).ir(A).quieto(12).ir(B).quieto(10).ir(C).quieto(6)
  const gps = comoRastreador(camion.puntos)
  const tel = telefono(camion.puntos)

  it('manda el rastreador: andando, la traza es la suya (el teléfono no la ensucia) y las visitas son las mismas', () => {
    const solo = analizarRecorrido(entrada(gps))
    const r = analizarRecorrido(entrada([...gps, ...tel]))
    expect(r.fuente).toBe('rastreador')
    expect(r.dispositivo).toBe('gps:1')
    expect(r.ultimaPosicion?.dispositivo).toBe('gps:1')
    expect(r.visitas.map((v) => v.paradaId)).toEqual([1, 2, 3])
    expect(solo.visitas.map((v) => v.paradaId)).toEqual([1, 2, 3])
    // Manejando de A a B (el rastreador manda cada 30 s) no hay puntos del teléfono en la traza.
    const t = trazaUnica([...gps, ...tel], [])
    const saleA = gps.find((p) => p.ts > T(470) && (p.velocidad ?? 0) > 1)!.ts
    const llegaB = gps.find((p) => dist(p, B) < 30)!.ts
    expect(t.puntos.filter((p) => p.ts > saleA && p.ts < llegaB).every((p) => p.dispositivo === 'gps:1')).toBe(true)
    // Ni huecos: quieto en un cliente manda cada 3 minutos y eso no es "sin señal".
    expect(r.hitos.filter((h) => ['sin_senal', 'gps_apagado', 'app_cerrada'].includes(h.tipo))).toEqual([])
    expect(solo.hitos.filter((h) => ['sin_senal', 'gps_apagado', 'app_cerrada'].includes(h.tipo))).toEqual([])
    expect(Math.abs(r.metros - solo.metros)).toBeLessThan(150)
  })

  it('un hueco del rastreador (sin cobertura 8 minutos andando) lo cubre el teléfono que va en el camión', () => {
    const desde = gps.find((p) => p.ts > T(470) && (p.velocidad ?? 0) > 1)!.ts
    const conHueco = gps.filter((p) => p.ts <= desde || p.ts > desde + 8 * 60_000)
    const r = analizarRecorrido(entrada([...conHueco, ...tel]))
    const t = trazaUnica([...conHueco, ...tel], [])
    const enElHueco = t.puntos.filter((p) => p.ts > desde && p.ts < desde + 8 * 60_000)
    expect(enElHueco.length).toBeGreaterThan(50)
    expect(enElHueco.every((p) => p.dispositivo === 'tel')).toBe(true)
    // El teléfono entra recién después de los 90 s del hueco: no salta entre uno y otro cada punto.
    expect(enElHueco[0].ts).toBeGreaterThan(desde + HUECO_RASTREADOR_MS)
    expect(r.hitos.filter((h) => h.tipo === 'sin_senal')).toEqual([])
    expect(r.visitas.map((v) => v.paradaId)).toEqual([1, 2, 3])
  })

  it('el rastreador se apaga y el teléfono sigue: la posición de ahora es la del teléfono', () => {
    // Se queda sin batería un minuto después de salir de A.
    const saleA = gps.find((p) => p.ts > T(460) && dist(p, A) > 50 && (p.velocidad ?? 0) > 1)!.ts
    const apagado = gps.filter((p) => p.ts < saleA + 60_000)
    const r = analizarRecorrido(entrada([...apagado, ...tel]))
    expect(r.fuente).toBe('telefono')
    expect(r.dispositivo).toBe('tel')
    expect(r.visitas.map((v) => v.paradaId)).toEqual([1, 2, 3])
    expect(r.estado).toBe('en_cliente')
  })

  it('un teléfono olvidado en el depósito no cubre los huecos del rastreador (y el hueco es "sin señal", no "app cerrada")', () => {
    const desde = gps.find((p) => p.ts > T(470) && (p.velocidad ?? 0) > 1)!.ts
    const conHueco = gps.filter((p) => p.ts <= desde || p.ts > desde + 8 * 60_000)
    const olvidado: PuntoGps[] = []
    for (let ts = T(416); ts <= camion.t; ts += 20_000) olvidado.push({ ts, lat: DEP.lat + 0.00004, lng: DEP.lng, velocidad: 0, precision: 12, dispositivo: 'tel' })
    const t = trazaUnica([...conHueco, ...olvidado], [], { deposito: DEP })
    expect(t.puntos.filter((p) => p.ts > desde && p.ts < desde + 8 * 60_000)).toEqual([])
    expect(t.dispositivo).toBe('gps:1')
    const r = analizarRecorrido(entrada([...conHueco, ...olvidado]))
    const huecos = r.hitos.filter((h) => ['sin_senal', 'gps_apagado', 'app_cerrada'].includes(h.tipo))
    expect(huecos.map((h) => [h.tipo, h.ts])).toEqual([['sin_senal', desde]])
    expect(r.hitos.some((h) => h.tipo === 'regreso_deposito')).toBe(false)
    expect(r.rastreadorSeQuedo).toBeNull()
  })

  it('el rastreador olvidado en el depósito: desde que se separaron, la traza es la del teléfono (y se sabe que se quedó)', () => {
    // El rastreador quedó prendido en el depósito todo el día (manda cada 3 minutos, quieto).
    const quieto: PuntoGps[] = []
    for (let ts = T(418); ts <= camion.t; ts += 180_000) quieto.push({ ts, lat: DEP.lat + 0.00003, lng: DEP.lng, velocidad: 0, precision: 6, dispositivo: 'gps:1' })
    const r = analizarRecorrido(entrada([...quieto, ...tel]))
    expect(r.rastreadorSeQuedo).toMatchObject({ enDeposito: true })
    expect(r.fuente).toBe('telefono')
    expect(r.visitas.map((v) => v.paradaId)).toEqual([1, 2, 3])
    expect(r.vueltas[0].salida).not.toBeNull()
    // Se quedó desde la última vez que estaban juntos: el camión saliendo del depósito.
    const salida = r.vueltas[0].salida!
    expect(Math.abs(r.rastreadorSeQuedo!.desde - salida)).toBeLessThan(3 * 60_000)
    // Y si el camión pasa a buscarlo (vuelve al depósito y se lo lleva), vuelve a mandar el rastreador.
    const vuelta = new Viaje(camion.t, C).ir(DEP, 40).quieto(8).ir(A, 40).quieto(5)
    const tel2 = [...tel, ...telefono(vuelta.puntos)]
    const llegaDep = vuelta.puntos.find((p) => dist(p, DEP) < 30)!.ts
    const conElCamion = comoRastreador(vuelta.puntos.filter((p) => p.ts >= llegaDep))
    const r2 = analizarRecorrido(entrada([...quieto.filter((p) => p.ts < llegaDep), ...conElCamion, ...tel2]))
    expect(r2.rastreadorSeQuedo).toBeNull()
    expect(r2.fuente).toBe('rastreador')
  })

  it('el rastreador solo: quieto en un cliente manda cada 5 minutos y sigue "en cliente"; callado de más, "sin señal"', () => {
    const solo = comoRastreador(new Viaje(T(415), DEP).quieto(40).ir(A).quieto(25).puntos, 'gps:1', 300)
    const ultimo = solo.at(-1)!.ts
    const r = analizarRecorrido(entrada(solo, { ahora: ultimo + 4 * 60_000 }))
    expect(r.estado).toBe('en_cliente')
    expect(r.paradaActualId).toBe(1)
    expect(r.hitos.filter((h) => ['sin_senal', 'gps_apagado', 'app_cerrada'].includes(h.tipo))).toEqual([])
    const tarde = analizarRecorrido(entrada(solo, { ahora: ultimo + 20 * 60_000 }))
    expect(tarde.estado).toBe('sin_senal')
    // Andando, en cambio, a los 2 minutos y medio ya es un hueco (manda cada 30 s).
    const andando = comoRastreador(new Viaje(T(415), DEP).quieto(40).ir(B).puntos)
    const fin = andando.at(-1)!.ts
    expect(analizarRecorrido(entrada(andando, { ahora: fin + 2 * 60_000 })).estado).toBe('manejando')
    expect(analizarRecorrido(entrada(andando, { ahora: fin + 4 * 60_000 })).estado).toBe('sin_senal')
  })
})

describe('rastreador callado', () => {
  const u = { huecoSeg: 150, rastreadorQuietoSeg: 900 }
  const base = { desde: new Date(T(420)).toISOString(), hasta: null }
  it('andando: avisa pasado el intervalo con un minuto de gracia', () => {
    const r = { ...base, ultimaSenal: new Date(T(500)).toISOString(), quieto: false }
    expect(rastreadorCallado(r, T(500) + 200_000, u)).toBeNull()
    expect(rastreadorCallado(r, T(500) + 220_000, u)).toMatchObject({ desde: T(500), nunca: false })
  })
  it('quieto: espera lo que manda un rastreador quieto', () => {
    const r = { ...base, ultimaSenal: new Date(T(500)).toISOString(), quieto: true }
    expect(rastreadorCallado(r, T(500) + 10 * 60_000, u)).toBeNull()
    expect(rastreadorCallado(r, T(500) + 17 * 60_000, u)?.minutos).toBeCloseTo(17, 5)
  })
  it('no mandó nada desde que se lo asignaron: se cuenta desde la asignación', () => {
    const r = { ...base, ultimaSenal: new Date(T(400)).toISOString(), quieto: true }
    expect(rastreadorCallado(r, T(420) + 3 * 60_000, u)).toBeNull()
    expect(rastreadorCallado(r, T(420) + 5 * 60_000, u)).toMatchObject({ desde: T(420), nunca: true })
    expect(rastreadorCallado({ ...r, ultimaSenal: null }, T(420) + 5 * 60_000, u)?.nunca).toBe(true)
  })
  it('liberado: no se avisa', () => {
    expect(rastreadorCallado({ ...base, hasta: new Date(T(600)).toISOString(), ultimaSenal: null, quieto: false }, T(900), u)).toBeNull()
  })
})

describe('dónde está', () => {
  it('en palabras', () => {
    expect(textoDistanciaDeposito(null)).toBeNull()
    expect(textoDistanciaDeposito(120)).toBe('En el depósito')
    expect(textoDistanciaDeposito(734)).toBe('A 730 m del depósito')
    expect(textoDistanciaDeposito(4210)).toBe('A 4,2 km del depósito')
  })
})

describe('las alertas del rastreador', () => {
  const datos = (o: { estado?: 'confirmada' | 'en_curso'; rastreador?: Partial<RastreadorDeJornada>; seguimiento?: Partial<ResumenLiviano> | null; inicioReal?: Date | null } = {}): DatosAlertas => {
    const d = { fecha: FECHA, estado: o.estado ?? 'en_curso', inicioMin: 420, pagasMin: 480, redondeo: { tipo: 'hora_cercana' as const, toleranciaMin: 10 }, costoHoraExtra: 0, inicioReal: o.inicioReal === undefined ? new Date(T(415)) : o.inicioReal, finReal: null, planFin: 900, paradas: [] }
    const resumen: ResumenLiviano | null =
      o.seguimiento === null
        ? null
        : {
            calculado: T(600),
            estado: 'manejando',
            estadoDesde: T(590),
            paradaActualId: null,
            ultimaPosicion: { ts: T(599), lat: -34.5, lng: -58.3, dispositivo: 'gps:1' },
            fuente: 'rastreador',
            ultimaSenal: T(599),
            ultimoLatido: { ts: T(598), gps: true, primerPlano: true, bateria: 70, red: '4g', app: 'android' },
            velocidadKmh: 30,
            metros: 10_000,
            velMaxKmh: 60,
            velPromKmh: 25,
            citacion: { llegada: T(415), puntualidadMin: -5 },
            vueltas: [{ numero: 1, llegadaDeposito: T(415), salida: T(465), regreso: null, cargaMin: 45 }],
            detenido: null,
            desvio: null,
            exceso: null,
            fueraDeSecuencia: [],
            noPlanificadas: 0,
            eta: null,
            ...o.seguimiento,
          }
    return {
      ...d,
      jornadaId: 7,
      proyeccion: proyectar(d, new Date(T(600))),
      posiciones: [],
      ultimoContacto: null,
      deposito: DEP,
      seguimiento: resumen,
      rastreador: { id: 1, nombre: 'GPS 1', modelo: null, desde: new Date(T(410)).toISOString(), hasta: null, ultimaSenal: new Date(T(599)).toISOString(), ultimaPosicion: new Date(T(599)).toISOString(), bateria: 80, cargando: false, quieto: false, ...o.rastreador },
    }
  }
  const tipos = (d: DatosAlertas) => calcularAlertas(d, new Date(T(600))).filter((a) => a.tipo.startsWith('rastreador') || a.tipo === 'bateria_baja' || a.tipo === 'sin_iniciar')

  it('mandando bien: nada (y la batería del celular sale de su latido, no del rastreador)', () => {
    expect(tipos(datos())).toEqual([])
    expect(tipos(datos({ rastreador: { bateria: 50 }, seguimiento: { ultimoLatido: { ts: T(598), gps: true, primerPlano: true, bateria: 15, red: '4g', app: 'android' } } })).map((a) => a.texto)).toEqual(['Batería del celular al 15 %'])
  })

  it('no manda nada hace rato; con la batería baja, eso también', () => {
    const r = tipos(datos({ rastreador: { ultimaSenal: new Date(T(590)).toISOString(), bateria: 9 } }))
    expect(r.map((a) => [a.tipo, a.nivel])).toEqual([
      ['rastreador_sin_datos', 'atencion'],
      ['rastreador_bateria', 'grave'],
    ])
    expect(r[0].texto).toBe('El rastreador GPS 1 no manda nada hace 10 min: ¿se apagó o se quedó sin batería?')
  })

  it('quedó en el depósito y el camión salió: grave', () => {
    const r = tipos(datos({ seguimiento: { rastreadorSeQuedo: { desde: T(465), lat: DEP.lat, lng: DEP.lng, enDeposito: true }, fuente: 'telefono' } }))
    expect(r.map((a) => a.tipo)).toEqual(['rastreador_olvidado'])
    expect(r[0].texto).toContain('quedó en el depósito y el camión siguió sin él')
  })

  it('sin nadie con la app: el rastreador dice que salió (y si se calla, también se avisa)', () => {
    const r = tipos(datos({ estado: 'confirmada', inicioReal: null }))
    expect(r.map((a) => a.texto)).toEqual(['Salió del depósito a las 7:45 (lo dice el rastreador) y nadie inició la jornada en la app'])
    const callado = tipos(datos({ estado: 'confirmada', inicioReal: null, rastreador: { ultimaSenal: null } }))
    expect(callado.map((a) => a.tipo)).toEqual(['sin_iniciar', 'rastreador_sin_datos'])
    expect(callado[1].texto).toContain('no mandó nada desde que se lo asignaron')
  })
})
