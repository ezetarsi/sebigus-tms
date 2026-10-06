import { describe, expect, it } from 'vitest'
import { AJUSTES_SEGUIMIENTO, analizarRecorrido, calcularEtaVivo, factoresSugeridos, kmLimpios, pendientesEta, trazaUnica, type EntradaAnalisis, type LatidoGps, type NodoEta, type ParadaSeguimiento, type PuntoGps } from './seguimiento'

const FECHA = '2026-10-01'
/** ms de un minuto del día del plan (Buenos Aires). */
const T = (min: number) => Date.UTC(2026, 9, 1, 3) + min * 60_000

type LL = { lat: number; lng: number }
const DEP: LL = { lat: -34.67, lng: -58.42 }
const A: LL = { lat: -34.652, lng: -58.42 }
const B: LL = { lat: -34.652, lng: -58.4 }
const C: LL = { lat: -34.634, lng: -58.4 }

/** Recorrido simulado: un punto cada 4 s. */
class Viaje {
  puntos: PuntoGps[] = []
  constructor(
    public t: number,
    public pos: LL,
  ) {}
  ir(a: LL, kmh = 30, paso = 4) {
    const d = dist(this.pos, a)
    const v = kmh / 3.6
    const n = Math.max(1, Math.round(d / v / paso))
    for (let i = 1; i <= n; i++) {
      this.t += paso * 1000
      const f = i / n
      this.puntos.push({ ts: this.t, lat: this.pos.lat + (a.lat - this.pos.lat) * f, lng: this.pos.lng + (a.lng - this.pos.lng) * f, velocidad: v, precision: 8 })
    }
    this.pos = a
    return this
  }
  quieto(min: number, ruidoM = 0, paso = 4) {
    const n = Math.round((min * 60) / paso)
    for (let i = 0; i < n; i++) {
      this.t += paso * 1000
      const r = ruidoM / 111_000
      this.puntos.push({ ts: this.t, lat: this.pos.lat + (Math.random() - 0.5) * 2 * r, lng: this.pos.lng + (Math.random() - 0.5) * 2 * r, velocidad: 0, precision: 10 })
    }
    return this
  }
  saltar(min: number) {
    this.t += min * 60_000
    return this
  }
}

function dist(a: LL, b: LL) {
  const rad = Math.PI / 180
  const s = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(s))
}

const parada = (id: number, ll: LL, vuelta: number, orden: number, extra: Partial<ParadaSeguimiento> = {}): ParadaSeguimiento => ({
  id,
  vuelta,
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
  ...extra,
})

const entrada = (puntos: PuntoGps[], extra: Partial<EntradaAnalisis> = {}): EntradaAnalisis => ({
  fecha: FECHA,
  inicioMin: 420,
  cargaMin: 45,
  deposito: DEP,
  paradas: [parada(1, A, 1, 1), parada(2, B, 1, 2), parada(3, C, 2, 1)],
  planGeometria: null,
  trafico: [{ desde: 0, hasta: 1440, factor: 1 }],
  puntos,
  latidos: [],
  ahora: (puntos.at(-1)?.ts ?? T(600)) + 1000,
  finReal: null,
  ajustes: AJUSTES_SEGUIMIENTO,
  ...extra,
})

describe('depósito y paradas automáticas', () => {
  // 7:03 a 1 km del depósito → llega 7:05 (citación 7:00) → carga 45 min → A (10 min) → parada no
  // planificada en el camino (8 min) → B (6 min) → pasa por C sin parar → vuelve al depósito
  // (5 min) → C (vuelta 2).
  const v = new Viaje(T(423), { lat: -34.679, lng: -58.42 })
  v.ir(DEP)
  v.quieto(45, 8)
  v.ir(A)
  v.quieto(10, 12)
  v.ir({ lat: -34.652, lng: -58.41 })
  v.quieto(8, 5)
  v.ir(B)
  v.quieto(6, 5)
  v.ir(C)
  v.ir(DEP, 40)
  v.quieto(5, 5)
  v.ir(C, 40)
  v.quieto(4, 5)
  const r = analizarRecorrido(entrada(v.puntos))
  const hito = (clave: string) => r.hitos.find((h) => h.clave === clave)

  it('llegada a la citación con su puntualidad y la carga', () => {
    expect(r.citacion.puntualidadMin).toBeGreaterThan(4)
    expect(r.citacion.puntualidadMin).toBeLessThan(6.5)
    const salida1 = hito('deposito:salida:1')!
    expect(salida1.datos.cargaMin as number).toBeGreaterThan(44)
    expect(salida1.datos.cargaMin as number).toBeLessThan(47)
  })

  it('llegada y salida de cada parada sin tocar botones; pasar por al lado no cuenta', () => {
    const a = r.visitas.find((x) => x.paradaId === 1)!
    expect(a.minutos).toBeGreaterThan(9.5)
    expect(a.minutos).toBeLessThan(11)
    expect(r.visitas.find((x) => x.paradaId === 2)!.minutos).toBeGreaterThan(5.5)
    // C: una sola visita, la de la vuelta 2 (la primera vez pasó de largo).
    const c = r.visitas.find((x) => x.paradaId === 3)!
    expect(c.llegada).toBeGreaterThan(hito('deposito:salida:2')!.ts)
    expect(hito('parada:1:salida')).toBeTruthy()
  })

  it('regreso entre vueltas y salida de la segunda', () => {
    expect(hito('deposito:regreso:1')).toBeTruthy()
    expect(hito('deposito:salida:2')!.datos.cargaMin as number).toBeGreaterThan(4)
    expect(r.vueltas.map((x) => x.numero)).toEqual([1, 2])
  })

  it('la parada no planificada, con su duración', () => {
    const np = r.hitos.filter((h) => h.tipo === 'parada_no_planificada')
    expect(np).toHaveLength(1)
    expect(np[0].datos.minutos as number).toBeGreaterThan(7.5)
    expect(r.noPlanificadas).toBe(1)
  })

  it('los estados en el tiempo y el estado actual', () => {
    const orden = r.segmentos.map((s) => s.estado)
    expect(orden[0]).toBe('manejando')
    expect(orden).toContain('en_deposito')
    expect(orden).toContain('en_cliente')
    expect(orden).toContain('detenido')
    expect(r.estado).toBe('en_cliente')
    expect(r.paradaActualId).toBe(3)
  })

  it('el tramo, sin la parada no planificada del medio', () => {
    const t = r.tramos.find((x) => x.hasta === 2)!
    expect(t.desde).toBe('parada:1')
    // A → B son ~1,8 km a 30 km/h ≈ 3,7 min; los 8 min parado no cuentan.
    expect(t.realMin).toBeGreaterThan(3)
    expect(t.realMin).toBeLessThan(4.5)
  })

  it('compara con los botones y marca cuando no coinciden', () => {
    const a = r.visitas.find((x) => x.paradaId === 1)!
    const conBotones = analizarRecorrido(entrada(v.puntos, { paradas: [parada(1, A, 1, 1, { llegadaBoton: a.llegada + 30_000, salidaBoton: a.llegada + 20 * 60_000 }), parada(2, B, 1, 2), parada(3, C, 2, 1)] }))
    const h = conBotones.hitos.find((x) => x.clave === 'parada:1:llegada')!
    expect(h.datos.difLlegadaMin).toBe(0.5)
    expect(h.datos.coincide).toBe(false)
  })
})

