/**
 * El feed de alertas de En vivo: sobrevive a una recarga (se arma con lo que hay, no se acumula), una
 * alerta es una sola fila aunque cambie el número o el nivel, y lo que ya no aplica se va (una alerta
 * resuelta, pasado un rato; un hito que el servidor borró, al toque).
 */
import { describe, expect, it } from 'vitest'
import type { AlertaVivo, DetalleJornada, JornadaVivo } from '@shared/chofer'
import { conHito, sinHitos } from './datos'
import { armarFeed, conAlertaDelEvento, conAlertaEnJornada, conAlertasDelEstado, GRACIA_RESUELTA_MS, soloAlertas, type AlertasVivas } from './feed'

const T = (s: number) => new Date(Date.UTC(2026, 9, 6, 16, 0, s)).toISOString()
const ms = (s: number) => Date.parse(T(s))
const alerta = (texto: string, nivel: AlertaVivo['nivel'] = 'grave', tipo: AlertaVivo['tipo'] = 'atraso', desde: string | null = null): AlertaVivo => ({ clave: `7:${tipo}`, jornadaId: 7, tipo, nivel, texto, desde })
const jornada = (alertas: AlertaVivo[]) => ({ id: 7, alertas }) as unknown as JornadaVivo
type Hito = DetalleJornada['hitos'][number]
const hito = (clave: string, tipo: string, ts: number, hasta: number | null, datos: Record<string, unknown> = {}, paradaId: number | null = null): Hito =>
  ({ clave, tipo, ts: T(ts), hasta: hasta == null ? null : T(hasta), paradaId, vuelta: 1, lat: -34.6, lng: -58.4, datos, origen: 'auto' }) as Hito
const detalle = (hitos: Hito[], paradas: Partial<DetalleJornada['paradas'][number]>[] = []) => ({ id: 7, hitos, paradas: [{ id: 1, nombre: 'Kiosco Lola', estado: 'entregada' }, ...paradas] }) as unknown as DetalleJornada

