/**
 * En vivo: una sola conexión por pestaña para todas las pantallas y piezas que piden canales. Antes
 * cada useVivo abría la suya y, con HTTP/1.1 (6 conexiones por servidor para todas las pestañas),
 * Planificar + Destinos + En vivo dejaban lo demás en "Cargando…" para siempre.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { crearCentralVivo, DEMORA_JUNTAR_MS, PLAZO_TRASPASO_MS, VENTANA_REPETIDOS_MS, type EventoVivo } from './vivo'

/** Una conexión de mentira: anota sus canales y deja emitir el saludo, eventos y cortes. */
type Falsa = { clave: string; cerrada: boolean; recibir: (e: EventoVivo) => void; conexion: (a: boolean) => void }
let conexiones: Falsa[] = []
const conectar = (clave: string, al: { recibir: (e: EventoVivo) => void; conexion?: (a: boolean) => void }) => {
  const f: Falsa = { clave, cerrada: false, recibir: (e) => !f.cerrada && al.recibir(e), conexion: (a) => !f.cerrada && al.conexion?.(a) }
  conexiones.push(f)
  return () => void (f.cerrada = true)
}
const abiertas = () => conexiones.filter((c) => !c.cerrada)
const ev = (canal: string, tipo = 'algo', datos: unknown = {}): EventoVivo => ({ canal, tipo, datos })

beforeEach(() => {
  vi.useFakeTimers()
  conexiones = []
})
afterEach(() => vi.useRealTimers())

