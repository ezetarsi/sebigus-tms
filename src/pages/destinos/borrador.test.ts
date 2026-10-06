import { describe, expect, it } from 'vitest'
import { cambiosDelBorrador, deDestino, rebasarBorrador } from './borrador'
import type { Destino } from './tipos'

const destino: Destino = {
  id: 7,
  clave: 'dir:x',
  odooPartnerId: null,
  nombre: 'Expreso Sur',
  direccion: 'Pergamino 3751',
  localidad: null,
  cp: null,
  provincia: null,
  lat: -34.66,
  lng: -58.43,
  geoFuente: 'georef',
  geoPrecision: 'calle',
  geoRevisar: true,
  geoNormalizada: null,
  geoMotivo: 'Georef no tiene la altura',
  zona: null,
  esExpreso: true,
  fueraDeZona: false,
  ventanas: [],
  atencionMin: null,
  atencionAprendidaMin: null,
  requiere: [],
  telefono: null,
  notas: null,
  actualizado: '2026-10-05T12:00:00.000Z',
}

describe('borrador de la ficha', () => {
  it('guardar el punto no borra las notas ni la ventana que se estaban escribiendo', () => {
    const antes = deDestino(destino)
    const escribiendo = { ...antes, notas: 'Portón verde, tocar timbre', ventanas: [{ desde: 480, hasta: 720 }] }
    // Lo que devuelve el PATCH del punto: el punto nuevo y lo demás como estaba guardado.
    const guardado = { ...destino, lat: -34.661, geoFuente: 'manual', geoRevisar: false, actualizado: '2026-10-05T12:01:00.000Z' }
    const b = rebasarBorrador(escribiendo, antes, deDestino(guardado))
    expect(b).toMatchObject({ notas: 'Portón verde, tocar timbre', ventanas: [{ desde: 480, hasta: 720 }] })
    // Y siguen figurando como cambios sin guardar.
    expect(cambiosDelBorrador(b, deDestino(guardado))).toEqual({ notas: 'Portón verde, tocar timbre', ventanas: [{ desde: 480, hasta: 720 }] })
  })

  it('lo que cambió otro (o la sincronización) en lo que no se tocó, se ve', () => {
    const antes = deDestino(destino)
    const escribiendo = { ...antes, notas: 'Portón verde' }
    const otro = deDestino({ ...destino, telefono: '11 5555-0000', atencionMin: 20 })
    expect(rebasarBorrador(escribiendo, antes, otro)).toEqual({ ...otro, notas: 'Portón verde' })
  })

  it('después de guardar, lo guardado coincide y no quedan cambios', () => {
    const antes = deDestino(destino)
    const escribiendo = { ...antes, notas: 'Portón verde' }
    const respuesta = deDestino({ ...destino, notas: 'Portón verde' })
    const b = rebasarBorrador(escribiendo, antes, respuesta)
    expect(cambiosDelBorrador(b, respuesta)).toEqual({})
  })
})
