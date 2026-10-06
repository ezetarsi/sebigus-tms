/**
 * El plan en la pantalla Planificar contra un servidor de mentira que puede demorar las respuestas:
 * las carreras entre guardar, recargar, sumar/editar camiones, confirmar y lo que guarda otro
 * analista.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AsignacionJornada, PlanDia, ResultadoConfirmar } from '@shared/planes/tipos'
import { ErrorApi } from '@/lib/api'
import { limpia, quitar, sumar, type Asig } from './modelo'
import { SincroPlan, type Metodo } from './sincro'

const FECHA = '2026-10-06'
const BASE = `/api/planes/${FECHA}`

type Pedido = { metodo: Metodo; ruta: string; body: unknown }

/** El servidor del plan, en memoria. Calcula cada respuesta al LLEGAR el pedido; la puede entregar más tarde. */
class ServidorFalso {
  version = 1
  estado: 'borrador' | 'confirmado' = 'borrador'
  jornadas = [1, 2]
  asignacion: Asig = []
  /** Destinos que ya no se pueden planificar (los descarta al guardar). */
  noPlanificables = new Set<number>()
  pedidos: Pedido[] = []
  /** Métodos cuyas respuestas quedan retenidas hasta soltar(). */
  retener = new Set<Metodo>()
  private retenidas: { metodo: Metodo; soltar: () => void }[] = []
  /** Errores que da el próximo pedido de cada método. */
  private fallas = new Map<Metodo, number>()
  /** Sin conexión: todos los pedidos fallan (status 0, como api()). */
  sinRed = false

  pedir = async <T,>(ruta: string, metodo: Metodo = 'GET', body?: unknown): Promise<T> => {
    this.pedidos.push({ metodo, ruta, body: structuredClone(body) })
    if (this.sinRed) throw new ErrorApi('No hay conexión con el servidor.', 0)
    let respuesta: unknown
    let error: unknown
    const falla = this.fallas.get(metodo)
    if (falla !== undefined) {
      this.fallas.delete(metodo)
      error = new ErrorApi(`Error ${falla}`, falla)
    } else {
      try {
        respuesta = structuredClone(this.atender(ruta, metodo, body as Record<string, unknown>))
      } catch (e) {
        error = e
      }
    }
    if (this.retener.has(metodo)) await new Promise<void>((soltar) => this.retenidas.push({ metodo, soltar }))
    if (error) throw error
    return respuesta as T
  }

  /** Entrega la respuesta retenida más vieja (de ese método). */
  soltar(metodo?: Metodo): void {
    const i = this.retenidas.findIndex((r) => !metodo || r.metodo === metodo)
    if (i < 0) throw new Error(`no hay respuestas retenidas de ${metodo}`)
    this.retenidas.splice(i, 1)[0].soltar()
  }

  fallar(metodo: Metodo, status: number): void {
    this.fallas.set(metodo, status)
  }

  cuantos(metodo: Metodo, ruta = ''): number {
    return this.pedidos.filter((p) => p.metodo === metodo && p.ruta.endsWith(ruta)).length
  }

  /** Lo que guardó otro analista directo en el servidor. */
  otroGuarda(asig: Asig): void {
    this.asignacion = asig
    this.version++
  }

  private paradas() {
    return this.asignacion.flatMap((a) =>
      a.vueltas.flatMap((v, vi) =>
        v.map((it, oi) => ({ id: a.jornadaId * 1000 + it.destinoId, jornadaId: a.jornadaId, destinoId: it.destinoId, vuelta: vi + 1, orden: oi + 1, fija: !!it.fija, ordenFijo: !!it.ordenFijo, etaLlegada: null, etaSalida: null, estado: 'pendiente' })),
      ),
    )
  }

