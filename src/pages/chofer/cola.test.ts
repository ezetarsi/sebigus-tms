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
/** La jornada y el token con que el GPS de la web midió los puntos. */
const de5 = { jornadaId: 5, token: 'tok' }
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
    await cola.agregarPosiciones([pos(1), pos(2), pos(3)], de5)
    await hasta(() => !cola.actual.enviando && cola.actual.sinConexion)
    // Vuelve la señal. Llegan 2 puntos más y, en el medio de guardarlos, salta el reintento.
    s.automatico(() => ok)
    const sumar = cola.agregarPosiciones([pos(4), pos(5)], de5)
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
    for (let i = 0; i < 6; i++) await cola.agregarPosiciones([pos(10 + i)], de5)
    expect(cola.actual.items.map((x) => x.op.tipo)).toEqual(['llegue', 'posiciones'])
    const lote = cola.actual.items[1].op
    expect(lote.tipo === 'posiciones' && lote.posiciones.map((p) => p.ts)).toEqual([10, 11, 12, 13, 14, 15])
  })

  it('al lote que se está mandando no se le suman puntos (no se borran con él al confirmarse)', async () => {
    const s = servidorFalso()
    cola.configurar('tok', 5)
    await cola.agregarPosiciones([pos(1)], de5)
    await hasta(() => s.pendientes.length === 1)
    await cola.agregarPosiciones([pos(2)], de5)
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
    expect(cola.actual.pausas).toEqual([{ jornadaId: 5, estado: 'borrador', desde: expect.any(Number), hasta: expect.any(Number) }])
    // Logística reconfirma: al próximo intento sale todo, en orden.
    estado = 'confirmada'
    await vi.advanceTimersByTimeAsync(31_000)
    const ops = s.llamadas.filter((l) => !l.url.endsWith('/api/chofer/jornada'))
    expect(ops.slice(-2).map((l) => l.url)).toEqual(['/api/chofer/iniciar', '/api/chofer/paradas/7/entregada'])
    expect(cola.actual.items).toEqual([])
    expect(cola.actual.pausas).toEqual([])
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

describe('cola del chofer: la espera de una jornada que logística está cambiando', () => {
  /** El servidor según el token: en qué estado está la jornada de cada uno. */
  function servidorPorJornada(estados: Record<string, string>) {
    const s = servidorFalso()
    s.automatico((l) => {
      const estado = estados[l.token ?? '']
      if (l.url.endsWith('/api/chofer/jornada')) return [200, { estado }]
      return estado === 'borrador' || estado === 'cancelada' ? [409, { error: 'Esta jornada ya no está activa. Hablá con logística.' }] : ok
    })
    return s
  }
  const gasto = (id: string): OpChofer => ({ tipo: 'gasto', id, ts: 1, gasto: 'peaje', importe: 1850.5 })
  const enviadas = (ls: Llamada[]) => ls.filter((l) => l.status === 200 && !l.url.endsWith('/api/chofer/jornada')).map((l) => [l.token, l.url])

  it.each(['borrador', 'cancelada'])('lo de una jornada anterior (%s) no frena lo de la jornada que el chofer abrió después', async (estadoA) => {
    // Sin señal en la jornada A quedan Iniciar y un gasto.
    const s = servidorFalso()
    s.automatico(() => 'red')
    cola.configurar('tok-a', 1)
    await cola.agregar({ tipo: 'iniciar', id: 'op-iniciar-a', ts: 1 })
    await cola.agregar(gasto('op-gasto-a'))
    await hasta(() => !cola.actual.enviando && cola.actual.sinConexion)
    // Logística vuelve A a borrador (o saca el camión) y le da el código de B. El chofer sale y entra a B.
    const b = servidorPorJornada({ 'tok-a': estadoA, 'tok-b': 'confirmada' })
    cola.configurar(null, null)
    cola.configurar('tok-b', 2)
    await cola.agregar({ tipo: 'iniciar', id: 'op-iniciar-b', ts: 2 })
    await cola.agregar(llegue('op-llegue-b'))
    await hasta(() => !cola.actual.enviando && cola.actual.items.every((x) => x.jornadaId === 1))
    // Lo de B salió, con el token de B, aunque lo de A estaba antes en la cola.
    expect(enviadas(b.llamadas)).toEqual([
      ['tok-b', '/api/chofer/iniciar'],
      ['tok-b', '/api/chofer/paradas/7/llegue'],
    ])
    // Para la pantalla de B no hay espera (ni el chip ni la hoja de B dicen "Logística sacó este camión").
    expect(mod.pausaDe(cola.actual, 2)).toBeNull()
    if (estadoA === 'borrador') {
      // A puede volver a confirmarse: lo suyo espera guardado, sin frenar nada.
      expect(cola.actual.items.map((x) => x.op.id)).toEqual(['op-iniciar-a', 'op-gasto-a'])
      expect(mod.pausaDe(cola.actual, 1)?.estado).toBe('borrador')
      expect(mod.rechazadasDeVerdad(cola.actual)).toEqual([])
    } else {
      // Sacaron ese camión y el chofer ya está en otra jornada: no se espera para siempre, se muestra como no recibido.
      expect(cola.actual.items).toEqual([])
      expect(mod.rechazadasDeVerdad(cola.actual).map((x) => [x.op.id, x.rechazo?.error])).toEqual([
        ['op-iniciar-a', expect.stringContaining('sacó ese camión del plan')],
        ['op-gasto-a', expect.stringContaining('sacó ese camión del plan')],
      ])
    }
  })

  it('cuando reconfirman la jornada anterior, lo suyo sale con su token', async () => {
    vi.useFakeTimers()
    const estados: Record<string, string> = { 'tok-a': 'borrador', 'tok-b': 'confirmada' }
    const s = servidorPorJornada(estados)
    cola.configurar('tok-a', 1)
    await cola.agregar(gasto('op-gasto-a'))
    cola.configurar('tok-b', 2)
    await cola.agregar(llegue('op-llegue-b'))
    await vi.advanceTimersByTimeAsync(0)
    expect(cola.actual.items.map((x) => x.op.id)).toEqual(['op-gasto-a'])
    estados['tok-a'] = 'confirmada'
    await vi.advanceTimersByTimeAsync(mod.ESPERA_PAUSA + 1_000)
    expect(cola.actual.items).toEqual([])
    expect(enviadas(s.llamadas)).toEqual([
      ['tok-b', '/api/chofer/paradas/7/llegue'],
      ['tok-a', '/api/chofer/gastos'],
    ])
    expect(cola.actual.pausas).toEqual([])
  })

  it('la espera se borra si el próximo intento falla sin señal (no queda un "En espera" viejo)', async () => {
    vi.useFakeTimers()
    const s = servidorPorJornada({ tok: 'borrador' })
    cola.configurar('tok', 5)
    await cola.agregar({ tipo: 'iniciar', id: 'op-iniciar-2', ts: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(mod.pausaDe(cola.actual, 5)?.estado).toBe('borrador')
    // La reconfirman, pero justo se corta la señal.
    s.automatico(() => 'red')
    await vi.advanceTimersByTimeAsync(mod.ESPERA_PAUSA + 1_000)
    expect(cola.actual.sinConexion).toBe(true)
    expect(cola.actual.pausas).toEqual([])
    expect(cola.actual.items).toHaveLength(1)
  })

  it('la espera se borra si lo que esperaba vuelve rechazado (la parada pasó a otro camión)', async () => {
    vi.useFakeTimers()
    let reconfirmada = false
    const s = servidorFalso()
    s.automatico((l) => {
      if (l.url.endsWith('/api/chofer/jornada')) return [200, { estado: reconfirmada ? 'confirmada' : 'borrador' }]
      return reconfirmada ? [404, { error: 'Esa parada no es de tu jornada.' }] : [409, { error: 'Esta jornada ya no está activa. Hablá con logística.' }]
    })
    cola.configurar('tok', 5)
    await cola.agregar(llegue('op-llegue-6'))
    await vi.advanceTimersByTimeAsync(0)
    expect(mod.pausaDe(cola.actual, 5)).not.toBeNull()
    reconfirmada = true
    await vi.advanceTimersByTimeAsync(mod.ESPERA_PAUSA + 1_000)
    expect(cola.actual.pausas).toEqual([])
    expect(mod.rechazadasDeVerdad(cola.actual).map((x) => x.rechazo?.error)).toEqual(['Esa parada no es de tu jornada.'])
  })

  it('la pantalla ve que la reconfirmaron: deja de decir "en espera" y lo que esperaba sale ya', async () => {
    vi.useFakeTimers()
    const estados: Record<string, string> = { tok: 'borrador' }
    const s = servidorPorJornada(estados)
    cola.configurar('tok', 5)
    await cola.agregar({ tipo: 'iniciar', id: 'op-iniciar-3', ts: 1 })
    await vi.advanceTimersByTimeAsync(0)
    estados.tok = 'confirmada'
    cola.reanudar(5)
    expect(cola.actual.pausas).toEqual([])
    await vi.advanceTimersByTimeAsync(0)
    expect(cola.actual.items).toEqual([])
    expect(s.llamadas.at(-1)?.url).toBe('/api/chofer/iniciar')
  })

  it('con el chofer todavía en la jornada sacada del plan se espera (el camión puede volver), pero no para siempre', async () => {
    vi.useFakeTimers()
    servidorPorJornada({ tok: 'cancelada' })
    cola.configurar('tok', 5)
    await cola.agregar(gasto('op-gasto-5'))
    await vi.advanceTimersByTimeAsync(0)
    expect(mod.pausaDe(cola.actual, 5)?.estado).toBe('cancelada')
    await vi.advanceTimersByTimeAsync(mod.ESPERA_MAX_SACADA / 2)
    expect(cola.actual.items).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(mod.ESPERA_MAX_SACADA / 2 + mod.ESPERA_PAUSA + 1_000)
    expect(cola.actual.items).toEqual([])
    expect(cola.actual.pausas).toEqual([])
    expect(mod.rechazadasDeVerdad(cola.actual).map((x) => x.rechazo?.error)).toEqual([expect.stringContaining('sacó este camión del plan')])
  })
})

describe('cola del chofer: los últimos puntos del GPS de la web', () => {
  it('al Salir, los puntos que quedaban en el buffer se guardan y salen con el token de esa jornada', async () => {
    const s = servidorFalso()
    s.automatico(() => ok)
    cola.configurar('tok-a', 5)
    // "Salir": la cola se queda sin jornada antes de que la pantalla se cierre y el GPS suelte lo que tenía.
    cola.configurar(null, null)
    await cola.agregarPosiciones([pos(1), pos(2)], { jornadaId: 5, token: 'tok-a' })
    await hasta(() => !cola.actual.enviando && !cola.actual.items.length)
    expect(puntos(s.llamadas)).toEqual([1, 2])
    expect(s.llamadas.at(-1)?.token).toBe('tok-a')
  })

  it('con la jornada ya terminada (410) el lote no queda como "no recibido": lo de antes del fin se guardó', async () => {
    const s = servidorFalso()
    s.automatico((l) => (l.url.endsWith('/posiciones') ? [410, { error: 'Tu jornada terminó: el GPS ya no se manda.', guardadas: 2, despues: 1 }] : ok))
    cola.configurar('tok', 5)
    await cola.agregarPosiciones([pos(1), pos(2), pos(3)], de5)
    await hasta(() => !cola.actual.enviando && !cola.actual.items.length)
    expect(cola.actual.rechazadas).toEqual([])
    expect(await almacen.colaListar()).toEqual([])
  })

  it('no se juntan en un lote puntos de otro token (cada lote sale con el suyo)', async () => {
    const s = servidorFalso()
    s.automatico(() => 'red')
    cola.configurar(null, null)
    await cola.agregarPosiciones([pos(1)], { jornadaId: 5, token: 'tok-a' })
    await cola.agregarPosiciones([pos(2)], { jornadaId: 6, token: 'tok-b' })
    await cola.agregarPosiciones([pos(3)], { jornadaId: 6, token: 'tok-b' })
    await hasta(() => !cola.actual.enviando)
    expect(cola.actual.items.map((x) => [x.token, x.op.tipo === 'posiciones' && x.op.posiciones.length])).toEqual([
      ['tok-a', 1],
      ['tok-b', 2],
    ])
  })
})
