import { describe, expect, it } from 'vitest'
import { aprenderAtencion, calcularAlertas, metrosRecorridos, minutoDelPlan, proyectar, type DatosAlertas, type DatosProyeccion, type ParadaProyeccion, type ResumenLiviano } from './chofer'

const FECHA = '2026-10-01'
const t = (min: number) => new Date(Date.UTC(2026, 9, 1, 3, 0, 0) + min * 60_000)

const parada = (id: number, eta: number, extra: Partial<ParadaProyeccion> = {}): ParadaProyeccion => ({
  id,
  nombre: `P${id}`,
  vuelta: 1,
  orden: id,
  estado: 'pendiente',
  etaLlegada: eta,
  etaSalida: eta + 20,
  llegadaReal: null,
  salidaReal: null,
  lat: -34.6 - id * 0.01,
  lng: -58.4,
  ...extra,
})

const base = (extra: Partial<DatosProyeccion> = {}): DatosProyeccion => ({
  fecha: FECHA,
  estado: 'en_curso',
  inicioMin: 420,
  pagasMin: 480,
  redondeo: { tipo: 'hora_cercana', toleranciaMin: 10 },
  costoHoraExtra: 60_000,
  inicioReal: t(420),
  finReal: null,
  planFin: 860,
  paradas: [parada(1, 500), parada(2, 600), parada(3, 800)],
  ...extra,
})

describe('aprenderAtencion', () => {
  it('promedio móvil exponencial, descarta lo que no es creíble', () => {
    expect(aprenderAtencion(null, 18)).toBe(18)
    expect(aprenderAtencion(20, 30)).toBe(23)
    expect(aprenderAtencion(20, 0.3)).toBe(20)
    expect(aprenderAtencion(null, 400)).toBeNull()
  })
})

describe('proyectar', () => {
  it('a horario: sin atraso, fin del plan', () => {
    const p = proyectar(base(), t(480))
    expect(p.atrasoMin).toBe(0)
    expect(p.finProyectado).toBe(860)
    expect(p.pagoConsumidoMin).toBe(60)
    expect(p.extraPagaProyectadaMin).toBe(0)
    expect(p.proxima?.id).toBe(1)
  })

  it('pasó la ETA de la próxima y no llegó: va por lo menos ese atraso y se proyecta extra', () => {
    const p = proyectar(base(), t(530))
    expect(p.atrasoMin).toBe(30)
    expect(p.finProyectado).toBe(890)
    // 890 − 420 − 480 = −10: todavía no.
    expect(p.extraProyectadaMin).toBe(0)
    const p2 = proyectar(base(), t(560))
    expect(p2.atrasoMin).toBe(60)
    expect(p2.extraProyectadaMin).toBe(20)
    expect(p2.extraPagaProyectadaMin).toBe(60)
    expect(p2.costoExtraProyectado).toBe(60_000)
  })

  it('sale de la última cerrada: adelantado cuenta negativo', () => {
    const p = proyectar(base({ paradas: [parada(1, 500, { estado: 'entregada', llegadaReal: t(480), salidaReal: t(495) }), parada(2, 600), parada(3, 800)] }), t(500))
    expect(p.atrasoMin).toBe(-25)
    expect(p.finProyectado).toBe(835)
  })

  it('atendiendo: manda la llegada real', () => {
    const p = proyectar(base({ paradas: [parada(1, 500, { estado: 'en_destino', llegadaReal: t(540) }), parada(2, 600), parada(3, 800)] }), t(545))
    expect(p.atrasoMin).toBe(40)
  })

  it('terminada: el fin es el real', () => {
    const p = proyectar(base({ estado: 'terminada', finReal: t(950) }), t(1100))
    expect(p.finProyectado).toBe(950)
    expect(p.atrasoMin).toBe(90)
    expect(p.pagoConsumidoMin).toBe(530)
    expect(p.extraPagaProyectadaMin).toBe(60)
  })

  it('confirmada y no arrancó: todavía nada antes de la citación', () => {
    const p = proyectar(base({ estado: 'confirmada', inicioReal: null }), t(400))
    expect(p.atrasoMin).toBeNull()
    expect(p.pagoConsumidoMin).toBe(0)
  })
})