describe('una sola conexión de En vivo por pestaña', () => {
  it('junta los canales de todas las piezas en una conexión y a cada una le da sólo lo suyo', () => {
    const c = crearCentralVivo({ conectar })
    const plan: EventoVivo[] = []
    const zona: EventoVivo[] = []
    c.suscribir(['plan:2026-10-06', 'pedidos'], { recibir: (e) => plan.push(e) })
    c.suscribir(['pedidos'], { recibir: (e) => zona.push(e) })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertas().map((x) => x.clave)).toEqual(['pedidos,plan:2026-10-06'])
    const [f] = abiertas()
    f.conexion(true)
    f.recibir(ev('pedidos', 'sincronizado'))
    f.recibir(ev('plan:2026-10-06', 'plan-actualizado'))
    expect(plan.map((e) => e.tipo)).toEqual(['sincronizado', 'plan-actualizado'])
    expect(zona.map((e) => e.tipo)).toEqual(['sincronizado'])
  })

  it('cuenta cuántos piden cada canal: si se va uno queda la conexión; si se van todos, se cierra', () => {
    const c = crearCentralVivo({ conectar })
    const quitarA = c.suscribir(['pedidos'], { recibir: () => {} })
    const quitarB = c.suscribir(['pedidos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    quitarA()
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(conexiones).toHaveLength(1)
    expect(abiertas()).toHaveLength(1)
    quitarB()
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertas()).toHaveLength(0)
    expect(c.estado().conexiones).toBe(0)
  })

  it('montar, desmontar y volver a montar enseguida (StrictMode, cambio de pantalla) abre una sola', () => {
    const c = crearCentralVivo({ conectar })
    const quitar = c.suscribir(['vivo'], { recibir: () => {} })
    quitar()
    c.suscribir(['vivo'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS * 3)
    expect(conexiones.map((x) => x.clave)).toEqual(['vivo'])
  })

  it('al cambiar el conjunto abre la nueva y cierra la vieja recién cuando la nueva saluda, sin repetir lo que llega por las dos', () => {
    const c = crearCentralVivo({ conectar })
    const recibidos: string[] = []
    const estados: boolean[] = []
    c.suscribir(['pedidos'], { recibir: (e) => recibidos.push(e.tipo), conexion: (a) => estados.push(a) })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    const vieja = abiertas()[0]
    vieja.conexion(true)
    // Entra a otra pantalla que además pide "costos".
    c.suscribir(['costos'], { recibir: (e) => recibidos.push(e.tipo) })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertas().map((x) => x.clave)).toEqual(['pedidos', 'costos,pedidos'])
    const nueva = conexiones[1]
    // Mientras la nueva no saluda, la vieja sigue repartiendo.
    vieja.recibir(ev('pedidos', 'uno'))
    nueva.conexion(true)
    expect(vieja.cerrada).toBe(true)
    // Lo que el servidor ya había mandado por las dos llega una sola vez.
    nueva.recibir(ev('pedidos', 'uno'))
    nueva.recibir(ev('pedidos', 'dos'))
    nueva.recibir(ev('costos', 'tres'))
    expect(recibidos).toEqual(['uno', 'dos', 'tres'])
    // Nunca dijo que se cortó.
    expect(estados).not.toContain(false)
    // Pasada la ventana, un evento igual a uno anterior es uno nuevo.
    vi.advanceTimersByTime(VENTANA_REPETIDOS_MS + 1)
    nueva.recibir(ev('pedidos', 'dos'))
    expect(recibidos).toEqual(['uno', 'dos', 'tres', 'dos'])
  })

  it('al irse de la página (pagehide) cierra todo y al volver (pageshow) la reabre con los mismos canales', () => {
    const c = crearCentralVivo({ conectar })
    const estados: boolean[] = []
    c.suscribir(['vivo'], { recibir: () => {}, conexion: (a) => estados.push(a) })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    c.pausar()
    expect(abiertas()).toHaveLength(0)
    expect(estados.at(-1)).toBe(false)
    // Mientras está guardada no se abre nada, aunque cambien las suscripciones.
    c.suscribir(['pedidos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS * 2)
    expect(abiertas()).toHaveLength(0)
    c.reanudar()
    expect(abiertas().map((x) => x.clave)).toEqual(['pedidos,vivo'])
    abiertas()[0].conexion(true)
    expect(estados.at(-1)).toBe(true)
  })

  it('una pieza que llega con la conexión ya andando con sus canales queda "en directo" enseguida', () => {
    const c = crearCentralVivo({ conectar })
    c.suscribir(['pedidos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    const estados: boolean[] = []
    c.suscribir(['pedidos'], { recibir: () => {}, conexion: (a) => estados.push(a) })
    expect(estados).toEqual([true])
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(conexiones).toHaveLength(1)
  })

  it('si la nueva se corta antes de saludar, la vieja sigue y no se avisa el corte', () => {
    const c = crearCentralVivo({ conectar })
    const estados: boolean[] = []
    c.suscribir(['pedidos'], { recibir: () => {}, conexion: (a) => estados.push(a) })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    c.suscribir(['vivo'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    conexiones[1].conexion(false)
    expect(estados).toEqual([true])
    expect(conexiones[0].cerrada).toBe(false)
  })

  it('si la nueva no saluda a tiempo (esperando justo la conexión que ocupa la vieja), la vieja se cierra igual', () => {
    const c = crearCentralVivo({ conectar })
    c.suscribir(['pedidos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    c.suscribir(['vivo'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertas()).toHaveLength(2)
    vi.advanceTimersByTime(PLAZO_TRASPASO_MS)
    expect(abiertas().map((x) => x.clave)).toEqual(['pedidos,vivo'])
  })
})

describe('la central de la pestaña', () => {
  it('escucha pagehide y pageshow de la página', async () => {
    vi.resetModules()
    const ventana = new EventTarget()
    const documento = new EventTarget()
    vi.stubGlobal('window', ventana)
    vi.stubGlobal('document', documento)
    const creadas: { url: string; cerrada: boolean }[] = []
    vi.stubGlobal(
      'EventSource',
      class {
        onerror: (() => void) | null = null
        registro: { url: string; cerrada: boolean }
        constructor(url: string) {
          this.registro = { url, cerrada: false }
          creadas.push(this.registro)
        }
        addEventListener() {}
        close() {
          this.registro.cerrada = true
        }
      },
    )
    try {
      const { suscribirVivo } = await import('./vivo')
      suscribirVivo(['plan:2026-10-06', 'pedidos'], { recibir: () => {} })
      suscribirVivo(['pedidos'], { recibir: () => {} })
      vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
      expect(creadas.map((c) => decodeURIComponent(c.url))).toEqual(['/api/vivo?canales=pedidos,plan:2026-10-06'])
      ventana.dispatchEvent(new Event('pagehide'))
      expect(creadas[0].cerrada).toBe(true)
      ventana.dispatchEvent(new Event('pageshow'))
      expect(creadas).toHaveLength(2)
      expect(creadas[1].cerrada).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