  dia(): PlanDia {
    return {
      plan: { id: 1, fecha: FECHA, estado: this.estado, version: this.version, confirmado: null, confirmadoPor: null, historico: false },
      deposito: { id: 1, nombre: 'PLS', direccion: '', lat: -34.67, lng: -58.42 },
      parametros: { inicioMin: 420, pagasMin: 480, extraMaxMin: 0, capacidadBultos: 300, costoServicio: 0, pctHoraExtra: 10, vueltasMax: 2, trafico: [], optimizarMs: 100 },
      jornadas: this.jornadas.map((id) => ({ id, plan: null, color: '#df1484', finModo: 'ultima_entrega' })),
      referencia: [],
      paradas: this.paradas(),
      destinos: [10, 11, 12, 13, 14].map((id) => ({ id, lat: -34.6, lng: -58.4, remitos: 1 })),
      pedidos: [],
      fueraDelMapa: [],
      vehiculos: [],
      arranco: false,
    } as unknown as PlanDia
  }

  private atender(ruta: string, metodo: Metodo, body: Record<string, unknown>): unknown {
    if (metodo === 'GET' && ruta === BASE) return this.dia()
    if (metodo === 'PUT' && ruta === `${BASE}/asignacion`) {
      if (this.estado !== 'borrador') throw new ErrorApi('El plan ya está confirmado: volvelo a borrador para cambiarlo.', 409)
      if (body.version !== this.version) throw new ErrorApi('Otro analista cambió el plan mientras lo editabas.', 409, { version: this.version })
      const pedida = body.jornadas as AsignacionJornada[]
      if (pedida.some((a) => !this.jornadas.includes(a.jornadaId))) throw new ErrorApi('Hay un camión que ya no está en el plan. Recargá la pantalla.', 422)
      const descartados = pedida.flatMap((a) => a.vueltas.flat().map((it) => it.destinoId)).filter((d) => this.noPlanificables.has(d))
      this.asignacion = this.jornadas.map((id) => {
        const a = pedida.find((x) => x.jornadaId === id)
        return { jornadaId: id, vueltas: (a?.vueltas ?? []).map((v) => v.filter((it) => !this.noPlanificables.has(it.destinoId))).filter((v) => v.length) }
      })
      this.version++
      return { version: this.version, planes: {}, paradas: this.paradas(), descartados }
    }
    if (metodo === 'POST' && ruta === `${BASE}/jornadas`) {
      this.jornadas.push(Math.max(...this.jornadas) + 1)
      this.version++
      return this.dia()
    }
    if (metodo === 'PATCH' && ruta.startsWith(`${BASE}/jornadas/`)) {
      this.version++
      return this.dia()
    }
    if (metodo === 'DELETE' && ruta.startsWith(`${BASE}/jornadas/`)) {
      const id = Number(ruta.split('/').pop())
      this.jornadas = this.jornadas.filter((j) => j !== id)
      this.asignacion = this.asignacion.filter((a) => a.jornadaId !== id)
      this.version++
      return this.dia()
    }
    if (metodo === 'POST' && ruta === `${BASE}/confirmar`) {
      if (body.version !== this.version) throw new ErrorApi('Otro analista cambió el plan mientras lo editabas.', 409, { version: this.version })
      this.estado = 'confirmado'
      this.version++
      return { jornadas: [], odoo: { escrito: false, motivo: 'apagado' } }
    }
    throw new Error(`ruta desconocida: ${metodo} ${ruta}`)
  }
}

const avisos = { info: [] as string[], aviso: [] as string[], error: [] as string[] }

function nueva(srv: ServidorFalso, despuesDe?: Promise<unknown>) {
  return new SincroPlan(FECHA, {
    pedir: srv.pedir,
    avisos: { info: (t) => avisos.info.push(t), aviso: (t) => avisos.aviso.push(t), error: (t) => avisos.error.push(t) },
    esperaMs: 700,
    reintentoMs: 5000,
    despuesDe,
  })
}

async function crear(preparar?: (srv: ServidorFalso) => void) {
  const srv = new ServidorFalso()
  preparar?.(srv)
  const s = nueva(srv)
  await s.abrir()
  return { srv, s }
}

/** Deja correr los temporizadores y las promesas. */
const esperar = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