describe('llegada a la citación cuando el GPS arrancó tarde', () => {
  it('tocó "Iniciar" al salir del depósito: no se sabe a qué hora llegó (no es "llegó tarde")', () => {
    // Llegó 6:50 (sin GPS), cargó y tocó Iniciar a las 8:15 al salir.
    const v = new Viaje(T(495), DEP).quieto(1).ir(A).quieto(10)
    const r = analizarRecorrido(entrada(v.puntos))
    expect(r.citacion.puntualidadMin).toBeNull()
    expect(r.citacion.sinDato).toBe(true)
    expect(r.hitos.find((h) => h.clave === 'deposito:llegada')?.datos.puntualidadMin).toBeNull()
    // Si el primer punto en el depósito es antes de la citación, sí: llegó a tiempo.
    const temprano = new Viaje(T(405), DEP).quieto(40).ir(A)
    expect(analizarRecorrido(entrada(temprano.puntos)).citacion.puntualidadMin).toBeLessThan(0)
  })

  it('no tocó "Iniciar" y el GPS arrancó en un cliente: la vuelta al depósito no es la llegada a la citación', () => {
    // El GPS arranca con "Llegué" en A a las 8:10; a las 8:40 vuelve a cargar la vuelta 2 y sale a C.
    const v = new Viaje(T(490), A).quieto(10).ir(B).quieto(6).ir(DEP).quieto(20).ir(C).quieto(5)
    const r = analizarRecorrido(entrada(v.puntos))
    expect(r.citacion.llegada).toBeNull()
    expect(r.citacion.puntualidadMin).toBeNull()
    expect(r.citacion.sinDato).toBe(true)
    expect(r.vueltas.map((x) => x.numero)).toEqual([1, 2])
    expect(r.vueltas[0].regreso).toBe(r.vueltas[1].llegadaDeposito)
    expect(r.hitos.some((h) => h.clave === 'deposito:llegada')).toBe(false)
    expect(r.hitos.some((h) => h.clave === 'deposito:regreso:1')).toBe(true)
    expect(r.hitos.some((h) => h.clave === 'deposito:salida:2')).toBe(true)
  })

  it('tocó "Iniciar" al llegar tarde: si desde el primer punto se quedó la carga del plan, ésa es la llegada', () => {
    // Citación 7:00, llega 7:30 y toca Iniciar ahí; carga 50 min (el plan: 45).
    const v = new Viaje(T(450), DEP).quieto(50).ir(A).quieto(10)
    const r = analizarRecorrido(entrada(v.puntos))
    expect(r.citacion.sinDato).toBeUndefined()
    expect(r.citacion.puntualidadMin).toBeGreaterThan(29.9)
    expect(r.citacion.puntualidadMin).toBeLessThan(30.5)
    expect(r.hitos.find((h) => h.clave === 'deposito:llegada')?.datos.desdeElPrimerPunto).toBe(true)
    // Mientras carga todavía no se sabe (a los 20 minutos podría estar por salir); a los 46, sí.
    const a20 = new Viaje(T(450), DEP).quieto(20)
    expect(analizarRecorrido(entrada(a20.puntos)).citacion.sinDato).toBe(true)
    const a46 = new Viaje(T(450), DEP).quieto(46)
    expect(analizarRecorrido(entrada(a46.puntos)).citacion.puntualidadMin).toBeGreaterThan(29.9)
    // Con la carga del plan de esa vuelta (con sus bultos, 77 min), 50 no alcanza: pudo haberlo tocado a mitad de la carga.
    expect(analizarRecorrido(entrada(v.puntos, { cargasPlan: { 1: 77 } })).citacion.sinDato).toBe(true)
  })

  it('la carga de la primera vuelta se cuenta desde la citación, no desde que llegó temprano', () => {
    // Llega 6:40, citación 7:00, sale 7:45: cargó 45 min (no 65).
    const v = new Viaje(T(400), DEP).quieto(65).ir(A)
    const r = analizarRecorrido(entrada(v.puntos))
    expect(r.vueltas[0].cargaMin).toBeGreaterThan(44)
    expect(r.vueltas[0].cargaMin).toBeLessThan(46)
    expect(r.citacion.puntualidadMin).toBeLessThan(-19)
  })
})