describe('calcularAlertas', () => {
  const alertas = (d: DatosProyeccion, ahora: Date, posiciones: { ts: number; lat: number; lng: number }[], contacto: Date | null = null) =>
    calcularAlertas({ ...d, jornadaId: 7, proyeccion: proyectar(d, ahora), posiciones, ultimoContacto: contacto, deposito: { lat: -34.67, lng: -58.42 } }, ahora)

  it('atraso de más de 20 minutos', () => {
    const r = alertas(base(), t(530), [{ ts: t(529).getTime(), lat: -34.5, lng: -58.3 }])
    expect(r.map((x) => x.tipo)).toEqual(['atraso'])
    expect(r[0]).toMatchObject({ clave: '7:atraso', nivel: 'atencion' })
  })

  it('sin señal hace más de 10 minutos', () => {
    const r = alertas(base(), t(470), [{ ts: t(455).getTime(), lat: -34.5, lng: -58.3 }])
    expect(r.map((x) => x.tipo)).toEqual(['sin_senal'])
    expect(r[0].texto).toBe('Sin señal hace 15 min')
  })

  it('detenido más de 15 minutos lejos de toda parada', () => {
    const quieto = Array.from({ length: 10 }, (_, i) => ({ ts: t(450 + i * 2).getTime(), lat: -34.5 + i * 0.00001, lng: -58.3 }))
    const r = alertas(base(), t(469), quieto)
    expect(r.map((x) => x.tipo)).toEqual(['detenido'])
    expect(r[0].texto).toContain('19 min')
  })

  it('quieto en una parada no es detenido', () => {
    const quieto = Array.from({ length: 10 }, (_, i) => ({ ts: t(450 + i * 2).getTime(), lat: -34.61, lng: -58.4 }))
    expect(alertas(base(), t(469), quieto)).toEqual([])
  })

  it('se proyecta extra y no arrancó', () => {
    const r = alertas(base(), t(560), [{ ts: t(559).getTime(), lat: -34.5, lng: -58.3 }])
    expect(r.map((x) => x.tipo).sort()).toEqual(['atraso', 'extra'])
    const r2 = alertas(base({ estado: 'confirmada', inicioReal: null }), t(470), [])
    expect(r2.map((x) => x.tipo)).toEqual(['sin_iniciar'])
  })
})

describe('utilidades', () => {
  it('minutoDelPlan cuenta desde la medianoche de Buenos Aires', () => {
    expect(minutoDelPlan(FECHA, t(435))).toBe(435)
    expect(minutoDelPlan(FECHA, t(1500))).toBe(1500)
  })

  it('metrosRecorridos ignora saltos imposibles e imprecisos', () => {
    const pos = [
      { ts: 0, lat: -34.6, lng: -58.4 },
      { ts: 60_000, lat: -34.601, lng: -58.4 },
      { ts: 61_000, lat: -34.8, lng: -58.4 },
      { ts: 120_000, lat: -34.602, lng: -58.4, precision: 500 },
      { ts: 180_000, lat: -34.603, lng: -58.4 },
    ]
    expect(Math.round(metrosRecorridos(pos))).toBe(334)
  })

  it('metrosRecorridos: dos teléfonos en la misma cabina (a 18 m) no suman el ida y vuelta entre ellos', () => {
    // 2 km en línea recta en 4 min (un punto cada 4 s), después 30 min quieto en una parada (cada 30 s); los puntos
    // del chofer y los del acompañante, corrido 18 m, intercalados.
    const pos: { ts: number; lat: number; lng: number; precision: number; velocidad: number }[] = []
    const grado = 1 / 111_320
    for (let i = 0; i <= 60; i++) {
      const lat = -34.6 - i * (2000 / 60) * grado
      pos.push({ ts: i * 4000, lat, lng: -58.4, precision: 8, velocidad: 8.3 })
      pos.push({ ts: i * 4000 + 1500, lat, lng: -58.4 + 18 * grado * 1.2, precision: 8, velocidad: 8.3 })
    }
    for (let i = 1; i <= 60; i++) {
      const lat = -34.6 - 2000 * grado
      pos.push({ ts: 240_000 + i * 30_000, lat, lng: -58.4, precision: 8, velocidad: 0 })
      pos.push({ ts: 240_000 + i * 30_000 + 1500, lat, lng: -58.4 + 18 * grado * 1.2, precision: 8, velocidad: 0 })
    }
    const metros = metrosRecorridos(pos)
    expect(metros).toBeGreaterThan(1900)
    expect(metros).toBeLessThan(2100)
  })
})