/** Los destinos de cada jornada en pantalla, por vuelta. */
const enPantalla = (s: SincroPlan) => Object.fromEntries(s.obtener().hist.presente.map((a) => [a.jornadaId, a.vueltas.map((v) => v.map((it) => it.destinoId))]))
const enServidor = (srv: ServidorFalso) => Object.fromEntries(srv.asignacion.map((a) => [a.jornadaId, a.vueltas.map((v) => v.map((it) => it.destinoId))]))
const sumarA = (s: SincroPlan, jornadaId: number, ...ids: number[]) => s.cambiar((a) => sumar(a, jornadaId, 0, ids).asig)
const conflictos = (srv: ServidorFalso) => srv.pedidos.filter((p) => p.metodo === 'PUT').length

beforeEach(() => {
  vi.useFakeTimers()
  avisos.info = []
  avisos.aviso = []
  avisos.error = []
})
afterEach(() => {
  vi.useRealTimers()
})

describe('guardado automático', () => {
  it('guarda un rato después del cambio, con la versión que tiene', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10, 11)
    expect(s.obtener().guardado).toBe('pendiente')
    await esperar(700)
    expect(enServidor(srv)).toEqual({ 1: [[10, 11]], 2: [] })
    expect(s.obtener().guardado).toBe('guardado')
    expect(s.versionActual).toBe(2)
  })

  it('dos guardados que esperan al mismo PUT en vuelo no salen juntos con la misma versión', async () => {
    const { srv, s } = await crear()
    srv.retener.add('PUT')
    sumarA(s, 1, 10)
    await esperar(700) // sale el PUT A y queda en vuelo
    sumarA(s, 1, 11)
    await esperar(700) // el guardado B espera a A
    sumarA(s, 1, 12)
    const ya = s.guardarYa() // y otro más que espera
    await esperar(700)
    expect(srv.cuantos('PUT')).toBe(1)
    srv.soltar('PUT')
    await esperar()
    // B sale después de A, con la versión que dejó A y lo último de la pantalla.
    expect(srv.cuantos('PUT')).toBe(2)
    expect(srv.pedidos.filter((p) => p.metodo === 'PUT').map((p) => (p.body as { version: number }).version)).toEqual([1, 2])
    srv.soltar('PUT')
    await esperar()
    await ya
    expect(srv.cuantos('PUT')).toBe(2)
    expect(s.obtener().conflicto).toBeNull()
    expect(enServidor(srv)).toEqual({ 1: [[10, 11, 12]], 2: [] })
  })

  it('lo que el servidor descarta al guardar sale de la pantalla y no se vuelve a mandar', async () => {
    const { srv, s } = await crear((x) => x.noPlanificables.add(12))
    sumarA(s, 1, 10, 12)
    await esperar(700)
    expect(avisos.aviso[0]).toMatch(/1 destino\(s\) ya no se pueden planificar/)
    expect(enPantalla(s)).toEqual({ 1: [[10]], 2: [] })
    expect(s.sucio()).toBe(false)
    expect(s.obtener().guardado).toBe('guardado')
    // No queda guardando en vano cada vez.
    await esperar(10_000)
    expect(srv.cuantos('PUT')).toBe(1)
    expect(avisos.aviso).toHaveLength(1)
  })

  it('un 4xx que no es de versión no se reintenta solo en un bucle', async () => {
    const { srv, s } = await crear()
    srv.fallar('PUT', 400)
    sumarA(s, 1, 10)
    await esperar(700)
    expect(s.obtener().guardado).toBe('error')
    await esperar(30_000)
    expect(srv.cuantos('PUT')).toBe(1)
    expect(avisos.error).toHaveLength(1)
  })

  it('sin conexión, reintenta en unos segundos', async () => {
    const { srv, s } = await crear()
    srv.fallar('PUT', 0)
    sumarA(s, 1, 10)
    await esperar(700)
    expect(s.obtener().guardado).toBe('error')
    await esperar(5000)
    expect(s.obtener().guardado).toBe('guardado')
    expect(enServidor(srv)).toEqual({ 1: [[10]], 2: [] })
  })

  it('una parada armada en pantalla es igual a la que devuelve el servidor (fija/ordenFijo explícitos)', async () => {
    const { s } = await crear((x) => {
      x.asignacion = [{ jornadaId: 1, vueltas: [[{ destinoId: 10, fija: false, ordenFijo: false }]] }]
    })
    // Sacar el 10 y volver a ponerlo: en pantalla queda { destinoId: 10 } a secas, que es lo mismo
    // que tiene el servidor: no hay nada para guardar.
    s.cambiar((a) => quitar(a, [10]))
    s.cambiar((a) => sumar(a, 1, 0, [10]).asig)
    expect(s.asignacionActual()[0].vueltas[0][0]).toEqual({ destinoId: 10 })
    expect(s.sucio()).toBe(false)
  })
})

