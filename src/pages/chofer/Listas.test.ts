/**
 * El chip de la cabecera del chofer no dice "Al día" si logística no recibió algo.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ItemCola } from './almacen'
import type { EstadoCola } from './cola'
import { ChipEnvio } from './Listas'

const base: EstadoCola = { items: [], rechazadas: [], enviando: false, ultimoOk: 1, sinConexion: false, tokenVencido: null, pausa: null, proximoIntento: null }
const item = (seq: number, rechazo: ItemCola['rechazo'] = null): ItemCola => ({ seq, jornadaId: 5, token: 't', op: { tipo: 'llegue', id: `op-${seq}-xxxx`, ts: 1, paradaId: 7 }, foto: null, creado: 1, intentos: 1, rechazo })
const chip = (c: EstadoCola) => renderToStaticMarkup(createElement(ChipEnvio, { c, token: 't', alTocar: () => {} }))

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
    expect(chip({ ...base, items: [item(1), item(2)], pausa: { jornadaId: 5, estado: 'borrador' } })).toContain('En espera · 2')
  })

  it('"Código vencido" sólo si venció el token de esta sesión', () => {
    expect(chip({ ...base, tokenVencido: 't' })).toContain('Código vencido')
    expect(chip({ ...base, tokenVencido: 'otro' })).not.toContain('Código vencido')
  })
})