describe('feed de alertas', () => {
  it('una alerta es UNA fila: la del SSE y la del estado, aunque cambie el número ("46", "45", "40") o el nivel', () => {
    let v: AlertasVivas = new Map()
    v = conAlertasDelEstado(v, [jornada([])], T(0), ms(1))
    // A las 16:00:05 llega por el SSE; el estado de las 16:00:00 todavía no la tenía: no la resuelve.
    v = conAlertaDelEvento(v, 7, { nivel: 'atencion', texto: 'Va 46 min atrasado', ts: T(5), clave: '7:atraso', tipo: 'atraso', desde: T(5) })
    v = conAlertasDelEstado(v, [jornada([])], T(0), ms(6))
    expect(armarFeed([], v)).toHaveLength(1)
    // Los estados siguientes cambian el número y después la agravan: sigue siendo la misma fila, al día.
    for (const [s, texto, nivel] of [
      [20, 'Va 45 min atrasado', 'atencion'],
      [40, 'Va 40 min atrasado', 'atencion'],
      [60, 'Va 47 min atrasado', 'grave'],
    ] as const)
      v = conAlertasDelEstado(v, [jornada([alerta(texto, nivel)])], T(s), ms(s))
    const feed = armarFeed([], v)
    expect(feed).toHaveLength(1)
    expect(feed[0]).toMatchObject({ texto: 'Va 47 min atrasado', nivel: 'grave', activa: true, ts: T(5) })
  })

  it('resuelta queda un rato apagada y después se va (no quedan alertas viejas que ya no aplican)', () => {
    let v = conAlertasDelEstado(new Map(), [jornada([alerta('Va 30 min atrasado')])], T(0), ms(0))
    v = conAlertasDelEstado(v, [jornada([])], T(20), ms(20))
    expect(armarFeed([], v)[0]).toMatchObject({ activa: false })
    v = conAlertasDelEstado(v, [jornada([])], T(40), ms(20) + GRACIA_RESUELTA_MS + 1000)
    expect(armarFeed([], v)).toHaveLength(0)
  })

  it('después de recargar se arma lo mismo: los hitos de alerta con su nivel (también sin señal), las llegadas y la no entrega', () => {
    const hitos = [
      hito('parada:1:llegada', 'llegada_parada', 10, 300, {}, 1),
      hito('desvio:100', 'desvio', 100, 400, { metrosMax: 1500, minutos: 5 }),
      hito('noplan:500', 'parada_no_planificada', 500, 900, { minutos: 6.5 }),
      hito('senal:1000', 'sin_senal', 1000, 1180, { recuperado: true, puntos: 47 }),
      hito('hueco:2000', 'sin_senal', 2000, null, { minutos: 3 }),
    ]
    const d = detalle(hitos, [{ id: 2, nombre: 'Almacén Pepe', estado: 'no_entregada', salidaReal: T(1500), motivo: 'cerrado' }])
    const estado = [jornada([alerta('Sin señal hace 3 min', 'atencion', 'sin_senal')])]
    // Antes: el estado de a poco y los hitos llegando por el SSE.
    let antes = conAlertasDelEstado(new Map(), estado, T(2100), ms(2100))
    let det = detalle([], d.paradas.slice(1))
    for (const h of hitos) det = conHito(det, { ...h, ts: Date.parse(h.ts), hasta: h.hasta ? Date.parse(h.hasta) : null } as never)
    antes = conAlertasDelEstado(antes, estado, T(2120), ms(2120))
    // Después de recargar: el detalle entero y el estado.
    const despues = conAlertasDelEstado(new Map(), estado, T(2120), ms(2120))
    expect(armarFeed([det], antes).map((a) => [a.clave, a.texto, a.nivel, a.activa])).toEqual(armarFeed([d], despues).map((a) => [a.clave, a.texto, a.nivel, a.activa]))

    const feed = armarFeed([d], despues)
    // El corte en curso y la alerta "sin señal" del camión son una sola fila.
    expect(feed.filter((a) => a.texto.startsWith('Sin señal'))).toHaveLength(1)
    expect(feed.find((a) => a.clave === 'hito:7:hueco:2000')).toMatchObject({ texto: 'Sin señal hace 3 min', nivel: 'atencion', activa: true })
    // "Sólo alertas" no dice "todo tranquilo": el corte (primero, sigue), la no entrega, la P, el desvío.
    expect(soloAlertas(feed).map((a) => a.clave)).toEqual(['hito:7:hueco:2000', 'noentrega:7:2', 'hito:7:senal:1000', 'hito:7:noplan:500', 'hito:7:desvio:100'])
    expect(feed.find((a) => a.clave === 'hito:7:desvio:100')).toMatchObject({ clase: 'alerta', nivel: 'atencion', activa: false, texto: 'Se desvió de la ruta planificada · a 1,5 km durante 5 min' })
    expect(feed.find((a) => a.clave === 'noentrega:7:2')?.texto).toMatch(/^No pudo entregar en Almacén Pepe: /)
    expect(feed.find((a) => a.clave === 'hito:7:parada:1:llegada')).toMatchObject({ clase: 'hito', texto: 'Llegó a Kiosco Lola' })
  })

  it('un hito que el servidor borró (una parada falsa durante un corte) se va del feed', () => {
    const d = detalle([hito('noplan:500', 'parada_no_planificada', 500, null, { minutos: 4 }), hito('hueco:480', 'sin_senal', 480, null)])
    const v = conAlertasDelEstado(new Map(), [jornada([alerta('Parada no planificada (hace 4 min)', 'info', 'parada_no_planificada')])], T(800), ms(800))
    expect(armarFeed([d], v).map((a) => a.clave)).toContain('hito:7:noplan:500')
    const sin = sinHitos(d, ['noplan:500', 'hueco:480'])
    const v2 = conAlertasDelEstado(v, [jornada([])], T(820), ms(820))
    expect(armarFeed([sin], v2).filter((a) => a.activa)).toHaveLength(0)
    expect(armarFeed([sin], v2).map((a) => a.clave)).not.toContain('hito:7:noplan:500')
  })

  it('el corte que volvió (o el desvío que terminó) es UNA fila: la alerta resuelta no queda al lado, igual que después de recargar', () => {
    // Durante el corte: el hueco abierto y la alerta del camión, una fila.
    const enCorte = detalle([hito('hueco:1000', 'sin_senal', 1000, null, { minutos: 3 }), hito('desvio:100', 'desvio', 100, null, { metrosMax: 1000 })])
    let v = conAlertasDelEstado(new Map(), [jornada([alerta('Sin señal hace 3 min', 'atencion', 'sin_senal', T(1000)), alerta('Se desvió de la ruta', 'atencion', 'desvio', T(100))])], T(1180), ms(1180))
    expect(armarFeed([enCorte], v)).toHaveLength(2)
    // Vuelve la señal: el servidor borra el hueco y deja lo que pasó (llegaron los puntos juntos); el desvío terminó.
    const volvio = detalle([hito('senal:1004', 'sin_senal', 1004, 1176, { recuperado: true, puntos: 31 }), hito('desvio:100', 'desvio', 100, 400, { metrosMax: 1000, minutos: 5 })])
    // El estado todavía trae la alerta (se arma cada 20 s) y después la suelta: siempre una fila por cada cosa.
    expect(armarFeed([volvio], v).map((a) => a.clave)).toEqual(['hito:7:senal:1004', 'hito:7:desvio:100'])
    v = conAlertasDelEstado(v, [jornada([])], T(1200), ms(1200))
    const feed = armarFeed([volvio], v)
    expect(feed.map((a) => [a.clave, a.activa])).toEqual([
      ['hito:7:senal:1004', false],
      ['hito:7:desvio:100', false],
    ])
    expect(feed.map((a) => a.texto)).toEqual(armarFeed([volvio], conAlertasDelEstado(new Map(), [jornada([])], T(1200), ms(1200))).map((a) => a.texto))
    // Un desvío nuevo (más tarde) no es el de antes: es otra fila.
    const otro = conAlertasDelEstado(v, [jornada([alerta('Se desvió de la ruta', 'atencion', 'desvio', T(1500))])], T(1510), ms(1510))
    expect(armarFeed([volvio], otro).filter((a) => a.activa).map((a) => a.clave)).toEqual(['alerta:7:desvio'])
  })

  it('una entrega sin la foto del remito queda en el feed con su motivo (también después de recargar)', () => {
    const d = detalle([], [
      { id: 2, nombre: 'Almacén Pepe', estado: 'entregada', salidaReal: T(1500), sinFoto: { motivo: 'sin_firma' } },
      // Con la foto que llegó después, o si no la pudo entregar, no.
      { id: 3, nombre: 'Kiosco Tito', estado: 'no_entregada', salidaReal: T(1600), motivo: 'cerrado', sinFoto: null },
    ])
    const feed = armarFeed([d], new Map())
    expect(feed.find((a) => a.clave === 'sinfoto:7:2')).toMatchObject({ nivel: 'atencion', clase: 'alerta', ts: T(1500), texto: 'Entregó en Almacén Pepe sin foto del remito: No le firmaron el remito' })
    expect(feed.filter((a) => a.clave.startsWith('sinfoto:'))).toHaveLength(1)
    expect(armarFeed([d], new Map())).toEqual(feed)
  })

  it('un aviso sin clave no es una alerta que sigue (la no entrega sale de la parada)', () => {
    const v = conAlertaDelEvento(new Map(), 7, { nivel: 'info', texto: 'No pudo entregar en Kiosco', ts: T(5) })
    expect(v.size).toBe(0)
  })
})

