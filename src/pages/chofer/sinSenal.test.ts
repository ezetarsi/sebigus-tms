import { describe, expect, it } from 'vitest'
import { ALCANCE, recursosParaGuardar, URL_SW } from './sinSenal'

const ORIGEN = 'https://tms.sebigus.com.ar'

describe('lo que el service worker del chofer guarda', () => {
  it('guarda los archivos de la app del mismo sitio, sin repetir', () => {
    expect(
      recursosParaGuardar(
        [
          `${ORIGEN}/assets/index-Ab12.js`,
          `${ORIGEN}/assets/Chofer-Cd34.js`,
          '/assets/index-Ab12.js',
          `${ORIGEN}/assets/montserrat-latin-wght-normal-Ef56.woff2`,
          `${ORIGEN}/icono.svg`,
        ],
        ORIGEN,
      ),
    ).toEqual(['/assets/index-Ab12.js', '/assets/Chofer-Cd34.js', '/assets/montserrat-latin-wght-normal-Ef56.woff2', '/icono.svg'])
  })

  it('nunca la API, ni el propio service worker, ni otros sitios (el mapa de OpenFreeMap)', () => {
    expect(
      recursosParaGuardar(
        [
          `${ORIGEN}/api/chofer/jornada`,
          `${ORIGEN}/api`,
          `${ORIGEN}/sw-chofer.js?v=20261006`,
          'https://tiles.openfreemap.org/styles/liberty',
          'blob:https://tms.sebigus.com.ar/1234',
          'http://[no es una dirección',
        ],
        ORIGEN,
      ),
    ).toEqual([])
  })

  it('en desarrollo guarda los módulos de Vite con su consulta', () => {
    expect(recursosParaGuardar(['http://localhost:5190/src/main.tsx?t=1', 'http://localhost:5190/@vite/client'], 'http://localhost:5190')).toEqual([
      '/src/main.tsx?t=1',
      '/@vite/client',
    ])
  })

  it('se registra sólo para /chofer, con la versión del build en la dirección', () => {
    expect(ALCANCE).toBe('/chofer')
    expect(URL_SW).toMatch(/^\/sw-chofer\.js\?v=.+/)
  })
})