describe('visitas que no se dejan engañar', () => {
  /** Un punto a `m` metros al norte de `p`. */
  const alNorte = (p: LL, m: number): LL => ({ lat: p.lat + m / 110_540, lng: p.lng })

  it('quedarse en el tránsito a una cuadra de un cliente que viene después no es visitarlo', () => {
    // Plan: A (orden 1) y después B. Yendo a A pasa por la cuadra de B y queda 90 s parado a 70 m.
    const v = new Viaje(T(600), DEP)
    v.ir(alNorte(B, 70)).quieto(1.5).ir(A).quieto(15).ir(B).quieto(20).ir(C)
    const r = analizarRecorrido(entrada(v.puntos))
    const b = r.visitas.find((x) => x.paradaId === 2)!
    const a = r.visitas.find((x) => x.paradaId === 1)!
    expect(b.llegada).toBeGreaterThan(a.salida!)
    expect(b.minutos).toBeGreaterThan(19)
    expect(r.fueraDeSecuencia).toEqual([])
    // Mientras atiende A, B todavía no figura visitada.
    const enA = v.puntos.findIndex((p) => p.ts > a.llegada + 5 * 60_000)
    const mitad = analizarRecorrido(entrada(v.puntos.slice(0, enA)))
    expect(mitad.visitas.map((x) => x.paradaId)).toEqual([1])
    expect(mitad.paradaActualId).toBe(1)
  })

  it('un embotellamiento largo cerca de B no le gana a la visita de verdad (ni la saca de secuencia)', () => {
    const v = new Viaje(T(600), DEP)
    v.ir(alNorte(B, 70)).quieto(4).ir(A).quieto(15).ir(B).quieto(20).ir(C)
    const r = analizarRecorrido(entrada(v.puntos))
    const b = r.visitas.find((x) => x.paradaId === 2)!
    expect(b.minutos).toBeGreaterThan(19)
    expect(r.fueraDeSecuencia).toEqual([])
    // Y si el chofer marcó la llegada en el embotellamiento, manda lo que marcó.
    const marco = analizarRecorrido(entrada(v.puntos, { paradas: [parada(1, A, 1, 1), parada(2, B, 1, 2, { llegadaBoton: v.puntos.find((p) => p.velocidad === 0)!.ts }), parada(3, C, 2, 1)] }))
    expect(marco.visitas.find((x) => x.paradaId === 2)!.minutos).toBeLessThan(5)
  })

  it('un punto con ruido fuera de la geocerca no corta la visita', () => {
    // Estaciona a 85 m de A 20 minutos; a los 3 minutos un punto con precisión 15 cae a 106 m.
    const lugar = alNorte(A, 85)
    const v = new Viaje(T(600), DEP).ir(lugar).quieto(3)
    v.t += 4000
    v.puntos.push({ ts: v.t, ...alNorte(A, 106), velocidad: 0, precision: 15 })
    v.quieto(17).ir(B)
    const r = analizarRecorrido(entrada(v.puntos))
    const a = r.visitas.find((x) => x.paradaId === 1)!
    expect(a.minutos).toBeGreaterThan(19.5)
    // A los 10 minutos, todavía en A: la visita sigue abierta y está en el cliente.
    const ahora = a.llegada + 10 * 60_000
    const enCurso = analizarRecorrido(entrada(v.puntos.filter((p) => p.ts <= ahora), { ahora }))
    expect(enCurso.visitas.find((x) => x.paradaId === 1)!.salida).toBeNull()
    expect(enCurso.estado).toBe('en_cliente')
    expect(enCurso.paradaActualId).toBe(1)
    expect(enCurso.paradaActualDesde).toBe(a.llegada)
  })

  it('un semáforo a una cuadra de un cliente que viene después no se anuncia como "llegó a" mientras dura', () => {
    // Yendo a A (la que le toca), 75 s parado a 70 m de B.
    const v = new Viaje(T(600), DEP).ir(alNorte(B, 70)).quieto(1.25)
    const r = analizarRecorrido(entrada(v.puntos))
    expect(r.estado).not.toBe('en_cliente')
    expect(r.paradaActualId).toBeNull()
    expect(r.visitas).toEqual([])
    expect(r.hitos.some((h) => h.clave === 'parada:2:llegada')).toBe(false)
    // En la que le toca, al minuto ya está en el cliente.
    const enA = analizarRecorrido(entrada(new Viaje(T(600), DEP).ir(A).quieto(1.25).puntos))
    expect(enA.estado).toBe('en_cliente')
    expect(enA.paradaActualId).toBe(1)
    expect(enA.hitos.some((h) => h.clave === 'parada:1:llegada')).toBe(true)
    // Y si el chofer marcó "Llegué" en B, también (manda lo que marcó).
    const marco = analizarRecorrido(entrada(v.puntos, { paradas: [parada(1, A, 1, 1), parada(2, B, 1, 2, { llegadaBoton: v.t - 30_000 }), parada(3, C, 2, 1)] }))
    expect(marco.paradaActualId).toBe(2)
  })

  it('un cliente a 320 m del depósito: la histéresis del depósito no se traga la visita', () => {
    const cerca = alNorte(DEP, 320)
    const paradas = [parada(1, cerca, 1, 1), parada(2, B, 1, 2), parada(3, C, 2, 1)]
    const v = new Viaje(T(415), DEP).quieto(45).ir(cerca, 20).quieto(15).ir(B).quieto(10)
    const r = analizarRecorrido(entrada(v.puntos, { paradas }))
    const a = r.visitas.find((x) => x.paradaId === 1)
    expect(a?.minutos).toBeGreaterThan(14.5)
    expect(r.vueltas[0].cargaMin).toBeLessThan(47)
    expect(r.visitas.map((x) => x.paradaId)).toEqual([1, 2])
  })

  it('salir un momento de la geocerca y volver es la misma visita', () => {
    // Da la vuelta a la manzana (≈ 250 m afuera, menos de 2 minutos) y vuelve a A.
    const v = new Viaje(T(600), DEP).ir(A).quieto(5).ir(alNorte(A, 250), 20).ir(A, 20).quieto(10).ir(B)
    const r = analizarRecorrido(entrada(v.puntos))
    const a = r.visitas.find((x) => x.paradaId === 1)!
    expect(a.minutos).toBeGreaterThan(15)
    expect(r.hitos.filter((h) => h.clave === 'parada:1:salida')).toHaveLength(1)
  })
})

