/**
 * En vivo: una sola conexión por pestaña para todas las pantallas y piezas que piden canales. Antes
 * cada useVivo abría la suya y, con HTTP/1.1 (6 conexiones por servidor para todas las pestañas),
 * Planificar + Destinos + En vivo dejaban lo demás en "Cargando…" para siempre.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { crearCentralVivo, crearClienteVivo, crearConcentrador, DEMORA_JUNTAR_MS, ESPERA_SIN_PEDIDOS_MS, PLAZO_TRASPASO_MS, VENTANA_REPETIDOS_MS, type EventoVivo } from './vivo'
import { conectarEnTandas, LATIDO_PESTANA_MS, MAX_CANALES, PESTANA_PERDIDA_MS, type MensajeVivo, type TransporteVivo } from './vivoNucleo'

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
    // Se espera un poco por si la pantalla que viene pide lo mismo…
    expect(abiertas()).toHaveLength(1)
    vi.advanceTimersByTime(ESPERA_SIN_PEDIDOS_MS)
    expect(abiertas()).toHaveLength(0)
    expect(c.estado().conexiones).toBe(0)
  })

  it('al cambiar de pantalla, la que viene tarda en montarse y pide lo mismo: sigue la misma conexión, en directo desde ya', () => {
    const c = crearCentralVivo({ conectar })
    const quitar = c.suscribir(['pedidos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    quitar()
    vi.advanceTimersByTime(500)
    const estados: boolean[] = []
    c.suscribir(['pedidos'], { recibir: () => {}, conexion: (a) => estados.push(a) })
    expect(estados).toEqual([true])
    vi.advanceTimersByTime(ESPERA_SIN_PEDIDOS_MS * 2)
    expect(conexiones).toHaveLength(1)
    expect(abiertas()).toHaveLength(1)
  })

  it('una pieza nueva con un canal que la conexión todavía no trae no queda "en directo" antes de tiempo', () => {
    const c = crearCentralVivo({ conectar })
    c.suscribir(['pedidos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    const estados: boolean[] = []
    c.suscribir(['vivo'], { recibir: () => {}, conexion: (a) => estados.push(a) })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(estados).toEqual([])
    conexiones[1].conexion(true)
    expect(estados).toEqual([true])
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

/**
 * Varias pestañas, una conexión: cada pestaña (crearClienteVivo) le pide sus canales al SharedWorker
 * (crearConcentrador sobre una central). Acá el "puerto" es una llamada directa, como un postMessage.
 */
