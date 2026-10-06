/**
 * La cola del chofer: lo que el servidor rechaza no se pierde en silencio, la jornada en borrador
 * deja lo hecho esperando, los lotes del GPS no pierden puntos ni se multiplican detrás de un envío
 * trabado, y salir de la jornada no corta lo que quedaba por mandar.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpChofer, PosicionChofer } from '@shared/chofer'

type Llamada = { url: string; token: string | null; cuerpo: unknown; status: number | null; responder: (status?: number, cuerpo?: unknown) => void; cortar: () => void }
type Respuesta = [number, unknown] | 'red' | null

/** Un servidor de mentira detrás de fetch: cada pedido espera a que la prueba lo conteste, salvo que conteste `auto`. */
function servidorFalso() {
  const llamadas: Llamada[] = []
  const pendientes: Llamada[] = []
  let auto: ((l: Llamada) => Respuesta) | null = null
  globalThis.fetch = ((url: string, init?: RequestInit) =>
    new Promise<Response>((ok, mal) => {
      const token = new Headers(init?.headers).get('Authorization')?.replace('Chofer ', '') ?? null
      const cuerpo = init?.body instanceof FormData ? init.body : typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      const l: Llamada = {
        url: String(url),
        token,
        cuerpo,
        status: null,
        responder: (status = 200, c = { ok: true }) => {
          l.status = status
          ok(new Response(JSON.stringify(c), { status, headers: { 'Content-Type': 'application/json' } }))
        },
        cortar: () => mal(new TypeError('Failed to fetch')),
      }
      llamadas.push(l)
      const r = auto?.(l) ?? null
      if (r === 'red') l.cortar()
      else if (r) l.responder(r[0], r[1])
      else pendientes.push(l)
    })) as typeof fetch
  return {
    llamadas,
    pendientes,
    automatico(fn: (l: Llamada) => Respuesta) {
      auto = fn
      for (const l of pendientes.splice(0)) {
        const r = fn(l)
        if (r === 'red') l.cortar()
        else if (r) l.responder(r[0], r[1])
        else pendientes.push(l)
      }
    },
  }
}

const ok: Respuesta = [200, { ok: true }]
const pos = (ts: number): PosicionChofer => ({ ts, lat: -34.6, lng: -58.4 })
const llegue = (id: string, paradaId = 7): OpChofer => ({ tipo: 'llegue', id, ts: 1_791_000_000_000, paradaId })
/** Los puntos que el servidor aceptó. */
const puntos = (ls: Llamada[]) => ls.filter((l) => l.url.endsWith('/posiciones') && l.status === 200).flatMap((l) => (l.cuerpo as { posiciones: PosicionChofer[] }).posiciones.map((p) => p.ts))
const tic = async (n: number) => {
  for (let i = 0; i < n; i++) await Promise.resolve()
}
async function hasta(cond: () => boolean) {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 0))
  expect(cond()).toBe(true)
}

// La cola es una sola por app: cada prueba con la suya y el almacén limpio (sin IndexedDB queda en memoria).
type ModCola = typeof import('./cola')
let cola: ModCola['cola']
let mod: ModCola
let almacen: typeof import('./almacen')
const original = globalThis.fetch

beforeEach(async () => {
  vi.resetModules()
  mod = await import('./cola')
  cola = mod.cola
  almacen = await import('./almacen')
})
afterEach(() => {
  vi.useRealTimers()
  globalThis.fetch = original
})