describe('dos celulares en la misma jornada', () => {
  // El celular "a" va en el camión; el "b" quedó en el depósito con la app andando (un punto cada 30 s).
  const camion = new Viaje(T(420), DEP).quieto(45).ir(A).quieto(10).ir(B).quieto(2).saltar(3).quieto(10)
  const enCamion = camion.puntos.map((p) => ({ ...p, dispositivo: 'a' }))
  const olvidado: PuntoGps[] = []
  for (let ts = T(421); ts <= camion.t; ts += 30_000) olvidado.push({ ts, lat: DEP.lat + 0.00005, lng: DEP.lng, velocidad: 0, precision: 12, dispositivo: 'b' })
  const ahora = camion.t + 1000

  it('el que quedó en el depósito no le gana la traza al del camión (ni con un hueco de 3 minutos)', () => {
    const solo = analizarRecorrido(entrada(enCamion, { ahora }))
    const r = analizarRecorrido(entrada([...enCamion, ...olvidado], { ahora }))
    expect(r.dispositivo).toBe('a')
    expect(r.estado).toBe('en_cliente')
    expect(r.paradaActualId).toBe(2)
    expect(r.vueltas.map((v) => v.numero)).toEqual([1])
    expect(r.hitos.some((h) => h.tipo === 'regreso_deposito')).toBe(false)
    expect(r.visitas.map((v) => [v.paradaId, v.llegada, v.salida])).toEqual(solo.visitas.map((v) => [v.paradaId, v.llegada, v.salida]))
    expect(r.metros).toBe(solo.metros)
    expect(r.ultimaPosicion?.dispositivo).toBe('a')
  })

  it('la batería y el GPS salen de los latidos del celular que se sigue', () => {
    const latidos: LatidoGps[] = []
    for (let ts = T(425); ts < camion.t; ts += 60_000) {
      latidos.push({ ts, gps: true, primerPlano: false, bateria: 85, red: '4g', app: 'android', dispositivo: 'a' })
      latidos.push({ ts: ts + 30_000, gps: false, primerPlano: false, bateria: 15, red: 'wifi', app: 'android', dispositivo: 'b' })
    }
    const r = analizarRecorrido(entrada([...enCamion, ...olvidado], { ahora, latidos }))
    expect(r.ultimoLatido?.bateria).toBe(85)
    // El hueco de 3 minutos del celular del camión no es "GPS apagado" por el latido del otro.
    expect(r.hitos.some((h) => h.tipo === 'gps_apagado')).toBe(false)
  })

  /** El celular olvidado en el depósito (un punto cada 30 s) desde `desde` hasta `hasta`. */
  const enElDeposito = (desde: number, hasta: number, id = 'b') => {
    const ps: PuntoGps[] = []
    for (let ts = desde; ts <= hasta; ts += 30_000) ps.push({ ts, lat: DEP.lat + 0.00005, lng: DEP.lng, velocidad: 0, precision: 12, dispositivo: id })
    return ps
  }

  it('un punto con ruido del olvidado mientras el camión está parado en un cliente no cambia la traza', () => {
    // El camión pasa 40 min en A; a los 20, el del depósito manda UN punto a 250 m (precisión 30).
    const v = new Viaje(T(420), DEP).quieto(45).ir(A).quieto(40)
    const a = v.puntos.map((p) => ({ ...p, dispositivo: 'a' }))
    const b = enElDeposito(T(421), v.t)
    const llegoA = a.find((p) => p.ts > T(470) && dist(p, A) < 20)!.ts
    const i = b.findIndex((p) => p.ts > llegoA + 20 * 60_000)
    b[i] = { ...b[i], lat: DEP.lat + 250 / 110_540, precision: 30 }
    const r = analizarRecorrido(entrada([...a, ...b], { ahora: v.t + 1000 }))
    expect(r.dispositivo).toBe('a')
    expect(r.estado).toBe('en_cliente')
    expect(r.paradaActualId).toBe(1)
    expect(r.visitas.map((x) => x.paradaId)).toEqual([1])
    expect(r.ultimaPosicion?.dispositivo).toBe('a')
    // Tampoco si alguien se lleva el olvidado caminando 1,5 km mientras el camión sigue en A.
    const caminata = new Viaje(llegoA + 10 * 60_000, DEP).ir({ lat: DEP.lat - 1500 / 110_540, lng: DEP.lng }, 5, 15).puntos.map((p) => ({ ...p, dispositivo: 'b' }))
    const llevado = [...b.filter((p) => p.ts < caminata[0].ts), ...caminata]
    const r2 = analizarRecorrido(entrada([...a, ...llevado], { ahora: v.t + 1000 }))
    expect(r2.dispositivo).toBe('a')
    expect(r2.paradaActualId).toBe(1)
  })

  it('dos celulares en el camión (chofer y acompañante): se sigue siempre al mismo', () => {
    const v = new Viaje(T(420), DEP).quieto(45, 8).ir(A).quieto(10, 10).ir(B).quieto(6, 10).ir(DEP, 40).quieto(20, 8).ir(C, 40).quieto(5, 10)
    const a = v.puntos.map((p) => ({ ...p, dispositivo: 'a' }))
    // El otro, 2 s después y unos metros al costado, con su propio ruido.
    const c = v.puntos.map((p, k) => ({ ...p, ts: p.ts + 2000, lng: p.lng + (k % 3) * 0.00008, dispositivo: 'c' }))
    const todos = [...a, ...c]
    const elegidos = new Set<string | null>()
    for (let t = T(430); t <= v.t; t += 5 * 60_000) elegidos.add(trazaUnica(todos.filter((p) => p.ts <= t), []).dispositivo)
    expect([...elegidos]).toEqual(['a'])
  })

  it('a la mañana los dos en el depósito: sigue al que sale; y el que quedó en la casa no le gana', () => {
    // El olvidado empezó a mandar antes que el del camión.
    const v = new Viaje(T(420), DEP).quieto(45).ir(A).quieto(10).ir(B).quieto(6)
    const a = v.puntos.map((p) => ({ ...p, dispositivo: 'a' }))
    const solo = analizarRecorrido(entrada(a))
    const r = analizarRecorrido(entrada([...a, ...enElDeposito(T(410), v.t)], { ahora: v.t + 1000 }))
    expect(r.dispositivo).toBe('a')
    expect(r.visitas.map((x) => [x.paradaId, x.llegada])).toEqual(solo.visitas.map((x) => [x.paradaId, x.llegada]))
    // Uno que quedó prendido en la casa (a 8 km, desde las 6:30) y nunca se movió.
    const casa: PuntoGps[] = []
    for (let ts = T(390); ts <= v.t; ts += 30_000) casa.push({ ts, lat: -34.6, lng: -58.5, velocidad: 0, precision: 15, dispositivo: 'h' })
    const r2 = analizarRecorrido(entrada([...a, ...casa], { ahora: v.t + 1000 }))
    expect(r2.dispositivo).toBe('a')
    expect(r2.visitas.map((x) => x.paradaId)).toEqual([1, 2])
  })

  it('si cambió de celular parado en un cliente, sigue con el nuevo', () => {
    // El viejo ("a") dejó de mandar en B; el nuevo ("c") arranca ahí mismo y todavía no se movió.
    const nuevo: PuntoGps[] = []
    for (let ts = camion.t + 60_000; ts <= camion.t + 10 * 60_000; ts += 30_000) nuevo.push({ ts, lat: B.lat, lng: B.lng, velocidad: 0, precision: 10, dispositivo: 'c' })
    const r = analizarRecorrido(entrada([...enCamion, ...nuevo], { ahora: camion.t + 10 * 60_000 + 1000 }))
    expect(r.dispositivo).toBe('c')
    expect(r.estado).toBe('en_cliente')
    // Lo de la mañana (del celular viejo) sigue estando.
    expect(r.visitas.map((v) => v.paradaId)).toEqual([1, 2])
  })
})

describe('desvío de la ruta planificada', () => {
  const oeste = { lat: -34.6, lng: -58.5 }
  const este = { lat: -34.6, lng: -58.4 }
  const plan: [number, number][][] = [[[oeste.lng, oeste.lat], [este.lng, este.lat]]]
  const conDesvio = (metros: number, minutosAfuera: number) => {
    const v = new Viaje(T(500), oeste)
    v.ir({ lat: -34.6, lng: -58.48 }, 40)
    const norte = -34.6 + metros / 110_540
    v.ir({ lat: norte, lng: -58.48 }, 40)
    // Afuera a 40 km/h: tantos minutos como pida.
    const km = (40 * minutosAfuera) / 60
    v.ir({ lat: norte, lng: -58.48 + km / 92 }, 40)
    v.ir({ lat: -34.6, lng: -58.48 + km / 92 }, 40)
    v.ir(este, 40)
    return analizarRecorrido(entrada(v.puntos, { planGeometria: plan, deposito: null, paradas: [] }))
  }

  it('800 m afuera durante 3 minutos es un desvío', () => {
    const d = conDesvio(800, 3).hitos.filter((h) => h.tipo === 'desvio')
    expect(d).toHaveLength(1)
    expect(d[0].datos.metrosMax as number).toBeGreaterThan(700)
  })
  it('300 m afuera no, y 800 m por un minuto tampoco', () => {
    expect(conDesvio(300, 3).hitos.filter((h) => h.tipo === 'desvio')).toHaveLength(0)
    expect(conDesvio(800, 0.6).hitos.filter((h) => h.tipo === 'desvio')).toHaveLength(0)
  })
})

