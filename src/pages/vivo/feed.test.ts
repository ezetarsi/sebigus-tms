/**
 * El feed de alertas de En vivo: una alerta que llega por el SSE y por el estado de cada 20 s es UNA
 * fila, y no se marca resuelta mientras siga pasando.
 */
import { describe, expect, it } from 'vitest'
import type { AlertaVivo, JornadaVivo } from '@shared/chofer'
import { conAlertaDelEvento, conAlertasDelEstado, type Aviso } from './feed'

const alerta = (nivel: AlertaVivo['nivel'] = 'grave', texto = 'Atraso de 45 min'): AlertaVivo => ({ clave: '7:atraso', jornadaId: 7, tipo: 'atraso', nivel, texto, desde: '2026-10-06T13:00:00.000Z' })
const jornada = (alertas: AlertaVivo[]) => ({ id: 7, alertas }) as unknown as JornadaVivo

describe('feed de alertas', () => {
  it('la alerta del SSE no se duplica con la del estado ni se marca resuelta mientras sigue', () => {
    let feed: Aviso[] = []
    // El último estado (13:00:00) todavía no la tenía.
    feed = conAlertasDelEstado(feed, [jornada([])], '2026-10-06T13:00:00.000Z')
    // A las 13:00:05 llega por el SSE.
    feed = conAlertaDelEvento(feed, 7, { nivel: 'grave', texto: 'Atraso de 45 min', ts: '2026-10-06T13:00:05.000Z', clave: '7:atraso' })
    // Una posición cambia las jornadas (el mismo estado de antes): no la resuelve.
    feed = conAlertasDelEstado(feed, [jornada([])], '2026-10-06T13:00:00.000Z')
    expect(feed).toHaveLength(1)
    expect(feed[0].activa).toBe(true)
    // A los 20 s llega el estado nuevo con la misma alerta: sigue siendo una sola fila, activa.
    feed = conAlertasDelEstado(feed, [jornada([alerta()])], '2026-10-06T13:00:20.000Z')
    expect(feed).toHaveLength(1)
    expect(feed[0]).toMatchObject({ jornadaId: 7, nivel: 'grave', activa: true })
  })

  it('al revés también: primero el estado y después el SSE es la misma fila', () => {
    let feed = conAlertasDelEstado([], [jornada([alerta()])], '2026-10-06T13:00:20.000Z')
    feed = conAlertaDelEvento(feed, 7, { nivel: 'grave', texto: 'Atraso de 46 min', ts: '2026-10-06T13:00:30.000Z', clave: '7:atraso' })
    expect(feed).toHaveLength(1)
    expect(feed[0].texto).toBe('Atraso de 46 min')
  })

  it('cuando el estado ya no la trae queda resuelta; si se agrava, queda registrado el nuevo nivel', () => {
    let feed = conAlertasDelEstado([], [jornada([alerta('atencion', 'Atraso de 25 min')])], '2026-10-06T12:50:00.000Z')
    feed = conAlertaDelEvento(feed, 7, { nivel: 'grave', texto: 'Atraso de 45 min', ts: '2026-10-06T13:00:05.000Z', clave: '7:atraso' })
    feed = conAlertasDelEstado(feed, [jornada([alerta('grave')])], '2026-10-06T13:00:20.000Z')
    expect(feed.map((a) => [a.nivel, a.activa])).toEqual([
      ['grave', true],
      ['atencion', false],
    ])
    feed = conAlertasDelEstado(feed, [jornada([])], '2026-10-06T13:10:00.000Z')
    expect(feed.every((a) => a.activa === false)).toBe(true)
  })

  it('un aviso puntual (no pudo entregar) no "sigue" ni se resuelve', () => {
    let feed = conAlertaDelEvento([], 7, { nivel: 'info', texto: 'No pudo entregar en Kiosco', ts: '2026-10-06T13:00:05.000Z' })
    feed = conAlertasDelEstado(feed, [jornada([])], '2026-10-06T13:00:20.000Z')
    expect(feed).toHaveLength(1)
    expect(feed[0].activa).toBeUndefined()
  })
})
