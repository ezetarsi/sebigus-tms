import { describe, expect, it } from 'vitest'
import { deOsmand, deOsmandJson, deTraccar, leerHora, NUDO_MS, type MensajeRastreador } from './protocolos'

const uno = (l: ReturnType<typeof deTraccar>): MensajeRastreador => {
  if (!l.ok) throw new Error(l.error)
  return l.mensajes[0]
}

describe('horas', () => {
  it('segundos, milisegundos, ISO con zona y sin zona (UTC)', () => {
    expect(leerHora(1_791_300_000)).toBe(1_791_300_000_000)
    expect(leerHora('1791300000')).toBe(1_791_300_000_000)
    expect(leerHora(1_791_300_000_123)).toBe(1_791_300_000_123)
    expect(leerHora('2026-10-06T12:34:56.000+00:00')).toBe(Date.UTC(2026, 9, 6, 12, 34, 56))
    expect(leerHora('2026-10-06T09:34:56-03:00')).toBe(Date.UTC(2026, 9, 6, 12, 34, 56))
    expect(leerHora('2026-10-06 12:34:56')).toBe(Date.UTC(2026, 9, 6, 12, 34, 56))
    expect(leerHora('')).toBeNull()
    expect(leerHora('cualquier cosa')).toBeNull()
    expect(leerHora(0)).toBeNull()
  })
})

describe('Traccar (position forwarding en JSON)', () => {
  const base = {
    position: { protocol: 'gl200', fixTime: '2026-10-06T12:00:00.000+00:00', deviceTime: '2026-10-06T12:00:01.000+00:00', serverTime: '2026-10-06T12:00:03.000+00:00', valid: true, latitude: -34.6, longitude: -58.4, speed: 10, course: 270, altitude: 30, accuracy: 12, attributes: { batteryLevel: 64, charge: false, motion: true } },
    device: { uniqueId: 862061048012345, name: 'GPS 2' },
  }
  it('el identificador (aunque venga como número), la hora del GPS, nudos a m/s, batería', () => {
    const m = uno(deTraccar(base))
    expect(m).toMatchObject({ identificador: '862061048012345', ts: Date.UTC(2026, 9, 6, 12), lat: -34.6, lng: -58.4, rumbo: 270, precision: 12, altitud: 30, bateria: 64, cargando: false, valida: true, via: 'traccar', protocolo: 'gl200' })
    expect(m.velocidad).toBeCloseTo(10 * NUDO_MS, 2)
  })
  it('sin hora del GPS, la del equipo; sin precisión, con el HDOP', () => {
    const m = uno(deTraccar({ ...base, position: { ...base.position, fixTime: null, accuracy: 0, attributes: { hdop: 1.4 } } }))
    expect(m.ts).toBe(Date.UTC(2026, 9, 6, 12, 0, 1))
    expect(m.precision).toBe(7)
    expect(m.bateria).toBeNull()
  })
  it('una posición inválida o repetida (outdated) no es un punto; el 0,0 tampoco', () => {
    expect(uno(deTraccar({ ...base, position: { ...base.position, valid: false } })).valida).toBe(false)
    expect(uno(deTraccar({ ...base, position: { ...base.position, outdated: true } })).valida).toBe(false)
    const cero = uno(deTraccar({ ...base, position: { ...base.position, latitude: 0, longitude: 0 } }))
    expect(cero).toMatchObject({ valida: false, lat: null, lng: null })
  })
  it('lo que no es de Traccar se rechaza con un motivo', () => {
    expect(deTraccar(null)).toMatchObject({ ok: false })
    expect(deTraccar({ device: { uniqueId: '1' } })).toMatchObject({ ok: false, error: expect.stringContaining('position') })
    expect(deTraccar({ position: base.position })).toMatchObject({ ok: false, error: expect.stringContaining('uniqueId') })
    expect(deTraccar({ position: base.position, device: { uniqueId: 'con espacios' } })).toMatchObject({ ok: false })
  })
})

describe('OsmAnd', () => {
  it('los parámetros de Traccar Client (nudos, segundos, batt)', () => {
    const m = uno(deOsmand({ id: '123456', lat: '-34.6', lon: '-58.4', timestamp: '1791300000', speed: '20', bearing: '90', altitude: '15', accuracy: '9.5', batt: '73.0', charge: 'true' }))
    expect(m).toMatchObject({ identificador: '123456', ts: 1_791_300_000_000, lat: -34.6, lng: -58.4, rumbo: 90, altitud: 15, precision: 9.5, bateria: 73, cargando: true, valida: true, via: 'osmand' })
    expect(m.velocidad).toBeCloseTo(20 * NUDO_MS, 2)
  })
  it('otros nombres: deviceid, location=lat,lon, heading, hdop; valid=false', () => {
    const m = uno(deOsmand({ deviceid: 'abc', location: '-34.61,-58.41', heading: '45', hdop: '2' }))
    expect(m).toMatchObject({ identificador: 'abc', lat: -34.61, lng: -58.41, rumbo: 45, precision: 10, ts: null })
    expect(uno(deOsmand({ id: 'abc', lat: '-34.6', lon: '-58.4', valid: 'false' })).valida).toBe(false)
    expect(deOsmand({ lat: '1', lon: '2' })).toMatchObject({ ok: false })
  })
  it('el JSON de la Traccar Client nueva: m/s, batería de 0 a 1, una lista', () => {
    const l = deOsmandJson({
      device_id: 'tel-77',
      location: [
        { timestamp: '2026-10-06T12:00:00Z', coords: { latitude: -34.6, longitude: -58.4, speed: 7.5, heading: 10, accuracy: 4, altitude: 12 }, battery: { level: 0.42, is_charging: true }, is_moving: true },
        { timestamp: '2026-10-06T12:00:30Z', coords: { latitude: -34.601, longitude: -58.4, speed: -1, heading: -1, accuracy: 4 }, is_moving: false },
      ],
    })
    expect(l.ok).toBe(true)
    if (!l.ok) return
    expect(l.mensajes.map((m) => [m.ts, m.velocidad, m.rumbo, m.bateria, m.cargando])).toEqual([
      [Date.UTC(2026, 9, 6, 12), 7.5, 10, 42, true],
      [Date.UTC(2026, 9, 6, 12, 0, 30), 0, null, null, null],
    ])
  })
})