describe('sin señal, GPS apagado y app cerrada', () => {
  const v = new Viaje(T(480), A)
  v.ir(B, 20)
  const atrasados = new Viaje(v.t, B).ir(C, 20).puntos
  // Estos llegaron todos juntos 2 minutos después del último (estaba sin señal): se reprocesan igual.
  const llegaron = atrasados.at(-1)!.ts + 120_000
  for (const p of atrasados) p.recibido = llegaron
  const despues = new Viaje(atrasados.at(-1)!.ts, C)
  despues.saltar(10).ir(B, 20)
  const corte = despues.t
  despues.saltar(10).ir(A, 20)
  const puntos = [...v.puntos, ...atrasados, ...despues.puntos]
  const latidos: LatidoGps[] = [
    { ts: corte + 3 * 60_000, gps: false, primerPlano: true, bateria: 50, red: '4g', app: 'android' },
    { ts: corte + 6 * 60_000, gps: false, primerPlano: true, bateria: 49, red: '4g', app: 'android' },
  ]
  const r = analizarRecorrido(entrada(puntos, { latidos, deposito: null }))

  it('los puntos que llegaron tarde se marcan como sin señal (pero el recorrido está completo)', () => {
    const s = r.hitos.filter((h) => h.tipo === 'sin_senal' && h.datos.recuperado)
    expect(s).toHaveLength(1)
    expect(s[0].datos.puntos).toBe(atrasados.length)
    expect(r.segmentos.filter((x) => x.desde >= atrasados[0].ts && x.hasta <= atrasados.at(-1)!.ts).every((x) => x.estado === 'manejando')).toBe(true)
  })

  it('un hueco sin latidos es app cerrada; con latidos de GPS apagado, GPS apagado', () => {
    expect(r.hitos.filter((h) => h.tipo === 'app_cerrada')).toHaveLength(1)
    expect(r.hitos.filter((h) => h.tipo === 'gps_apagado')).toHaveLength(1)
    expect(r.segmentos.map((s) => s.estado)).toEqual(expect.arrayContaining(['app_cerrada', 'gps_apagado']))
  })

  it('ahora: sin datos hace rato es sin señal; si el latido dice GPS apagado, GPS apagado', () => {
    const ahora = puntos.at(-1)!.ts + 5 * 60_000
    expect(analizarRecorrido(entrada(puntos, { ahora, deposito: null })).estado).toBe('sin_senal')
    const conLatido = analizarRecorrido(entrada(puntos, { ahora, deposito: null, latidos: [{ ts: ahora - 30_000, gps: false, primerPlano: true, bateria: 40, red: '4g', app: 'android' }] }))
    expect(conLatido.estado).toBe('gps_apagado')
  })

  it('vuelve a prender el GPS: hasta que llega el primer punto sigue siendo "GPS apagado" (no un "sin señal" de unos segundos)', () => {
    const ultimo = puntos.at(-1)!.ts
    const lat = (s: number, gps: boolean): LatidoGps => ({ ts: ultimo + s * 1000, gps, primerPlano: true, bateria: 40, red: '4g', app: 'android' })
    // Apaga el GPS después del último punto y a los 3 min lo prende: el latido llega antes que el primer punto.
    const latidos = [lat(5, false), lat(65, false), lat(125, false), lat(185, true)]
    const recien = analizarRecorrido(entrada(puntos, { ahora: ultimo + 187_000, deposito: null, latidos }))
    expect(recien.estado).toBe('gps_apagado')
    expect(recien.hitos.find((h) => h.clave === `hueco:${ultimo}`)?.tipo).toBe('gps_apagado')
    // Si con el GPS prendido sigue sin conseguir posición un buen rato, ahí sí es sin señal.
    expect(analizarRecorrido(entrada(puntos, { ahora: ultimo + 275_000, deposito: null, latidos })).estado).toBe('sin_senal')
  })

  it('bajo techo con fijos imprecisos y el latido diciendo GPS prendido: sigue en el cliente, no "GPS apagado"', () => {
    // Llega a A y entra a una playa techada: un punto cada 30 s con precisión 80 m y latidos con GPS prendido.
    const v = new Viaje(T(600), DEP).ir(A).quieto(2)
    const llegoA = v.t
    const lat: LatidoGps[] = []
    for (let k = 1; k <= 20; k++) {
      v.puntos.push({ ts: llegoA + k * 30_000, lat: A.lat + 0.0005, lng: A.lng, velocidad: 0, precision: 80 })
      if (k % 2 === 0) lat.push({ ts: llegoA + k * 30_000 + 1000, gps: true, primerPlano: false, bateria: 70, red: '4g', app: 'android' })
    }
    const ahora = llegoA + 10 * 60_000 + 2000
    const r = analizarRecorrido(entrada(v.puntos, { latidos: lat, ahora }))
    expect(r.estado).toBe('en_cliente')
    expect(r.paradaActualId).toBe(1)
    expect(r.hitos.some((h) => h.tipo === 'gps_apagado')).toBe(false)
    // Y si directamente no consigue posición pero el latido dice GPS prendido: sin señal (no "GPS
    // apagado"), y para la ETA sigue en A.
    const sinFijos = analizarRecorrido(entrada(v.puntos.filter((p) => p.precision !== 80), { latidos: lat, ahora }))
    expect(sinFijos.estado).toBe('sin_senal')
    expect(sinFijos.paradaActualId).toBe(1)
    expect(sinFijos.hitos.some((h) => h.tipo === 'gps_apagado')).toBe(false)
  })

  it('reprocesar con los puntos en otro orden da lo mismo', () => {
    const mezclados = [...puntos].reverse()
    const r2 = analizarRecorrido(entrada(mezclados, { latidos, deposito: null }))
    expect(r2.hitos.map((h) => h.clave)).toEqual(r.hitos.map((h) => h.clave))
    expect(r2.metros).toBe(r.metros)
  })
})

describe('recorrido', () => {
  it('km sin el ruido de estar quieto ni los saltos del GPS', () => {
    const v = new Viaje(T(480), A)
    v.quieto(30, 15)
    v.puntos.push({ ts: v.t + 2000, lat: A.lat + 0.02, lng: A.lng, velocidad: 0, precision: 15 })
    v.t += 4000
    v.ir({ lat: A.lat, lng: A.lng + 5000 / 91_700 }, 40)
    const { metros } = kmLimpios(v.puntos)
    expect(metros).toBeGreaterThan(4800)
    expect(metros).toBeLessThan(5300)
  })

  it('exceso de velocidad sostenido', () => {
    const v = new Viaje(T(480), A).ir(B, 50).ir(C, 110).ir(A, 50)
    const r = analizarRecorrido(entrada(v.puntos, { deposito: null }))
    const ex = r.hitos.filter((h) => h.tipo === 'exceso_velocidad')
    expect(ex).toHaveLength(1)
    expect(ex[0].datos.maxKmh).toBe(110)
    expect(r.velMaxKmh).toBe(110)
  })

  it('entrega fuera de secuencia (B antes que A)', () => {
    const v = new Viaje(T(480), DEP).ir(B).quieto(5).ir(A).quieto(5)
    const r = analizarRecorrido(entrada(v.puntos))
    expect(r.fueraDeSecuencia).toEqual([2])
  })
})

