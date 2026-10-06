/**
 * El chip de la cabecera del chofer no dice "Al día" si logística no recibió algo.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ItemCola } from './almacen'
import type { MiJornada } from '@shared/chofer'
import type { EstadoCola } from './cola'
import { ChipEnvio, HojaPendientes } from './Listas'

const base: EstadoCola = { items: [], rechazadas: [], enviando: false, ultimoOk: 1, sinConexion: false, tokenVencido: null, pausas: [], proximoIntento: null, enVuelo: null, fotosSubidas: 0 }
const item = (seq: number, rechazo: ItemCola['rechazo'] = null, jornadaId = 5): ItemCola => ({ seq, jornadaId, token: 't', op: { tipo: 'llegue', id: `op-${seq}-xxxx`, ts: 1, paradaId: 7 }, foto: null, creado: 1, intentos: 1, rechazo })
const chip = (c: EstadoCola) => renderToStaticMarkup(createElement(ChipEnvio, { c, token: 't', jornadaId: 5, alTocar: () => {} }))
const pausa = (jornadaId: number, estado: 'borrador' | 'cancelada' = 'borrador') => ({ jornadaId, estado, desde: 1, hasta: 2 })
const jornada = (id: number) => ({ id, vueltas: [] }) as unknown as MiJornada
const hoja = (c: EstadoCola) => renderToStaticMarkup(createElement(HojaPendientes, { c, j: jornada(5), abierta: true, alCerrar: () => {} }))

describe('chip de envío del chofer', () => {
  it('con la cola vacía y nada rechazado: al día', () => {
    expect(chip(base)).toContain('Al día')
  })

  it('con algo que el servidor rechazó: lo dice en rojo, no "Al día"', () => {
    const html = chip({ ...base, rechazadas: [item(1, { tipo: 'rechazada', error: 'Esta jornada ya no está activa', ts: 1 })] })
    expect(html).toContain('1 sin guardar')
    expect(html).not.toContain('Al día')
  })

  it('un aviso de "se guardó sin la foto" no cuenta como no guardado', () => {
    expect(chip({ ...base, rechazadas: [item(1, { tipo: 'sin_foto', error: 'El archivo no parece una foto.', ts: 1 })] })).toContain('Al día')
  })

  it('con la jornada en borrador: en espera, con lo que queda guardado', () => {
    expect(chip({ ...base, items: [item(1), item(2)], pausas: [pausa(5)] })).toContain('En espera · 2')
  })

  it('la espera de otra jornada no se muestra como si fuera ésta', () => {
    // Lo de la jornada 4 (de antes) espera; lo de ésta (5) se está mandando.
    const c = { ...base, enviando: true, items: [item(1, null, 4), item(2)], pausas: [pausa(4, 'cancelada')] }
    expect(chip(c)).toContain('Enviando 2')
    const html = hoja(c)
    expect(html).not.toContain('sacó este camión')
    expect(html).toContain('En espera: logística está cambiando esa jornada')
    // Si ya no queda nada más que lo que espera, el chip lo dice (y la hoja explica de qué jornada es).
    const sola = { ...base, items: [item(1, null, 4)], pausas: [pausa(4)] }
    expect(chip(sola)).toContain('En espera · 1')
    expect(hoja(sola)).toContain('Lo de otra jornada espera')
  })

  it('la hoja de la jornada en espera explica qué pasa', () => {
    expect(hoja({ ...base, items: [item(1)], pausas: [pausa(5, 'cancelada')] })).toContain('Logística sacó este camión del plan')
    expect(hoja({ ...base, items: [item(1)], pausas: [pausa(5)] })).toContain('Logística está cambiando tu ruta')
  })

  it('el recorrido del GPS sin enviar dice "1 punto" y "2 puntos"', () => {
    const gps = (n: number): ItemCola => ({
      ...item(1),
      op: { tipo: 'posiciones', id: 'op-gps-xxxx', ts: 1, posiciones: Array.from({ length: n }, (_, i) => ({ ts: i, lat: -34.6, lng: -58.4 })) as never },
    })
    expect(hoja({ ...base, items: [gps(1)] })).toContain('Recorrido del GPS (1 punto)')
    expect(hoja({ ...base, items: [gps(2)] })).toContain('Recorrido del GPS (2 puntos)')
  })

  it('"Código vencido" sólo si venció el token de esta sesión', () => {
    expect(chip({ ...base, tokenVencido: 't' })).toContain('Código vencido')
    expect(chip({ ...base, tokenVencido: 'otro' })).not.toContain('Código vencido')
  })
})
