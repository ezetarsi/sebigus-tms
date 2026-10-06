/**
 * Cargas que fallan: el error queda a la vista (y las pantallas no siguen en "Cargando…" para
 * siempre) y los datos de OTRA consulta no se muestran como si fueran de la que falló.
 */
import { describe, expect, it } from 'vitest'
import { reducirDatos, type AccionDatos, type EstadoDatos } from './useDatos'

type Resumen = { periodo: string; total: number }
const vacio: EstadoDatos<Resumen> = { datos: null, de: null, error: null, cargando: true }
const correr = (...acciones: AccionDatos<Resumen>[]) => acciones.reduce(reducirDatos<Resumen>, vacio)

describe('useDatos', () => {
  it('si la primera carga falla, queda el error y deja de cargar', () => {
    const e = correr({ tipo: 'inicio' }, { tipo: 'error', ruta: '/api/costos/historia', error: 'Algo salió mal en el servidor.' })
    expect(e).toEqual({ datos: null, de: null, error: 'Algo salió mal en el servidor.', cargando: false })
  })

  it('al cambiar de período, si la consulta nueva falla, no quedan los números del anterior', () => {
    const e = correr(
      { tipo: 'ok', ruta: '/api/costos?periodo=dic', datos: { periodo: 'DIC', total: 9_000_000 } },
      { tipo: 'inicio' },
      { tipo: 'error', ruta: '/api/costos?periodo=mes', error: 'No hay conexión con el servidor.' },
    )
    expect(e.datos).toBeNull()
    expect(e.error).toBe('No hay conexión con el servidor.')
  })

  it('mientras carga el período nuevo se sigue viendo el anterior (y si llega, lo reemplaza)', () => {
    const cargando = correr({ tipo: 'ok', ruta: '/api/costos?periodo=dic', datos: { periodo: 'DIC', total: 9 } }, { tipo: 'inicio' })
    expect(cargando.datos?.periodo).toBe('DIC')
    expect(cargando.cargando).toBe(true)
    const listo = reducirDatos(cargando, { tipo: 'ok', ruta: '/api/costos?periodo=mes', datos: { periodo: 'MES', total: 1 } })
    expect(listo).toEqual({ datos: { periodo: 'MES', total: 1 }, de: '/api/costos?periodo=mes', error: null, cargando: false })
  })

  it('si falla al recargar la MISMA consulta, los datos siguen (son de esa consulta) y se ve el error', () => {
    const e = correr(
      { tipo: 'ok', ruta: '/api/flota', datos: { periodo: 'x', total: 3 } },
      { tipo: 'inicio' },
      { tipo: 'error', ruta: '/api/flota', error: 'Error 502' },
    )
    expect(e.datos?.total).toBe(3)
    expect(e.error).toBe('Error 502')
  })

  it('setDatos sigue andando (con valor o con función)', () => {
    const e = correr({ tipo: 'ok', ruta: '/api/flota', datos: { periodo: 'x', total: 3 } }, { tipo: 'poner', valor: (d) => (d ? { ...d, total: d.total + 1 } : d) })
    expect(e.datos?.total).toBe(4)
  })
})
