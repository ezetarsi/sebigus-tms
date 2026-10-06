/**
 * En vivo con rastreador: de dónde sale la posición, la batería de cada uno y cómo está el rastreador en palabras.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { JornadaVivo } from '@shared/chofer'
import type { RastreadorDeJornada } from '@shared/rastreo'
import { bateriaTelefono, estadoRastreador, fuenteDe, rastreadorVigente } from './fuente'
import { TarjetaCamion } from './Paneles'

const AHORA = Date.UTC(2026, 9, 6, 14, 0)
const iso = (ms: number) => new Date(ms).toISOString()

const rastreador = (x: Partial<RastreadorDeJornada> = {}): RastreadorDeJornada => ({
  id: 1,
  nombre: 'GPS 2',
  modelo: 'Queclink GL320MG',
  desde: iso(AHORA - 3 * 3600_000),
  hasta: null,
  ultimaSenal: iso(AHORA - 20_000),
  ultimaPosicion: iso(AHORA - 20_000),
  bateria: 64,
  cargando: false,
  quieto: false,
  ...x,
})

const jornada = (x: Partial<JornadaVivo> = {}): JornadaVivo => ({
  id: 7,
  color: '#df1484',
  codigo: '123456',
  estado: 'en_curso',
  vehiculo: 'Camión 3',
  patente: 'AB123CD',
  transportista: 'Expreso Sur',
  chofer: 'Carlos',
  telefono: null,
  finModo: 'ultima_entrega',
  inicioMin: 420,
  pagasMin: 480,
  inicioReal: iso(AHORA - 4 * 3600_000),
  finReal: null,
  paradas: { total: 5, cerradas: 2, entregadas: 2, parciales: 0, noEntregadas: 0, enDestino: 0 },
  bultos: { plan: 100, entregados: 40 },
  avance: 0.4,
  proxima: null,
  ultimaPosicion: { lat: -34.6, lng: -58.4, ts: iso(AHORA - 20_000), velocidad: 9, rumbo: 90, precision: 6, bateria: 64, fuente: 'rastreador' },
  atrasoMin: 0,
  finPlan: 900,
  finProyectado: 900,
  pagoConsumidoMin: 240,
  extraProyectadaMin: 0,
  extraPagaProyectadaMin: 0,
  costoExtraProyectado: 0,
  costoHoraExtra: 0,
  alertas: [],
  seguimiento: null,
  rutaViva: null,
  zona: null,
  actual: null,
  proximaVivo: null,
  rastreador: rastreador(),
  ...x,
})

describe('la fuente de la posición en En vivo', () => {
  it('rastreador o teléfono (las de antes, sin fuente, son del teléfono)', () => {
    expect(fuenteDe(jornada())).toBe('rastreador')
    expect(fuenteDe(jornada({ ultimaPosicion: { lat: 0, lng: 0, ts: iso(AHORA), velocidad: null, rumbo: null, precision: null, bateria: 30 } }))).toBe('telefono')
    expect(fuenteDe(jornada({ ultimaPosicion: null }))).toBeNull()
  })

  it('la batería del teléfono no es la del rastreador', () => {
    expect(bateriaTelefono(jornada())).toBeNull()
    expect(bateriaTelefono(jornada({ ultimaPosicion: { lat: 0, lng: 0, ts: iso(AHORA), velocidad: null, rumbo: null, precision: null, bateria: 30, fuente: 'telefono' } }))).toBe(30)
  })

  it('cómo está el rastreador: manda, callado, quedó en el depósito, ya se devolvió', () => {
    expect(estadoRastreador(jornada(), AHORA)).toMatchObject({ tono: 'verde', texto: 'manda la posición' })
    expect(estadoRastreador(jornada({ rastreador: rastreador({ ultimaSenal: iso(AHORA - 12 * 60_000) }) }), AHORA)).toMatchObject({ tono: 'naranja', texto: 'no manda hace 12 min' })
    expect(estadoRastreador(jornada({ rastreador: rastreador({ ultimaSenal: null }) }), AHORA)?.texto).toBe('todavía no mandó nada')
    const seQuedo = jornada({ seguimiento: { rastreadorSeQuedo: { desde: AHORA - 3600_000, lat: 0, lng: 0, enDeposito: true } } as JornadaVivo['seguimiento'] })
    expect(estadoRastreador(seQuedo, AHORA)).toMatchObject({ tono: 'rojo', texto: 'quedó en el depósito' })
    const devuelto = jornada({ rastreador: rastreador({ hasta: iso(AHORA - 60_000) }) })
    expect(estadoRastreador(devuelto, AHORA)?.texto).toBe('ya se devolvió')
    expect(rastreadorVigente(devuelto)).toBeNull()
  })

  it('la tarjeta del camión muestra el ícono del rastreador y su batería', () => {
    const html = renderToStaticMarkup(createElement(TarjetaCamion, { j: jornada(), elegida: false, alElegir: () => {} }))
    expect(html).toContain('lucide-satellite')
    expect(html).toContain('Batería del rastreador GPS 2')
    expect(html).toContain('64 %')
    expect(html).toContain('Posición del rastreador GPS 2')
  })
})