describe('una sola conexión para todas las pestañas (SharedWorker)', () => {
  function worker() {
    const central = crearCentralVivo({ conectar })
    const conectarPestana = crearConcentrador(central)
    const pausas: string[] = []
    /** Una pestaña: su cliente habla con el worker como lo hace el transporte del SharedWorker. */
    const pestana = () => {
      let puerto: ReturnType<typeof conectarPestana> | null = null
      let ultimo: string[] = []
      const cliente = crearClienteVivo((recibir: (m: MensajeVivo) => void): TransporteVivo => {
        const p = (puerto = conectarPestana(recibir))
        return {
          pedir: (canales) => p.recibir({ t: 'canales', canales: (ultimo = canales) }),
          pausar: () => {
            pausas.push('pausa')
            p.recibir({ t: 'canales', canales: [] })
          },
          reanudar: () => p.recibir({ t: 'canales', canales: ultimo }),
        }
      })
      return { cliente, latir: () => puerto?.recibir({ t: 'canales', canales: ultimo }) }
    }
    return { central, pestana, pausas }
  }

  it('seis pestañas con sus pantallas abren UNA conexión con la unión de los canales, y cada una recibe lo suyo', () => {
    const w = worker()
    const recibido: Record<string, string[]> = {}
    const anotar = (quien: string) => (e: EventoVivo) => (recibido[quien] ??= []).push(e.tipo)
    const pantallas: [string, string[]][] = [
      ['planificar', ['plan:2026-10-06', 'pedidos']],
      ['vivo', ['vivo']],
      ['costos', ['costos']],
      ['destinos', ['pedidos']],
      ['sistema', ['pedidos', 'costos']],
      ['otra-vivo', ['vivo']],
    ]
    for (const [quien, canales] of pantallas) w.pestana().cliente.suscribir(canales, { recibir: anotar(quien) })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertas().map((x) => x.clave)).toEqual(['costos,pedidos,plan:2026-10-06,vivo'])
    const [f] = abiertas()
    f.conexion(true)
    f.recibir(ev('vivo', 'posicion'))
    f.recibir(ev('costos', 'importado'))
    f.recibir(ev('plan:2026-10-06', 'plan'))
    expect(recibido).toEqual({ vivo: ['posicion'], 'otra-vivo': ['posicion'], costos: ['importado'], sistema: ['importado'], planificar: ['plan'] })
    expect(conexiones).toHaveLength(1)
  })

  it('una pestaña que llega a canales que ya están abiertos queda en directo sin reabrir nada', () => {
    const w = worker()
    w.pestana().cliente.suscribir(['vivo'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    const estados: boolean[] = []
    w.pestana().cliente.suscribir(['vivo'], { recibir: () => {}, conexion: (a) => estados.push(a) })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(estados).toEqual([true])
    expect(conexiones).toHaveLength(1)
  })

  it('al cambiar de pantalla en una pestaña, lo que sigue pidiendo no se corta ni se reabre por nada', () => {
    const w = worker()
    const a = w.pestana()
    const quitarPlan = a.cliente.suscribir(['plan:2026-10-06', 'pedidos'], { recibir: () => {} })
    a.cliente.suscribir(['pedidos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    // Sale de Planificar (queda la capa de la zona con "pedidos") y entra a Destinos ("pedidos").
    quitarPlan()
    const quitarDestinos = a.cliente.suscribir(['pedidos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertas().map((x) => x.clave)).toEqual(['pedidos,plan:2026-10-06', 'pedidos'])
    conexiones[1].conexion(true)
    expect(abiertas().map((x) => x.clave)).toEqual(['pedidos'])
    // Y desmontar y volver a montar lo mismo no abre otra.
    quitarDestinos()
    a.cliente.suscribir(['pedidos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS * 3)
    expect(conexiones).toHaveLength(2)
  })

  it('pagehide en una pestaña suelta sólo sus canales; si era la última, se cierra la conexión; pageshow los vuelve a pedir', () => {
    const w = worker()
    const a = w.pestana()
    const b = w.pestana()
    const estadosA: boolean[] = []
    a.cliente.suscribir(['vivo'], { recibir: () => {}, conexion: (x) => estadosA.push(x) })
    b.cliente.suscribir(['costos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    expect(estadosA.at(-1)).toBe(true)
    a.cliente.pausar()
    expect(estadosA.at(-1)).toBe(false)
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertas().at(-1)?.clave).toBe('costos')
    b.cliente.pausar()
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS + PLAZO_TRASPASO_MS + ESPERA_SIN_PEDIDOS_MS)
    expect(abiertas()).toHaveLength(0)
    a.cliente.reanudar()
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertas().map((x) => x.clave)).toEqual(['vivo'])
    expect(w.pausas).toHaveLength(2)
  })

  it('una pestaña que se perdió sin pagehide (y sin latidos) suelta sus canales; la que late, no', () => {
    const w = worker()
    const viva = w.pestana()
    const perdida = w.pestana()
    viva.cliente.suscribir(['vivo'], { recibir: () => {} })
    perdida.cliente.suscribir(['costos'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    for (let t = 0; t < PESTANA_PERDIDA_MS + 120_000; t += LATIDO_PESTANA_MS) {
      viva.latir()
      vi.advanceTimersByTime(LATIDO_PESTANA_MS)
    }
    abiertas().at(-1)?.conexion(true)
    vi.advanceTimersByTime(PLAZO_TRASPASO_MS)
    expect(abiertas().map((x) => x.clave)).toEqual(['vivo'])
    // Si vuelve a dar señales, vuelve a pedir lo suyo.
    perdida.latir()
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertas().at(-1)?.clave).toBe('costos,vivo')
  })

  it('si la conexión se corta, la pestaña se fija si la sesión sigue', () => {
    const conectarPestana = crearConcentrador(crearCentralVivo({ conectar }))
    const cortes: number[] = []
    const cliente = crearClienteVivo(
      (recibir) => {
        const p = conectarPestana(recibir)
        return { pedir: (canales) => p.recibir({ t: 'canales', canales }), pausar: () => {}, reanudar: () => {} }
      },
      { alCortarse: () => cortes.push(Date.now()) },
    )
    cliente.suscribir(['vivo'], { recibir: () => {} })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    abiertas()[0].conexion(true)
    expect(cortes).toHaveLength(0)
    abiertas()[0].conexion(false)
    expect(cortes).toHaveLength(1)
  })
})

describe('más canales de los que atiende el servidor', () => {
  it('con más de MAX_CANALES los reparte en tandas (si no, el servidor descartaría los últimos, como "vivo"), y está abierta cuando lo están todas', () => {
    const c = crearCentralVivo({ conectar })
    const dias = Array.from({ length: 9 }, (_, i) => `plan:2026-10-${String(i + 1).padStart(2, '0')}`)
    const recibidos: string[] = []
    const estados: boolean[] = []
    c.suscribir([...dias, 'pedidos', 'vivo', 'costos'], { recibir: (e) => recibidos.push(e.canal), conexion: (a) => estados.push(a) })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    const tandas = abiertas()
    expect(tandas.map((t) => t.clave.split(',').length)).toEqual([MAX_CANALES, 12 - MAX_CANALES])
    expect(tandas.flatMap((t) => t.clave.split(',')).sort()).toEqual([...dias, 'pedidos', 'vivo', 'costos'].sort())
    tandas[0].conexion(true)
    expect(estados).toEqual([])
    tandas[1].conexion(true)
    expect(estados).toEqual([true])
    tandas[1].recibir(ev('vivo', 'posicion'))
    tandas[0].recibir(ev('costos'))
    expect(recibidos).toEqual(['vivo', 'costos'])
    tandas[0].conexion(false)
    expect(estados.at(-1)).toBe(false)
    c.pausar()
    expect(abiertas()).toHaveLength(0)
  })

  it('con pocos canales (lo de siempre) es una sola conexión', () => {
    const conectarT = conectarEnTandas(conectar)
    conectarT('pedidos,vivo', { recibir: () => {} })
    expect(conexiones.map((x) => x.clave)).toEqual(['pedidos,vivo'])
  })
})

/**
 * El transporte de la pestaña: el SharedWorker si arranca y puede abrir la conexión; si no, una conexión
 * propia. Un SharedWorker que no saluda, que no tiene EventSource adentro (Safari) o cuyo script no carga
 * no puede dejar la pantalla "conectando…" para siempre.
 */
describe('el SharedWorker, o una conexión propia si no anda', () => {
  type Puerto = { onmessage: ((m: { data: unknown }) => void) | null; postMessage: (m: unknown) => void; start: () => void; close: () => void }
  let workers: { enviados: unknown[]; cerrado: boolean; port: Puerto; onerror: ((e: Event) => void) | null; responder: (m: unknown) => void }[] = []
  let fuentes: { url: string; cerrada: boolean }[] = []

  beforeEach(() => {
    workers = []
    fuentes = []
    vi.stubGlobal(
      'SharedWorker',
      class {
        onerror: ((e: Event) => void) | null = null
        port: Puerto
        constructor() {
          const w = { enviados: [] as unknown[], cerrado: false, port: null as unknown as Puerto, onerror: null as ((e: Event) => void) | null, responder: (m: unknown) => this.port.onmessage?.({ data: m }) }
          this.port = { onmessage: null, postMessage: (m) => !w.cerrado && w.enviados.push(m), start: () => {}, close: () => void (w.cerrado = true) }
          w.port = this.port
          Object.defineProperty(w, 'onerror', { get: () => this.onerror })
          workers.push(w)
        }
      },
    )
    vi.stubGlobal(
      'EventSource',
      class {
        onerror: (() => void) | null = null
        r: { url: string; cerrada: boolean }
        constructor(url: string) {
          this.r = { url, cerrada: false }
          fuentes.push(this.r)
        }
        addEventListener() {}
        close() {
          this.r.cerrada = true
        }
      },
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const abiertasLocales = () => fuentes.filter((f) => !f.cerrada).map((f) => decodeURIComponent(f.url.split('canales=')[1]))

  it('si el worker saluda y puede, los canales van al worker y la pestaña no abre ninguna conexión', async () => {
    const { transporteNavegador } = await import('./vivo')
    const { ESPERA_WORKER_MS } = await import('./vivoNucleo')
    const t = transporteNavegador(() => {})
    t.pedir(['pedidos', 'vivo'])
    workers[0].responder({ t: 'listo', puede: true })
    vi.advanceTimersByTime(ESPERA_WORKER_MS * 2)
    expect(workers[0].enviados).toEqual([{ t: 'canales', canales: ['pedidos', 'vivo'] }])
    expect(fuentes).toHaveLength(0)
  })

  it('si el worker no puede abrir la conexión (Safari: sin EventSource en el worker), la pestaña abre la suya', async () => {
    const { transporteNavegador } = await import('./vivo')
    const t = transporteNavegador(() => {})
    t.pedir(['pedidos', 'vivo'])
    workers[0].responder({ t: 'listo', puede: false })
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertasLocales()).toEqual(['pedidos,vivo'])
    // Al worker le avisa que no pide nada y deja de hablarle.
    expect(workers[0].enviados.at(-1)).toEqual({ t: 'canales', canales: [] })
    expect(workers[0].cerrado).toBe(true)
    // Lo que pide después va a la conexión propia, y pagehide/pageshow la cierran y la reabren.
    t.pedir(['costos'])
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    t.pausar()
    expect(abiertasLocales()).toEqual([])
    t.reanudar()
    expect(abiertasLocales()).toEqual(['costos'])
  })

  it('si el worker no saluda a tiempo, la pestaña sigue con una conexión propia (y si saluda tarde, se lo ignora)', async () => {
    const { transporteNavegador } = await import('./vivo')
    const { ESPERA_WORKER_MS } = await import('./vivoNucleo')
    const recibidos: unknown[] = []
    const t = transporteNavegador((m) => recibidos.push(m))
    t.pedir(['vivo'])
    vi.advanceTimersByTime(ESPERA_WORKER_MS - 1)
    expect(fuentes).toHaveLength(0)
    vi.advanceTimersByTime(1 + DEMORA_JUNTAR_MS)
    expect(abiertasLocales()).toEqual(['vivo'])
    workers[0].responder({ t: 'listo', puede: true })
    workers[0].responder({ t: 'c', a: true })
    expect(recibidos).toEqual([])
  })

  it('si el script del worker no carga, la pestaña sigue con una conexión propia', async () => {
    const { transporteNavegador } = await import('./vivo')
    const t = transporteNavegador(() => {})
    t.pedir(['pedidos'])
    workers[0].onerror?.(new Event('error'))
    vi.advanceTimersByTime(DEMORA_JUNTAR_MS)
    expect(abiertasLocales()).toEqual(['pedidos'])
  })
})