describe('respuestas viejas', () => {
  it('un GET que leyó antes de un guardado propio y llega después no baja la versión ni borra lo guardado', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.retener.add('GET')
    const refresco = s.refrescar() // el GET lee la versión 1, sin el 10
    srv.retener.delete('GET')
    await esperar(700) // sale el PUT: versión 2
    expect(s.versionActual).toBe(2)
    srv.soltar('GET') // llega tarde la respuesta vieja
    await refresco
    await esperar()
    expect(enPantalla(s)).toEqual({ 1: [[10]], 2: [] })
    expect(s.versionActual).toBe(2)
    expect(s.obtener().dia!.plan.version).toBe(2)
    // El próximo cambio se guarda bien, sin conflicto falso.
    sumarA(s, 1, 11)
    await esperar(700)
    expect(s.obtener().conflicto).toBeNull()
    expect(enServidor(srv)).toEqual({ 1: [[10, 11]], 2: [] })
  })

  it('refrescar trae los destinos nuevos sin tocar la asignación ni los camiones', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.retener.add('PUT')
    await esperar(700)
    const d = await s.refrescar()
    expect(d).toBeTruthy()
    expect(enPantalla(s)).toEqual({ 1: [[10]], 2: [] })
    srv.soltar('PUT')
    await esperar()
    expect(s.obtener().guardado).toBe('guardado')
  })
})

describe('otro analista guardó', () => {
  it('sin cambios propios: trae lo suyo y avisa', async () => {
    const { srv, s } = await crear()
    srv.otroGuarda([{ jornadaId: 2, vueltas: [[{ destinoId: 11 }]] }])
    s.avisoDeOtro(srv.version, 'Beto')
    await esperar()
    expect(enPantalla(s)).toEqual({ 1: [], 2: [[11]] })
    expect(s.versionActual).toBe(2)
    expect(avisos.info).toEqual(['Beto actualizó el plan.'])
    expect(s.obtener().conflicto).toBeNull()
  })

  it('los clics hechos mientras viaja la recarga no se pierden en silencio: queda el conflicto para elegir', async () => {
    const { srv, s } = await crear()
    srv.otroGuarda([{ jornadaId: 2, vueltas: [[{ destinoId: 11 }]] }])
    srv.retener.add('GET')
    s.avisoDeOtro(srv.version, 'Beto')
    await esperar()
    sumarA(s, 1, 10) // mientras viaja el GET
    srv.soltar('GET')
    await esperar(700)
    expect(enPantalla(s)).toEqual({ 1: [[10]], 2: [] })
    expect(s.obtener().conflicto).toEqual({ version: 2, por: 'Beto' })
    // Mientras no elija, no se manda nada que pise lo del otro.
    expect(srv.cuantos('PUT')).toBe(0)
    srv.retener.delete('GET')
    await s.resolverConflicto('mio')
    await esperar()
    expect(enServidor(srv)).toEqual({ 1: [[10]], 2: [] })
    expect(s.obtener().guardado).toBe('guardado')
  })

  it('si sólo cambió un camión (no la asignación), lo mío se guarda encima sin conflicto', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.version++ // otro analista editó la hora de un camión
    await esperar(700) // el PUT da 409…
    await esperar()
    // …se pone al día solo y vuelve a guardar.
    await esperar(700)
    expect(s.obtener().conflicto).toBeNull()
    expect(enServidor(srv)).toEqual({ 1: [[10]], 2: [] })
    expect(s.versionActual).toBe(srv.version)
  })

  it('«ver lo suyo» descarta lo mío', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.otroGuarda([{ jornadaId: 2, vueltas: [[{ destinoId: 11 }]] }])
    await esperar(700)
    await esperar()
    expect(s.obtener().conflicto).not.toBeNull()
    await s.resolverConflicto('suyo')
    expect(enPantalla(s)).toEqual({ 1: [], 2: [[11]] })
    expect(s.sucio()).toBe(false)
  })
})