describe('la tarjeta del camión', () => {
  it('muestra la alerta que llega por el SSE junto con el aviso (no 20 s después), una sola por clave', () => {
    const j = jornada([alerta('Se proyecta 1 h de extra', 'atencion', 'extra')])
    const conGps = conAlertaEnJornada(j, { nivel: 'atencion', texto: 'GPS apagado hace menos de 1 min', clave: '7:gps_apagado', tipo: 'gps_apagado', desde: T(5) })
    expect(conGps.alertas.map((a) => a.texto)).toEqual(['Se proyecta 1 h de extra', 'GPS apagado hace menos de 1 min'])
    expect(conGps.alertas[1]).toMatchObject({ clave: '7:gps_apagado', jornadaId: 7, tipo: 'gps_apagado', desde: T(5) })
    // Se agrava: la misma, al día (no otra).
    const grave = conAlertaEnJornada(conGps, { nivel: 'grave', texto: 'GPS apagado hace 31 min', clave: '7:gps_apagado', tipo: 'gps_apagado' })
    expect(grave.alertas).toHaveLength(2)
    expect(grave.alertas[1]).toMatchObject({ nivel: 'grave', texto: 'GPS apagado hace 31 min' })
    // Un aviso suelto (sin clave) no es una alerta del camión.
    expect(conAlertaEnJornada(j, { nivel: 'info', texto: 'algo' })).toBe(j)
  })
})
