import { beforeEach, describe, expect, it } from 'vitest'
import { _reiniciarRecarga, cargarConRecarga, recargarUnaVez, VENTANA_RECARGA_MS, type EntornoRecarga } from './recarga'

/** Una pestaña de mentira: su sessionStorage (sobrevive a la recarga), el reloj y cuántas veces se recargó. */
function pestana() {
  const guardado = new Map<string, string>()
  const p: { recargas: number; ahora: number; entorno: EntornoRecarga; recargo: () => void } = {
    recargas: 0,
    ahora: 1_000_000,
    entorno: {
      almacen: () => ({ getItem: (k: string) => guardado.get(k) ?? null, setItem: (k: string, v: string) => void guardado.set(k, v) }),
      recargar: () => void p.recargas++,
      ahora: () => p.ahora,
    },
    /** Lo que pasa al recargar: el módulo vuelve a empezar (sessionStorage queda). */
    recargo: () => _reiniciarRecarga(),
  }
  return p
}

const falla = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/Costos-viejo.js'))

beforeEach(() => _reiniciarRecarga())

describe('sección que no carga después de un deploy', () => {
  it('recarga la página una vez y no muestra el error', async () => {
    const p = pestana()
    let resuelta = false
    void cargarConRecarga(falla, p.entorno).then(
      () => (resuelta = true),
      () => (resuelta = true),
    )
    await new Promise((ok) => setTimeout(ok, 10))
    expect(p.recargas).toBe(1)
    expect(resuelta).toBe(false) // queda esperando la recarga: nada de pantalla en blanco
  })

  it('si después de recargar vuelve a fallar enseguida, no entra en bucle: el error llega al aviso', async () => {
    const p = pestana()
    void cargarConRecarga(falla, p.entorno)
    await new Promise((ok) => setTimeout(ok, 10))
    p.recargo()
    p.ahora += 5_000
    await expect(cargarConRecarga(falla, p.entorno)).rejects.toThrow(/dynamically imported/)
    expect(p.recargas).toBe(1)
  })

  it('un deploy al otro día vuelve a recargar una vez', () => {
    const p = pestana()
    expect(recargarUnaVez(p.entorno)).toBe(true)
    p.recargo()
    p.ahora += VENTANA_RECARGA_MS + 1
    expect(recargarUnaVez(p.entorno)).toBe(true)
    expect(p.recargas).toBe(2)
  })

  it('si Vite ya la dio por perdida (módulo vacío), también recarga', async () => {
    const p = pestana()
    void cargarConRecarga(() => Promise.resolve(undefined), p.entorno)
    await new Promise((ok) => setTimeout(ok, 10))
    expect(p.recargas).toBe(1)
  })

  it('sin sessionStorage no recarga (mejor el aviso que un bucle)', () => {
    const p = pestana()
    expect(recargarUnaVez({ ...p.entorno, almacen: () => null })).toBe(false)
    expect(p.recargas).toBe(0)
  })

  it('si carga bien, no hace nada', async () => {
    const p = pestana()
    expect(await cargarConRecarga(() => Promise.resolve({ Costos: 'ok' }), p.entorno)).toEqual({ Costos: 'ok' })
    expect(p.recargas).toBe(0)
  })
})