describe('camiones (sumar, editar, sacar, citaciones)', () => {
  const sumarCamion = (srv: ServidorFalso, s: SincroPlan) => s.mutar(() => srv.pedir<PlanDia>(`${BASE}/jornadas`, 'POST', { vehiculoId: 9 }))

  it('sumar un camión guarda antes lo pendiente y no lo pierde aunque el guardado hubiera fallado', async () => {
    const { srv, s } = await crear()
    srv.fallar('PUT', 500)
    sumarA(s, 1, 10, 11)
    await esperar(700)
    expect(s.obtener().guardado).toBe('error')
    await sumarCamion(srv, s)
    await esperar()
    expect(enPantalla(s)).toEqual({ 1: [[10, 11]], 2: [], 3: [] })
    expect(enServidor(srv)).toEqual({ 1: [[10, 11]], 2: [] })
    expect(s.sucio()).toBe(false)
  })

  it('editar un camión no borra el deshacer', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    sumarA(s, 1, 11)
    await esperar(700)
    await s.mutar(() => srv.pedir<PlanDia>(`${BASE}/jornadas/1`, 'PATCH', { inicioMin: 450 }))
    expect(s.obtener().hist.pasado.length).toBeGreaterThan(0)
    s.deshacer()
    expect(enPantalla(s)).toEqual({ 1: [[10]], 2: [] })
  })

  it('lo que se conecta en el mapa mientras se traen las citaciones no se pierde ni da conflicto', async () => {
    const { srv, s } = await crear()
    srv.retener.add('POST')
    const citaciones = s.mutar(() => srv.pedir<{ dia: PlanDia }>(`${BASE}/jornadas`, 'POST', {}), (r) => r as unknown as PlanDia)
    await esperar()
    sumarA(s, 1, 10) // mientras Odoo tarda
    await esperar(700)
    sumarA(s, 2, 11)
    srv.soltar('POST')
    await citaciones
    await esperar(700)
    expect(enPantalla(s)).toEqual({ 1: [[10]], 2: [[11]], 3: [] })
    expect(enServidor(srv)).toEqual({ 1: [[10]], 2: [[11]], 3: [] })
    expect(s.obtener().conflicto).toBeNull()
    expect(s.obtener().hist.pasado).toHaveLength(2)
    // Ningún PUT salió con una versión vieja.
    expect(conflictos(srv)).toBe(1)
  })

  it('sacar un camión conserva lo pendiente de los otros', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    sumarA(s, 2, 11)
    await s.mutar(() => srv.pedir<PlanDia>(`${BASE}/jornadas/2`, 'DELETE'))
    await esperar(700)
    expect(enPantalla(s)).toEqual({ 1: [[10]] })
    expect(enServidor(srv)).toEqual({ 1: [[10]] })
  })
})

describe('confirmar', () => {
  it('después de escribir el chofer, confirma con la versión nueva (sin 409 «Otro analista…»)', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.retener.add('PATCH')
    // El blur del campo Chofer sale en el mousedown del botón; el clic, en el mouseup.
    const chofer = s.mutar(() => srv.pedir<PlanDia>(`${BASE}/jornadas/1`, 'PATCH', { choferNombre: 'Juan' }))
    const confirmado = s.confirmar()
    await esperar()
    srv.soltar('PATCH')
    await chofer
    const r: ResultadoConfirmar = await confirmado
    expect(r).toBeTruthy()
    expect(srv.estado).toBe('confirmado')
    const body = srv.pedidos.find((p) => p.ruta.endsWith('/confirmar'))!.body as { version: number }
    expect(body.version).toBe(3) // 1 → PUT 2 → PATCH 3
  })

  it('no confirma si quedó algo sin guardar', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.otroGuarda([{ jornadaId: 2, vueltas: [[{ destinoId: 11 }]] }])
    await expect(s.confirmar()).rejects.toThrow(/cambios sin guardar/)
    expect(srv.estado).toBe('borrador')
  })
})