describe('cola del chofer: los lotes del GPS', () => {
  it.each([0, 1, 2, 3, 4, 5, 6, 8])('sumar puntos mientras arranca el envío no pierde ninguno (envío %i microtareas después)', async (n) => {
    const s = servidorFalso()
    // Sin señal: un lote de 3 puntos queda guardado esperando.
    s.automatico(() => 'red')
    cola.configurar('tok', 5)
    await cola.agregarPosiciones([pos(1), pos(2), pos(3)])
    await hasta(() => !cola.actual.enviando && cola.actual.sinConexion)
    // Vuelve la señal. Llegan 2 puntos más y, en el medio de guardarlos, salta el reintento.
    s.automatico(() => ok)
    const sumar = cola.agregarPosiciones([pos(4), pos(5)])
    await tic(n)
    cola.ahora()
    await sumar
    await hasta(() => !cola.actual.items.length && !cola.actual.enviando)
    expect(puntos(s.llamadas).sort()).toEqual([1, 2, 3, 4, 5])
    expect(await almacen.colaListar()).toEqual([])
  })

  it('detrás de un envío trabado, los lotes nuevos se juntan en uno (no uno por lote)', async () => {
    const s = servidorFalso()
    cola.configurar('tok', 5)
    await cola.agregar(llegue('op-llegue-1'))
    await hasta(() => s.pendientes.length === 1) // la llegada está saliendo y no contesta
    for (let i = 0; i < 6; i++) await cola.agregarPosiciones([pos(10 + i)])
    expect(cola.actual.items.map((x) => x.op.tipo)).toEqual(['llegue', 'posiciones'])
    const lote = cola.actual.items[1].op
    expect(lote.tipo === 'posiciones' && lote.posiciones.map((p) => p.ts)).toEqual([10, 11, 12, 13, 14, 15])
  })

  it('al lote que se está mandando no se le suman puntos (no se borran con él al confirmarse)', async () => {
    const s = servidorFalso()
    cola.configurar('tok', 5)
    await cola.agregarPosiciones([pos(1)])
    await hasta(() => s.pendientes.length === 1)
    await cola.agregarPosiciones([pos(2)])
    s.automatico(() => ok)
    await hasta(() => !cola.actual.items.length && !cola.actual.enviando)
    expect(puntos(s.llamadas)).toEqual([1, 2])
  })
})

describe('cola del chofer: lo que el servidor no acepta', () => {
  it('un rechazo (4xx) queda guardado y a la vista: no desaparece ni se ve "al día"', async () => {
    const s = servidorFalso()
    s.automatico(() => [422, { error: 'Marcaste todos los remitos como no entregados: usá "No pude entregar".' }])
    cola.configurar('tok', 5)
    await cola.agregar({ tipo: 'entregada', id: 'op-entrega-1', ts: 1, paradaId: 7, remitosNoEntregados: [70] })
    await hasta(() => !cola.actual.enviando && !cola.actual.items.length)
    expect(mod.rechazadasDeVerdad(cola.actual)).toHaveLength(1)
    expect(cola.actual.rechazadas[0].rechazo).toMatchObject({ tipo: 'rechazada', error: expect.stringContaining('No pude entregar') })
    // Sigue en el teléfono: al abrir la app de nuevo se vuelve a ver como rechazado (no como pendiente).
    const guardado = await almacen.colaListar()
    expect(guardado.map((x) => x.rechazo?.tipo)).toEqual(['rechazada'])
    const otra = new mod.Cola()
    await otra.iniciar()
    expect(otra.actual.rechazadas).toHaveLength(1)
    expect(otra.actual.items).toHaveLength(0)
  })

  it('lo rechazado se puede reintentar (sale si ya se acepta) o dar por visto', async () => {
    const s = servidorFalso()
    let aceptar = false
    s.automatico((l) => (l.url.endsWith('/api/chofer/jornada') ? [200, { estado: 'confirmada' }] : aceptar ? ok : [404, { error: 'Esa parada no es de tu jornada.' }]))
    cola.configurar('tok', 5)
    await cola.agregar(llegue('op-llegue-2'))
    await cola.agregar(llegue('op-llegue-3', 8))
    await hasta(() => !cola.actual.enviando && cola.actual.rechazadas.length === 2)
    aceptar = true
    await cola.reintentar(cola.actual.rechazadas[0].seq!)
    await hasta(() => !cola.actual.enviando && !cola.actual.items.length)
    expect(cola.actual.rechazadas).toHaveLength(1)
    await cola.olvidar(cola.actual.rechazadas[0].seq!)
    expect(cola.actual.rechazadas).toEqual([])
    expect(await almacen.colaListar()).toEqual([])
  })

  it('con la jornada vuelta a borrador (409) lo hecho espera guardado y sale cuando la reconfirman', async () => {
    vi.useFakeTimers()
    const s = servidorFalso()
    let estado = 'borrador'
    s.automatico((l) => {
      if (l.url.endsWith('/api/chofer/jornada')) return [200, { estado }]
      return estado === 'borrador' ? [409, { error: 'Esta jornada ya no está activa. Hablá con logística.' }] : ok
    })
    cola.configurar('tok', 5)
    await cola.agregar({ tipo: 'iniciar', id: 'op-iniciar-1', ts: 1 })
    await cola.agregar({ tipo: 'entregada', id: 'op-entrega-2', ts: 2, paradaId: 7 })
    await vi.advanceTimersByTimeAsync(0)
    expect(cola.actual.rechazadas).toEqual([])
    expect(cola.actual.items.map((x) => x.op.tipo)).toEqual(['iniciar', 'entregada'])
    expect(cola.actual.pausa).toEqual({ jornadaId: 5, estado: 'borrador' })
    // Logística reconfirma: al próximo intento sale todo, en orden.
    estado = 'confirmada'
    await vi.advanceTimersByTimeAsync(31_000)
    const ops = s.llamadas.filter((l) => !l.url.endsWith('/api/chofer/jornada'))
    expect(ops.slice(-2).map((l) => l.url)).toEqual(['/api/chofer/iniciar', '/api/chofer/paradas/7/entregada'])
    expect(cola.actual.items).toEqual([])
    expect(cola.actual.pausa).toBeNull()
  })

  it('si la foto no pasa (400), la entrega se guarda igual sin la foto y queda el aviso', async () => {
    const s = servidorFalso()
    s.automatico((l) => (l.cuerpo instanceof FormData ? [400, { error: 'El archivo no parece una foto.' }] : ok))
    cola.configurar('tok', 5)
    await cola.agregar({ tipo: 'entregada', id: 'op-entrega-3', ts: 3, paradaId: 7, receptor: 'Ana' }, new Blob(['no es una foto']))
    await hasta(() => !cola.actual.enviando && !cola.actual.items.length)
    expect(s.llamadas).toHaveLength(2)
    expect(s.llamadas[1].cuerpo).toMatchObject({ id: 'op-entrega-3', paradaId: 7, receptor: 'Ana' })
    expect(mod.rechazadasDeVerdad(cola.actual)).toEqual([])
    expect(cola.actual.rechazadas.map((x) => x.rechazo)).toEqual([{ tipo: 'sin_foto', error: 'El archivo no parece una foto.', ts: expect.any(Number) }])
  })
})