describe('lo que falta para la ETA en vivo (depósito y carga entre vueltas)', () => {
  // A y B en la vuelta 1 (50 bultos cada una), C en la vuelta 2 (150 bultos). Carga: 45 min + 0,32 por bulto.
  const conAtencion = (p: ParadaSeguimiento, bultos: number) => ({ ...p, atencionMin: 10, ventanas: [], bultos })
  const paradasEta = (estados: Record<number, string> = {}) => [
    conAtencion(parada(1, A, 1, 1, { estado: estados[1] ?? 'pendiente', etaLlegada: 500 }), 50),
    conAtencion(parada(2, B, 1, 2, { estado: estados[2] ?? 'pendiente', etaLlegada: 530 }), 50),
    conAtencion(parada(3, C, 2, 1, { estado: estados[3] ?? 'pendiente', etaLlegada: 650 }), 150),
  ]
  const faltan = (puntos: PuntoGps[], estados: Record<number, string> = {}, ahora = puntos.at(-1)!.ts + 1000) => {
    const paradas = paradasEta(estados)
    const r = analizarRecorrido(entrada(puntos, { paradas, ahora }))
    return pendientesEta({ paradas, analisis: r, deposito: DEP, finModo: 'ultima_entrega', cargaMin: 45, cargaMinPorBulto: 0.32, citacion: T(420), ahora })
  }
  const resumen = (n: NodoEta) => (n.tipo === 'parada' ? n.id : `d${Math.round(n.cargaMin)}`)

  it('cerró la vuelta 1 y vuelve al depósito: antes de C, el regreso y la carga de la vuelta 2 (con sus bultos)', () => {
    const v = new Viaje(T(415), DEP).quieto(45).ir(A).quieto(10).ir(B).quieto(6).ir({ lat: -34.66, lng: -58.41 })
    const { nodos, coords } = faltan(v.puntos, { 1: 'entregada', 2: 'entregada' })
    expect(nodos.map(resumen)).toEqual(['d93', 3])
    expect(coords[0]).toEqual(DEP)
    // Con el mismo recorrido sin botones (sólo el GPS), igual.
    expect(faltan(v.puntos).nodos.map(resumen)).toEqual(['d93', 3])
  })

  it('en el depósito cargando: le falta lo que queda de la carga', () => {
    // Llegó 7:05; a las 7:15 lleva 10 min de los 77 de la vuelta 1 (45 + 0,32 × 100).
    const v = new Viaje(T(425), DEP).quieto(10)
    const { nodos } = faltan(v.puntos, {}, T(435))
    expect(nodos.map(resumen)).toEqual(['d67', 1, 2, 'd93', 3])
    // Llegó temprano (6:40): la carga se cuenta desde la citación.
    expect(faltan(new Viaje(T(400), DEP).quieto(35).puntos, {}, T(435)).nodos.map(resumen)).toEqual(['d62', 1, 2, 'd93', 3])
  })

  it('prendió la app adentro del depósito después de la citación: la carga se cuenta desde la citación (no hay atraso inventado)', () => {
    // Citación 7:00; el GPS arranca en el depósito a las 7:40 y son las 7:45. No se sabe cuándo llegó:
    // de los 77 min de carga le quedan 32 (desde la citación), no 72 (desde el primer punto).
    const tarde = new Viaje(T(460), DEP).quieto(5)
    expect(faltan(tarde.puntos, {}, T(465)).nodos.map(resumen)).toEqual(['d32', 1, 2, 'd93', 3])
    // Pasada la carga entera desde la citación, sale ya: el atraso es el de verdad y crece si no sale.
    expect(faltan(new Viaje(T(520), DEP).quieto(5).puntos, {}, T(525)).nodos.map(resumen)).toEqual(['d0', 1, 2, 'd93', 3])
    // Si el GPS lo vio llegar (antes de la citación), como siempre: desde la citación, lo que quede.
    expect(faltan(new Viaje(T(415), DEP).quieto(20).puntos, {}, T(435)).nodos.map(resumen)).toEqual(['d62', 1, 2, 'd93', 3])
  })

  it('ya cargó la vuelta 2 y salió: no vuelve a sumar el depósito', () => {
    const v = new Viaje(T(415), DEP).quieto(45).ir(A).quieto(10).ir(B).quieto(6).ir(DEP).quieto(90).ir({ lat: -34.66, lng: -58.41 })
    expect(faltan(v.puntos, { 1: 'entregada', 2: 'entregada' }).nodos.map(resumen)).toEqual([3])
    // Y la primera vuelta, después de salir, tampoco.
    const w = new Viaje(T(415), DEP).quieto(45).ir({ lat: -34.66, lng: -58.42 })
    expect(faltan(w.puntos).nodos.map(resumen)).toEqual([1, 2, 'd93', 3])
  })

  it('pasar por al lado de un cliente que viene después no lo saca de lo que falta', () => {
    // Yendo a A queda 4 min en un embotellamiento a 70 m de B; ahora está atendiendo A.
    const v = new Viaje(T(415), DEP).quieto(45).ir({ lat: B.lat + 70 / 110_540, lng: B.lng }).quieto(4).ir(A).quieto(5)
    const { nodos, enCliente } = faltan(v.puntos)
    expect(nodos.map(resumen)).toEqual([1, 2, 'd93', 3])
    expect(enCliente).not.toBeNull()
  })

  describe('con una parada de la vuelta siguiente ya cerrada', () => {
    // D (100 bultos) es de la vuelta 2, después de C: la carga de la vuelta 2 es 45 + 0,32 × 250 = 125.
    const D: LL = { lat: -34.634, lng: -58.38 }
    const conD = (estados: Record<number, string>) => [...paradasEta(estados), conAtencion(parada(4, D, 2, 2, { estado: estados[4] ?? 'pendiente', etaLlegada: 680 }), 100)]
    const faltanConD = (puntos: PuntoGps[], estados: Record<number, string>, ahora = puntos.at(-1)!.ts + 1000) => {
      const paradas = conD(estados)
      const r = analizarRecorrido(entrada(puntos, { paradas, ahora }))
      return pendientesEta({ paradas, analisis: r, deposito: DEP, finModo: 'ultima_entrega', cargaMin: 45, cargaMinPorBulto: 0.32, citacion: T(420), ahora })
    }

    it('cerró la vuelta 1 y vuelve: el regreso y la carga siguen estando aunque D se haya cancelado', () => {
      const v = new Viaje(T(415), DEP).quieto(45).ir(A).quieto(10).ir(B).quieto(6).ir({ lat: -34.66, lng: -58.41 })
      expect(faltanConD(v.puntos, { 1: 'entregada', 2: 'entregada' }).nodos.map(resumen)).toEqual(['d125', 3, 4])
      expect(faltanConD(v.puntos, { 1: 'entregada', 2: 'entregada', 4: 'no_entregada' }).nodos.map(resumen)).toEqual(['d125', 3])
    })

    it('una visita larga del GPS al pasar por D durante la vuelta 1 tampoco saltea el depósito', () => {
      // Yendo de A a B queda 8 min parado en la puerta de D (cuenta como hecha por el GPS).
      const v = new Viaje(T(415), DEP).quieto(45).ir(A).quieto(10).ir(D).quieto(8).ir(B).quieto(6).ir({ lat: -34.66, lng: -58.41 })
      expect(faltanConD(v.puntos, { 1: 'entregada', 2: 'entregada' }).nodos.map(resumen)).toEqual(['d125', 3])
    })

    it('cargando la vuelta 1 en el depósito con D cancelada: le falta la carga', () => {
      const v = new Viaje(T(425), DEP).quieto(10)
      expect(faltanConD(v.puntos, { 4: 'no_entregada' }, T(435)).nodos.map(resumen)).toEqual(['d67', 1, 2, 'd125', 3])
    })
  })

  it('antes de la citación, la carga se cuenta desde la citación y no desde ahora', () => {
    // Llegó 6:40; son las 6:50. Sale 7:00 + 77 = 8:17 y llega a A (10 min) a las 8:27.
    const v = new Viaje(T(400), DEP).quieto(10)
    const ahora = T(410)
    const { nodos, enCliente } = faltan(v.puntos, {}, ahora)
    expect(nodos[0]).toEqual({ tipo: 'deposito', cargaMin: 77, desde: T(420) })
    const eta = calcularEtaVivo({ ahora, fecha: FECHA, inicioMin: 420, pagasMin: 480, redondeo: { tipo: 'exacto' }, costoHoraExtra: 60_000, trafico: [], nodos, segundos: [0, 600, 600, 600, 600], enCliente, finModo: 'ultima_entrega' })
    expect(Math.round((eta.paradas[0].llegada - T(0)) / 60_000)).toBe(507)
    // Ya cargando (7:15): lo que queda de los 77, sin esperar.
    const cargando = faltan(new Viaje(T(400), DEP).quieto(35).puntos, {}, T(435)).nodos
    const eta2 = calcularEtaVivo({ ahora: T(435), fecha: FECHA, inicioMin: 420, pagasMin: 480, redondeo: { tipo: 'exacto' }, costoHoraExtra: 60_000, trafico: [], nodos: cargando, segundos: [0, 600, 600, 600, 600], enCliente: null, finModo: 'ultima_entrega' })
    expect(Math.round((eta2.paradas[0].llegada - T(0)) / 60_000)).toBe(507)
    // Prendió la app en camino (6:45, a 2 km del depósito): va, y carga desde la citación.
    const enCamino = new Viaje(T(405), { lat: -34.69, lng: -58.42 }).ir({ lat: -34.68, lng: -58.42 })
    expect(faltan(enCamino.puntos).nodos.map(resumen)).toEqual(['d77', 1, 2, 'd93', 3])
  })

  it('la ETA de C suma el regreso, la carga y el manejo', () => {
    const v = new Viaje(T(415), DEP).quieto(45).ir(A).quieto(10).ir(B).quieto(6)
    const ahora = v.t + 1000
    const { nodos } = faltan(v.puntos, { 1: 'entregada', 2: 'entregada' }, ahora)
    const eta = calcularEtaVivo({ ahora, fecha: FECHA, inicioMin: 420, pagasMin: 480, redondeo: { tipo: 'exacto' }, costoHoraExtra: 60_000, trafico: [], nodos, segundos: [600, 900], enCliente: null, finModo: 'ultima_entrega' })
    // 10 min al depósito + 93 de carga + 15 a C.
    expect(Math.round((eta.paradas[0].llegada - ahora) / 60_000)).toBe(118)
  })
})