describe('al salir de la pestaña', () => {
  it('sin nada para guardar no pregunta, aunque haya una puesta al día en vuelo', async () => {
    const { srv, s } = await crear()
    srv.retener.add('GET')
    void s.sincronizar()
    await esperar()
    expect(s.hayPendiente()).toBe(false)
    srv.soltar('GET')
    await esperar()
  })

  it('pregunta mientras un camión que se sumó todavía no llegó al servidor', async () => {
    const { srv, s } = await crear()
    srv.retener.add('POST')
    const sumado = s.mutar(() => srv.pedir<PlanDia>(`${BASE}/jornadas`, 'POST', {}))
    await esperar()
    expect(s.hayPendiente()).toBe(true)
    srv.soltar('POST')
    await sumado
    expect(s.hayPendiente()).toBe(false)
  })

  it('preguntar no manda nada; si el guardado de salida llegó y la página siguió, no hay conflicto falso', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    // beforeunload: sólo se pregunta.
    expect(s.hayPendiente()).toBe(true)
    expect(srv.cuantos('PUT')).toBe(0)
    // pagehide mandó lo pendiente con keepalive, pero la página volvió (bfcache).
    const cuerpo = s.cuerpoParaSalir()!
    await srv.pedir('/api/planes/2026-10-06/asignacion', 'PUT', cuerpo)
    await esperar(700)
    await esperar()
    expect(s.obtener().conflicto).toBeNull()
    expect(s.obtener().guardado).toBe('guardado')
    expect(s.versionActual).toBe(2)
  })
})

describe('al irse a otra fecha o sección (pantalla cerrada)', () => {
  it('guarda lo pendiente con un solo intento: sin red, no sigue reintentando sola', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.sinRed = true
    await s.cerrar()
    await esperar(60_000)
    expect(srv.cuantos('PUT')).toBe(1)
    expect(avisos.error).toEqual([])
  })

  it('una puesta al día que llega cerrada y choca con lo de otro no pisa nada, no avisa ni reintenta', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.otroGuarda([{ jornadaId: 2, vueltas: [[{ destinoId: 11 }]] }])
    srv.retener.add('GET')
    void s.sincronizar('Beto')
    await esperar()
    void s.cerrar() // el guardado de cierre queda detrás de la puesta al día
    srv.soltar('GET')
    await esperar(60_000)
    expect(srv.cuantos('PUT')).toBe(0)
    expect(enServidor(srv)).toEqual({ 2: [[11]] })
    expect([...avisos.info, ...avisos.aviso, ...avisos.error]).toEqual([])
  })

  it('si otro sólo editó un camión mientras se cerraba, reintenta una vez con la versión nueva', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.version++ // otro editó un camión (no la asignación)
    await s.cerrar()
    expect(srv.cuantos('PUT')).toBe(2)
    expect(enServidor(srv)).toEqual({ 1: [[10]], 2: [] })
  })

  it('al volver a la misma fecha, la pantalla nueva carga después de lo que guardaba la anterior (sin conflicto falso)', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    srv.retener.add('PUT')
    const fin = s.cerrar()
    await esperar()
    // Vuelve a la fecha mientras el guardado de la pantalla anterior sigue en vuelo.
    const s2 = nueva(srv, fin)
    const abierta = s2.abrir()
    await esperar()
    expect(srv.cuantos('GET')).toBe(1) // sólo la carga de la primera: la nueva espera
    srv.retener.delete('PUT')
    srv.soltar('PUT')
    await abierta
    expect(s2.versionActual).toBe(2)
    expect(enPantalla(s2)).toEqual({ 1: [[10]], 2: [] })
    // Lo que toca ahora se guarda sin «Otro analista actualizó el plan».
    sumarA(s2, 2, 11)
    await esperar(700)
    expect(s2.obtener().conflicto).toBeNull()
    expect(enServidor(srv)).toEqual({ 1: [[10]], 2: [[11]] })
  })
})