describe('cola del chofer: la sesión', () => {
  it('un 401 viejo no vence la sesión nueva (volver a poner el código no rebota a la pantalla del código)', async () => {
    const s = servidorFalso()
    s.automatico((l) => (l.token === 'viejo' ? [401, { error: 'El código de la jornada venció o no es válido. Volvé a ingresarlo.' }] : ok))
    cola.configurar('viejo', 5)
    await cola.agregar(llegue('op-llegue-4'))
    await hasta(() => !cola.actual.enviando && cola.vencida('viejo'))
    // El chofer pone el código y entra con un token nuevo: antes de que la cola se configure, la sesión nueva no está vencida.
    expect(cola.vencida('nuevo')).toBe(false)
    cola.configurar('nuevo', 5)
    await hasta(() => !cola.actual.enviando && !cola.actual.items.length)
    expect(cola.actual.tokenVencido).toBeNull()
    expect(s.llamadas.at(-1)?.token).toBe('nuevo')
  })

  it('después de "Salir" sin señal, lo que quedó se sigue mandando con su propio token', async () => {
    const s = servidorFalso()
    s.automatico(() => 'red')
    cola.configurar('tok-a', 5)
    await cola.agregar(llegue('op-llegue-5'))
    await hasta(() => !cola.actual.enviando && cola.actual.sinConexion)
    // Sale de la jornada sin señal; después vuelve la señal.
    cola.configurar(null, null)
    s.automatico(() => ok)
    cola.ahora()
    await hasta(() => !cola.actual.enviando && !cola.actual.items.length)
    expect(s.llamadas.at(-1)?.token).toBe('tok-a')
    expect(cola.actual.rechazadas).toEqual([])
  })
})