describe('ETA en vivo y tráfico', () => {
  it('suma manejo con el tráfico de la franja, espera la ventana y atiende', () => {
    const eta = calcularEtaVivo({
      ahora: T(600),
      fecha: FECHA,
      inicioMin: 420,
      pagasMin: 480,
      redondeo: { tipo: 'hora_cercana', toleranciaMin: 10 },
      costoHoraExtra: 60_000,
      trafico: [{ desde: 0, hasta: 1440, factor: 1.5 }],
      nodos: [
        { tipo: 'parada', id: 1, atencionMin: 10, ventanas: [], etaPlan: 600 },
        { tipo: 'parada', id: 2, atencionMin: 20, ventanas: [{ desde: 660, hasta: 720 }], etaPlan: 640 },
        { tipo: 'deposito', cargaMin: 30 },
        { tipo: 'parada', id: 3, atencionMin: 15, ventanas: [], etaPlan: null },
      ],
      segundos: [600, 600, 1200, 2400],
      enCliente: null,
      finModo: 'ultima_entrega',
    })
    expect(eta.paradas.map((p) => Math.round((p.llegada - T(0)) / 60_000))).toEqual([615, 640, 800])
    expect(eta.paradas[0].atrasoMin).toBe(15)
    // P2 llega 10:40 pero recibe desde las 11:00: sale 11:20. Vuelve (30) + carga (30) + manejo (60) → 13:20, atiende 15.
    expect(eta.finMin).toBe(815)
    expect(eta.extraMin).toBe(0)
  })

  it('factor sugerido por franja con la mediana de lo observado', () => {
    const f = factoresSugeridos(
      [
        { desde: 420, hasta: 600, factor: 1.45 },
        { desde: 600, hasta: 960, factor: 1.3 },
      ],
      [1.6, 1.7, 1.5, 1.8, 1.65, 1.2].map((x, i) => ({ salidaMin: 430 + i * 10, factorObservado: x })).concat([{ salidaMin: 700, factorObservado: 1.1 }]),
    )
    expect(f[0]).toMatchObject({ factorActual: 1.45, factorSugerido: 1.63, observaciones: 6 })
    expect(f[1]).toMatchObject({ factorSugerido: null, observaciones: 1 })
  })
})