describe('calcularAlertas con el seguimiento por GPS', () => {
  const resumen = (extra: Partial<ResumenLiviano> = {}): ResumenLiviano => ({
    calculado: t(600).getTime(),
    estado: 'manejando',
    estadoDesde: t(590).getTime(),
    paradaActualId: null,
    ultimaPosicion: { ts: t(599).getTime(), lat: -34.5, lng: -58.3 },
    ultimaSenal: t(599).getTime(),
    ultimoLatido: null,
    velocidadKmh: 30,
    metros: 10_000,
    velMaxKmh: 60,
    velPromKmh: 25,
    citacion: { llegada: t(415).getTime(), puntualidadMin: -5 },
    vueltas: [{ numero: 1, llegadaDeposito: t(415).getTime(), salida: t(465).getTime(), regreso: null, cargaMin: 45 }],
    detenido: null,
    desvio: null,
    exceso: null,
    fueraDeSecuencia: [],
    noPlanificadas: 0,
    eta: null,
    ...extra,
  })
  const alertas = (d: DatosProyeccion, ahora: Date, s: ResumenLiviano, extra: Partial<DatosAlertas> = {}) =>
    calcularAlertas({ ...d, jornadaId: 7, proyeccion: proyectar(d, ahora), posiciones: [], ultimoContacto: null, deposito: { lat: -34.67, lng: -58.42 }, seguimiento: s, cargaMin: 45, ...extra }, ahora)

  it('si el GPS arrancó tarde no se sabe a qué hora llegó: no avisa "llegó tarde" ni "no se registró la llegada"', () => {
    const tarde = resumen({ estado: 'en_deposito', citacion: { llegada: t(495).getTime(), puntualidadMin: null, sinDato: true }, vueltas: [{ numero: 1, llegadaDeposito: t(495).getTime(), salida: null, regreso: null, cargaMin: 1 }] })
    expect(alertas(base(), t(496), tarde).map((x) => x.tipo)).not.toContain('tarde_citacion')
    const afuera = resumen({ estado: 'detenido', citacion: { llegada: null, puntualidadMin: null, sinDato: true }, vueltas: [] })
    expect(alertas(base(), t(496), afuera).map((x) => x.tipo)).not.toContain('tarde_citacion')
    // Con el dato, sí.
    const conDato = resumen({ estado: 'en_deposito', citacion: { llegada: t(470).getTime(), puntualidadMin: 50 }, vueltas: [{ numero: 1, llegadaDeposito: t(470).getTime(), salida: null, regreso: null, cargaMin: 10 }] })
    expect(alertas(base(), t(480), conDato).find((x) => x.tipo === 'tarde_citacion')?.nivel).toBe('grave')
  })

  it('tocó "Iniciar" tarde y el GPS todavía no mandó nada: no avisa "no se registró la llegada" hasta pasados unos minutos', () => {
    // Citado a las 7:00; tocó "Iniciar" a las 7:45 (cargando, se había olvidado). El primer punto tarda unos segundos.
    const sinPuntos = resumen({ estado: 'sin_datos', estadoDesde: null, ultimaPosicion: null, ultimaSenal: null, citacion: { llegada: null, puntualidadMin: null }, vueltas: [], eta: null })
    const d = base({ inicioReal: t(465) })
    expect(alertas(d, new Date(t(465).getTime() + 12_000), sinPuntos).map((x) => x.tipo)).not.toContain('tarde_citacion')
    // Cinco minutos después sigue sin saberse nada: ahí sí.
    expect(alertas(d, t(471), sinPuntos).find((x) => x.tipo === 'tarde_citacion')?.texto).toBe('Citado a las 7:00: no se registró la llegada al depósito')
  })

  it('sin ninguna posición (web sin permiso de ubicación): igual avisa atraso, extra y sin señal', () => {
    // A planificada 8:20 y sin llegar a las 12:00; el último contacto del teléfono fue a las 9:00.
    const sinGps = resumen({ estado: 'sin_datos', estadoDesde: null, ultimaPosicion: null, ultimaSenal: null, citacion: { llegada: null, puntualidadMin: null }, vueltas: [], eta: null })
    const r = alertas(base(), t(720), sinGps, { ultimoContacto: t(540) })
    const tipos = r.map((x) => x.tipo)
    expect(tipos).toEqual(expect.arrayContaining(['atraso', 'extra', 'sin_senal']))
    expect(r.find((x) => x.tipo === 'atraso')?.nivel).toBe('grave')
    expect(r.find((x) => x.tipo === 'sin_senal')?.texto).toBe('Sin señal hace 3 h')
  })

  it('el GPS apagado se avisa a los ~20 s: antes del primer minuto dice "hace menos de 1 min" (no "hace 0 min")', () => {
    const apagado = (seg: number) => alertas(base(), new Date(t(600).getTime() + seg * 1000), resumen({ estado: 'gps_apagado', estadoDesde: t(600).getTime() })).find((x) => x.tipo === 'gps_apagado')?.texto
    expect(apagado(20)).toBe('GPS apagado hace menos de 1 min')
    expect(apagado(59)).toBe('GPS apagado hace menos de 1 min')
    expect(apagado(60)).toBe('GPS apagado hace 1 min')
    expect(apagado(150)).toBe('GPS apagado hace 3 min')
  })

  it('entregó todo y no tocó "Terminé": sin ETA en vivo igual avisa la extra que se viene', () => {
    const cerradas = [1, 2, 3].map((id) => parada(id, 400 + id * 100, { estado: 'entregada', llegadaReal: t(800 + id), salidaReal: t(810 + id) }))
    const r = alertas(base({ paradas: cerradas }), t(960), resumen({ eta: null, ultimaPosicion: { ts: t(959).getTime(), lat: -34.5, lng: -58.3 }, ultimaSenal: t(959).getTime() }))
    expect(r.find((x) => x.tipo === 'extra')?.texto).toBe('Se proyecta 1 h de extra (fin 16:00)')
  })

  it('carga larga contra la carga planificada de esa vuelta (con sus bultos)', () => {
    // Vuelta 2 con 200 bultos: 45 + 0,32 × 200 = 109 min. A los 66 min va justo con el plan.
    const cargando = (min: number) => resumen({ estado: 'en_deposito', vueltas: [{ numero: 1, llegadaDeposito: t(415).getTime(), salida: t(465).getTime(), regreso: t(600).getTime(), cargaMin: 45 }, { numero: 2, llegadaDeposito: t(600).getTime(), salida: null, regreso: null, cargaMin: min }] })
    const cargasPlan = { 1: 45, 2: 109 }
    expect(alertas(base(), t(666), cargando(66), { cargasPlan }).map((x) => x.tipo)).not.toContain('carga_larga')
    const larga = alertas(base(), t(735), cargando(135), { cargasPlan }).find((x) => x.tipo === 'carga_larga')
    expect(larga?.texto).toBe('Carga de 2 h 15 min en la vuelta 2 (lo normal: 1 h 49 min)')
  })
})