describe('recalcular (ETAs viejas en lo guardado)', () => {
  it('vuelve a mandar la misma asignación para que el servidor rehaga las ETAs, sin conflicto', async () => {
    const { srv, s } = await crear((x) => {
      x.asignacion = [{ jornadaId: 1, vueltas: [[{ destinoId: 10, fija: false, ordenFijo: false }]] }]
    })
    await s.recalcular()
    expect(srv.cuantos('PUT')).toBe(1)
    expect(srv.version).toBe(2)
    expect(s.versionActual).toBe(2)
    expect(s.obtener().guardado).toBe('guardado')
    expect(s.obtener().conflicto).toBeNull()
  })

  it('con cambios sin guardar no manda nada aparte (el guardado normal recalcula todo)', async () => {
    const { srv, s } = await crear()
    sumarA(s, 1, 10)
    await s.recalcular()
    expect(srv.cuantos('PUT')).toBe(0)
    await esperar(700)
    expect(srv.cuantos('PUT')).toBe(1)
  })

  it('si otro guardó antes, no insiste (su guardado ya recalculó)', async () => {
    const { srv, s } = await crear()
    srv.otroGuarda([{ jornadaId: 2, vueltas: [[{ destinoId: 11 }]] }])
    await s.recalcular()
    await esperar(10_000)
    expect(srv.cuantos('PUT')).toBe(1)
    expect(s.obtener().conflicto).toBeNull()
    expect(enPantalla(s)).toEqual({ 1: [], 2: [[11]] })
  })
})

describe('propuesta del optimizador', () => {
  const propuesta = (asignacion: Asig) => ({ modo: 'completar' as const, asignacion, antes: {} as never, despues: {} as never, sinAsignar: [], ms: 1, iteraciones: 1 })

  it('si la asignación cambió mientras pensaba, no se muestra', async () => {
    const { s } = await crear()
    const base = s.asignacionActual()
    sumarA(s, 1, 10)
    expect(s.proponer(propuesta([{ jornadaId: 1, vueltas: [[{ destinoId: 11 }]] }]), base)).toBe(false)
    expect(s.obtener().propuesta).toBeNull()
  })

  it('si otro analista cambió el plan con la propuesta en pantalla, se descarta (no pisa lo suyo)', async () => {
    const { srv, s } = await crear()
    s.proponer(propuesta([{ jornadaId: 1, vueltas: [[{ destinoId: 11 }]] }]), s.asignacionActual())
    srv.otroGuarda([{ jornadaId: 2, vueltas: [[{ destinoId: 12 }]] }])
    s.avisoDeOtro(srv.version, 'Beto')
    await esperar()
    expect(s.obtener().propuesta).toBeNull()
    expect(s.aplicarPropuesta()).toBe(false)
    expect(enPantalla(s)).toEqual({ 1: [], 2: [[12]] })
  })

  it('aplicada, se alinea con los camiones del plan (uno que ya no está no rompe el guardado)', async () => {
    const { srv, s } = await crear()
    const p = propuesta([
      { jornadaId: 1, vueltas: [[{ destinoId: 10 }]] },
      { jornadaId: 99, vueltas: [[{ destinoId: 11 }]] },
    ])
    s.proponer(p, s.asignacionActual())
    expect(s.aplicarPropuesta()).toBe(true)
    await esperar(700)
    expect(enServidor(srv)).toEqual({ 1: [[10]], 2: [] })
    expect(s.obtener().guardado).toBe('guardado')
    expect(limpia(s.asignacionActual()).map((a) => a.jornadaId)).toEqual([1, 2])
  })
})