describe('lo que parece y no es: pasar cerca del depósito, un corte de señal, el GPS apagado', () => {
  const alNorte = (p: LL, m: number): LL => ({ lat: p.lat + m / 110_540, lng: p.lng })
  const alEste = (p: LL, m: number): LL => ({ lat: p.lat, lng: p.lng + m / (111_320 * Math.cos((p.lat * Math.PI) / 180)) })
  const ahoraDe = (v: Viaje, ms = 1000) => v.t + ms

  it('salir y volver a pasar a 75 km/h a 200 m del depósito no es volver: ni "Cargando" ni la salida borrada', () => {
    // Carga, sale al norte, dobla y vuelve por la avenida que pasa a 200 m del depósito (en menos de 2 min).
    const v = new Viaje(T(415), DEP).quieto(45).ir(alNorte(DEP, 500), 40).ir(alEste(alNorte(DEP, 500), 200), 40).ir(alEste(DEP, 200), 75)
    const r = analizarRecorrido(entrada(v.puntos, { ahora: ahoraDe(v) }))
    expect(r.estado).toBe('manejando')
    expect(r.vueltas).toHaveLength(1)
    expect(r.vueltas[0].salida).not.toBeNull()
    expect(r.vueltas[0].cargaMin).toBeLessThan(47)
    // Y la ETA no vuelve a sumar la carga del plan: no hay depósito pendiente.
    const paradas = entrada([]).paradas.map((p) => ({ ...p, atencionMin: 10, ventanas: [], bultos: 10 }))
    expect(pendientesEta({ paradas, analisis: r, deposito: DEP, finModo: 'ultima_entrega', cargaMin: 45, cargaMinPorBulto: 0, citacion: T(420), ahora: ahoraDe(v) }).nodos[0]).toMatchObject({ tipo: 'parada', id: 1 })
  })

  it('a la mañana, en el depósito con un GPS que salta (sin velocidad del teléfono): está en el depósito (cargando), no "de paso"', () => {
    // Puntos cada 3 s que saltan ~20 m (≈ 24 km/h calculados): antes de irse, cerca del depósito es estar ahí.
    const puntos: PuntoGps[] = Array.from({ length: 200 }, (_, i) => {
      const p = i % 2 ? alEste(DEP, 20) : alNorte(DEP, 20)
      return { ts: T(415) + i * 3000, lat: p.lat, lng: p.lng, precision: 25 }
    })
    const r = analizarRecorrido(entrada(puntos, { ahora: puntos.at(-1)!.ts + 1000 }))
    expect(r.estado).toBe('en_deposito')
    expect(r.vueltas[0]).toMatchObject({ llegadaDeposito: puntos[0].ts, salida: null })
  })

  it('pasar despacio por al lado después de haber manejado de verdad tampoco (y la vuelta a la manzana sigue siendo la misma estadía)', () => {
    const v = new Viaje(T(415), DEP).quieto(45).ir(alNorte(DEP, 900), 50).ir(alNorte(DEP, 230), 50).ir(alNorte(DEP, 100), 12)
    const r = analizarRecorrido(entrada(v.puntos, { ahora: ahoraDe(v) }))
    expect(r.estado).toBe('manejando')
    expect(r.vueltas[0].salida).not.toBeNull()
    expect(r.vueltas[0].cargaMin).toBeLessThan(47)
  })

  it('un corte de señal andando no es una parada no planificada (ni mientras dura ni cuando llegan los puntos)', () => {
    const v = new Viaje(T(600), DEP).ir(A).quieto(5).ir(alEste(A, 900), 30)
    const durante = analizarRecorrido(entrada(v.puntos, { ahora: ahoraDe(v, 4 * 60_000) }))
    expect(durante.estado).toBe('sin_senal')
    expect(durante.hitos.some((h) => h.tipo === 'parada_no_planificada')).toBe(false)
    // Volvió la señal: los puntos del corte llegan juntos (siguió andando) y tampoco hay parada.
    const corte = new Viaje(v.t, alEste(A, 900)).ir(alEste(A, 2500), 30).puntos
    for (const p of corte) p.recibido = corte.at(-1)!.ts + 5000
    const despues = analizarRecorrido(entrada([...v.puntos, ...corte], { ahora: corte.at(-1)!.ts + 6000 }))
    expect(despues.hitos.some((h) => h.tipo === 'parada_no_planificada')).toBe(false)
    expect(despues.hitos.some((h) => h.tipo === 'sin_senal' && h.datos.recuperado)).toBe(true)
  })

  it('quieto de verdad antes del corte sí cuenta (lo que se sabe), pero no lo que se supone durante el corte', () => {
    const lugar = alEste(A, 900)
    const quietoLargo = new Viaje(T(600), DEP).ir(A).quieto(5).ir(lugar, 30).quieto(3.5)
    expect(analizarRecorrido(entrada(quietoLargo.puntos, { ahora: ahoraDe(quietoLargo, 4 * 60_000) })).hitos.some((h) => h.tipo === 'parada_no_planificada')).toBe(true)
    const quietoCorto = new Viaje(T(600), DEP).ir(A).quieto(5).ir(lugar, 30).quieto(1)
    expect(analizarRecorrido(entrada(quietoCorto.puntos, { ahora: ahoraDe(quietoCorto, 4 * 60_000) })).hitos.some((h) => h.tipo === 'parada_no_planificada')).toBe(false)
  })

  it('el GPS apagado se sabe con el primer latido que lo dice (no a los 2,5 min), también estando en un cliente', () => {
    const v = new Viaje(T(600), DEP).ir(A).quieto(3)
    const ultimo = v.t
    const latidos: LatidoGps[] = [{ ts: ultimo + 2000, gps: false, primerPlano: true, bateria: 60, red: '4g', app: 'android' }]
    const r = analizarRecorrido(entrada(v.puntos, { latidos, ahora: ultimo + 30_000 }))
    expect(r.estado).toBe('gps_apagado')
    expect(r.paradaActualId).toBe(1)
    const h = r.hitos.find((x) => x.tipo === 'gps_apagado')!
    expect(h).toMatchObject({ ts: ultimo, hasta: null })
    // Vuelve el GPS al minuto: el hito queda (con la misma clave, cerrado) y sigue en el cliente.
    const vuelve = new Viaje(ultimo + 60_000, A).quieto(2)
    const r2 = analizarRecorrido(entrada([...v.puntos, ...vuelve.puntos], { latidos, ahora: vuelve.t + 1000 }))
    expect(r2.hitos.find((x) => x.clave === h.clave)).toMatchObject({ tipo: 'gps_apagado', hasta: vuelve.puntos[0].ts })
    expect(r2.estado).toBe('en_cliente')
    // Un latido con el GPS prendido no adelanta nada: sigue en el cliente hasta los huecoSeg.
    const prendido = analizarRecorrido(entrada(v.puntos, { latidos: [{ ...latidos[0], gps: true }], ahora: ultimo + 30_000 }))
    expect(prendido.estado).toBe('en_cliente')
  })
})
