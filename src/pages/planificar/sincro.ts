/**
 * El plan de un día en la pantalla Planificar y su sincronización con el servidor, a prueba de
 * carreras. Sin React (usePlan lo conecta con useSyncExternalStore): se prueba con vitest.
 *
 *  - La asignación de pantalla (con deshacer/rehacer) es la verdad del analista: se guarda entera
 *    (PUT) un rato después de cada cambio.
 *  - Todo lo que escribe en el plan (guardar, sumar/editar/sacar camiones, traer citaciones,
 *    confirmar, volver a borrador) y las puestas al día pasan por UNA cola: nunca hay dos escrituras
 *    a la vez y cada una sale con la versión que dejó la anterior.
 *  - La versión nunca baja: una respuesta más vieja que lo que ya se tiene sólo aporta datos
 *    (destinos, remitos), nunca la asignación ni los camiones.
 *  - Lo que devuelve el servidor se mezcla con lo que el analista tocó mientras tanto: los cambios
 *    sin guardar no se pierden ni se borra el historial.
 *  - Hay conflicto sólo si OTRA persona guardó una asignación distinta mientras había cambios sin
 *    guardar. Si la versión cambió por otra cosa (un camión editado, un guardado propio que no
 *    llegó a responder), se pone al día solo y vuelve a guardar.
 *  - Cerrada (el analista se fue a otra fecha o sección), guarda lo pendiente con un solo intento y
 *    no escribe nada más sola. Una pantalla nueva de la misma fecha carga recién cuando eso terminó
 *    (`despuesDe`): si no, ese guardado llegaría después con la versión de esta misma pestaña y el
 *    próximo guardado daría un conflicto falso.
 */
import type { JornadaPlan } from '@shared/optimizador/tipos'
import { asignacionDeParadas } from '@shared/planes/armar'
import type { PlanDia, Propuesta, RespuestaAsignacion, ResultadoConfirmar } from '@shared/planes/tipos'
import { ErrorApi } from '@/lib/api'
import { alinear, iguales, limpia, planConIdsDeParada, quitar, type Asig } from './modelo'

export type EstadoGuardado = 'guardado' | 'pendiente' | 'guardando' | 'error' | 'conflicto'
export type Historia = { pasado: Asig[]; presente: Asig; futuro: Asig[] }
export type Conflicto = { version: number | null; por?: string }
export type Metodo = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type Pedir = <T>(ruta: string, metodo?: Metodo, body?: unknown) => Promise<T>
/** Una escritura del plan por la cola (ver SincroPlan.mutar). */
export type Mutar = <T>(pedido: () => Promise<T>, diaDe?: (r: T) => PlanDia, origen?: 'propia' | 'forzar') => Promise<T>
export type Avisos = { info: (texto: string) => void; aviso: (texto: string) => void; error: (texto: string) => void }

/** Lo que se muestra (inmutable: cambia de objeto con cada cambio). */
export type FotoPlan = {
  dia: PlanDia | null
  error: string | null
  hist: Historia
  guardado: EstadoGuardado
  conflicto: Conflicto | null
  propuesta: Propuesta | null
}

/**
 * De dónde viene un plan del servidor:
 *  - 'forzar': se pone tal cual (al abrir, «ver lo suyo», después de confirmar o volver a borrador);
 *  - 'propia': la respuesta de una escritura nuestra (un camión sumado o editado);
 *  - 'ajena': una puesta al día (otro analista guardó, o el servidor tenía otra versión).
 */
type Origen = 'forzar' | 'propia' | 'ajena'

export type OpcionesSincro = {
  pedir: Pedir
  avisos: Avisos
  /** Cuánto se espera después de un cambio para guardar (ms). */
  esperaMs?: number
  /** Cuánto se espera para reintentar un guardado que falló por la red o el servidor (ms). */
  reintentoMs?: number
  /** Lo que tiene que terminar antes de la primera carga: lo que escribe la pantalla anterior de esta fecha. */
  despuesDe?: Promise<unknown>
}

const MAX_HISTORIA = 150
const SIN_GUARDAR = 'Hay cambios sin guardar: resolvé el aviso de arriba primero.'

const alinearHistoria = (h: Historia, jornadas: { id: number }[]): Historia => ({
  pasado: h.pasado.map((x) => alinear(x, jornadas)),
  presente: alinear(h.presente, jornadas),
  futuro: h.futuro.map((x) => alinear(x, jornadas)),
})

export class SincroPlan {
  private foto: FotoPlan = { dia: null, error: null, hist: { pasado: [], presente: [], futuro: [] }, guardado: 'guardado', conflicto: null, propuesta: null }
  private oyentes = new Set<() => void>()
  /** La última versión del plan que conocemos (nunca baja). */
  private version = 0
  /** Lo que sabemos que está guardado en el servidor (limpia). */
  private guardadoServidor: Asig = []
  private cola: Promise<unknown>
  /** Escrituras que no son el guardado de la asignación (camiones, confirmar) en la cola o en vuelo. */
  private escrituras = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private abierto = true
  private carga: Promise<unknown> | null = null
  /** La asignación sobre la que se pidió la propuesta que se está mostrando. */
  private propuestaBase: Asig | null = null
  private readonly esperaMs: number
  private readonly reintentoMs: number

  constructor(
    readonly fecha: string,
    private readonly o: OpcionesSincro,
  ) {
    this.esperaMs = o.esperaMs ?? 700
    this.reintentoMs = o.reintentoMs ?? 5000
    this.cola = o.despuesDe
      ? o.despuesDe.then(
          () => undefined,
          () => undefined,
        )
      : Promise.resolve()
  }

  // ───────────────────────── Lectura (para useSyncExternalStore)

  obtener = (): FotoPlan => this.foto

  suscribir = (oyente: () => void): (() => void) => {
    this.oyentes.add(oyente)
    return () => this.oyentes.delete(oyente)
  }

  /** La versión con la que sale la próxima escritura. */
  get versionActual(): number {
    return this.version
  }

  /** La asignación de pantalla en este momento (aunque React todavía no haya vuelto a dibujar). */
  asignacionActual(): Asig {
    return this.foto.hist.presente
  }

  private get editable(): boolean {
    return this.foto.dia?.plan.estado === 'borrador'
  }

  /** ¿Hay cambios de la asignación que el servidor todavía no tiene? */
  sucio(): boolean {
    return this.editable && !iguales(this.foto.hist.presente, this.guardadoServidor)
  }

  /**
   * ¿Se perdería algo si se cierra la pestaña ahora? (para preguntar antes de salir) Cambios de la
   * asignación sin guardar, o un camión o una confirmación que todavía no llegó al servidor. Una
   * lectura en vuelo (la carga, una puesta al día) no cuenta.
   */
  hayPendiente(): boolean {
    return this.sucio() || this.escrituras > 0
  }

  private poner(cambios: Partial<FotoPlan>): void {
    this.foto = { ...this.foto, ...cambios }
    for (const o of this.oyentes) o()
  }

  private avisar(tipo: keyof Avisos, texto: string): void {
    if (this.abierto) this.o.avisos[tipo](texto)
  }

  /** El estado del indicador según lo que haya. */
  private estadoGuardado(): EstadoGuardado {
    if (this.foto.conflicto) return 'conflicto'
    return this.sucio() ? 'pendiente' : 'guardado'
  }

  // ───────────────────────── Ciclo de vida

  /** Al montar la pantalla: carga el plan (una sola vez, aunque se monte dos veces). */
  abrir(): Promise<unknown> {
    this.abierto = true
    this.carga ??= this.cargar()
    return this.carga
  }

  /**
   * Al irse a otra fecha o sección: guarda lo pendiente (por la cola, un solo intento, sin avisos) y
   * no escribe nada más sola. Devuelve cuándo termina todo lo que estaba escribiendo.
   */
  cerrar(): Promise<void> {
    this.abierto = false
    this.cancelarTimer()
    void this.guardar()
    return this.terminado()
  }

  /** Cuándo termina lo que hay en la cola (nunca falla). */
  terminado(): Promise<void> {
    return this.cola.then(() => undefined)
  }

  /** Al cerrar la pestaña: lo que hay que mandar con keepalive (null si no hay nada). */
  cuerpoParaSalir(): { version: number; jornadas: Asig } | null {
    if (!this.sucio() || this.foto.conflicto) return null
    return { version: this.version, jornadas: limpia(this.foto.hist.presente) }
  }

  // ───────────────────────── La cola

  private encolar<T>(tarea: () => Promise<T>): Promise<T> {
    const t = this.cola.then(tarea)
    this.cola = t.catch(() => {})
    return t
  }

  /** Una escritura que no es el guardado de la asignación: cuenta para hayPendiente hasta que termina. */
  private encolarEscritura<T>(tarea: () => Promise<T>): Promise<T> {
    this.escrituras++
    const t = this.encolar(tarea)
    void t.then(
      () => this.escrituras--,
      () => this.escrituras--,
    )
    return t
  }

  private cancelarTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  // ───────────────────────── Lo que viene del servidor

  /** Trae el plan y lo pone tal cual (descarta lo que no se guardó). */
  cargar(): Promise<PlanDia | undefined> {
    return this.encolar(async () => {
      try {
        const d = await this.o.pedir<PlanDia>(`/api/planes/${this.fecha}`)
        this.aplicar(d, 'forzar')
        this.poner({ error: null })
        return d
      } catch (e) {
        this.poner({ error: (e as Error).message })
        return undefined
      }
    })
  }

  /**
   * Datos nuevos (destinos ubicados, remitos de Odoo) sin tocar la asignación ni los camiones. Si el
   * servidor tiene otra versión del plan, además se pone al día por la cola.
   */
  async refrescar(): Promise<PlanDia | undefined> {
    try {
      const d = await this.o.pedir<PlanDia>(`/api/planes/${this.fecha}`)
      this.mezclarDatos(d)
      if (d.plan.version > this.version) void this.sincronizar()
      return d
    } catch {
      return undefined // se reintenta con el próximo aviso
    }
  }

  /** Otro analista (u otra pestaña) guardó: si es una versión que no tenemos, ponerse al día. */
  avisoDeOtro(version: number, por?: string): void {
    if (version > this.version) void this.sincronizar(por)
  }

  /** Se pone al día con el servidor (por la cola, sin escrituras en vuelo). */
  sincronizar(por?: string): Promise<void> {
    return this.encolar(async () => {
      await this.sincronizarAhora(por)
    })
  }

  /** Devuelve si pudo traer el plan (si no, el próximo aviso o guardado lo vuelve a intentar). */
  private async sincronizarAhora(por?: string): Promise<boolean> {
    let d: PlanDia
    try {
      d = await this.o.pedir<PlanDia>(`/api/planes/${this.fecha}`)
    } catch {
      return false
    }
    this.aplicar(d, 'ajena', por)
    return true
  }

  /** Sólo los datos que no dependen de la versión del plan: destinos, remitos, depósito, parámetros. */
  private mezclarDatos(d: PlanDia): void {
    const prev = this.foto.dia
    if (!prev) return
    const misma = d.plan.version === prev.plan.version
    this.poner({
      dia: {
        ...prev,
        deposito: d.deposito,
        parametros: d.parametros,
        destinos: d.destinos,
        pedidos: d.pedidos,
        fueraDelMapa: d.fueraDelMapa,
        referencia: d.referencia,
        ...(misma ? { vehiculos: d.vehiculos } : {}),
      },
    })
  }

  /**
   * Pone un plan del servidor, mezclándolo con lo que hay en pantalla. Corre siempre dentro de la cola
   * (sin escrituras en vuelo): "lo guardado" es exactamente lo último que confirmó el servidor.
   */
  private aplicar(d: PlanDia, origen: Origen, por?: string): void {
    // Más vieja que lo que ya tenemos: sólo los datos.
    if (d.plan.version < this.version) return this.mezclarDatos(d)
    const h = this.foto.hist
    const servidor = limpia(asignacionDeParadas(d.jornadas, d.paradas))
    const anterior = alinear(this.guardadoServidor, d.jornadas)
    const presente = alinear(h.presente, d.jornadas)
    const borrador = d.plan.estado === 'borrador'
    // Cambios sin guardar de este analista.
    const locales = borrador && this.foto.dia?.plan.estado === 'borrador' && !iguales(presente, anterior)
    // Otra persona cambió la asignación (no es lo que teníamos guardado ni lo que tenemos en pantalla).
    const deOtro = !iguales(servidor, anterior) && !iguales(servidor, presente)

    if (origen !== 'forzar' && locales && deOtro) {
      // Conflicto de verdad: no se toca nada hasta que el analista elija.
      this.mezclarDatos(d)
      this.poner({ conflicto: { version: d.plan.version, por: por ?? this.foto.conflicto?.por }, guardado: 'conflicto' })
      return
    }

    this.version = Math.max(this.version, d.plan.version)
    this.guardadoServidor = servidor
    // Sin cambios locales (o forzado) manda lo del servidor; el historial se conserva si es lo mismo
    // que se ve. Con cambios locales se conservan (y se guardan con la versión nueva).
    const conservar = (origen !== 'forzar' && locales) || iguales(presente, servidor)
    const hist = conservar ? alinearHistoria(h, d.jornadas) : { pasado: [], presente: servidor, futuro: [] }
    const cambio = !iguales(hist.presente, h.presente)
    this.poner({ dia: d, hist, conflicto: null })
    this.poner({ guardado: this.estadoGuardado() })
    if (this.propuestaBase && !iguales(hist.presente, this.propuestaBase)) {
      this.descartarPropuesta()
      this.avisar('aviso', 'El plan cambió: descarté la propuesta. Pedila de nuevo si la necesitás.')
    }
    if (origen === 'ajena' && cambio) this.avisar('info', `${por ?? 'Otro analista'} actualizó el plan.`)
    if (this.sucio()) this.programar()
  }

  // ───────────────────────── Cambios de la asignación (con historial)

  /** Aplica un cambio a la asignación de pantalla. Devuelve si cambió algo. */
  cambiar(fn: (a: Asig) => Asig): boolean {
    if (!this.editable) return false
    const h = this.foto.hist
    const nuevo = fn(h.presente)
    if (nuevo === h.presente || JSON.stringify(nuevo) === JSON.stringify(h.presente)) return false
    this.poner({ hist: { pasado: [...h.pasado.slice(-MAX_HISTORIA), h.presente], presente: nuevo, futuro: [] } })
    this.programar()
    return true
  }

  deshacer(): void {
    const h = this.foto.hist
    if (!this.editable || !h.pasado.length) return
    this.poner({ hist: { pasado: h.pasado.slice(0, -1), presente: h.pasado[h.pasado.length - 1], futuro: [h.presente, ...h.futuro] } })
    this.programar()
  }

  rehacer(): void {
    const h = this.foto.hist
    if (!this.editable || !h.futuro.length) return
    this.poner({ hist: { pasado: [...h.pasado, h.presente], presente: h.futuro[0], futuro: h.futuro.slice(1) } })
    this.programar()
  }

  // ───────────────────────── Guardado

  private programar(espera = this.esperaMs): void {
    this.cancelarTimer()
    // Cerrada no se programa nada: lo pendiente ya se mandó al cerrar.
    if (!this.abierto) return
    if (!this.foto.conflicto) this.poner({ guardado: 'pendiente' })
    this.timer = setTimeout(() => {
      this.timer = null
      void this.guardar()
    }, espera)
  }

  /** Guarda lo pendiente (por la cola). */
  guardar(): Promise<void> {
    this.cancelarTimer()
    return this.encolar(() => this.guardarAhora())
  }

  /** Guarda ya lo pendiente y espera todo lo que estaba en la cola. Falla si queda algo sin guardar. */
  async guardarYa(): Promise<void> {
    await this.guardar()
    if (this.editable && (this.foto.conflicto || this.sucio())) throw new Error(SIN_GUARDAR)
  }

  /**
   * Vuelve a guardar la asignación aunque el servidor ya la tenga, para que recalcule y guarde las
   * ETAs y el dibujo (cambiaron los puntos o los tiempos de viaje). Si hay cambios sin guardar no
   * hace falta: el próximo guardado recalcula todo igual.
   */
  recalcular(): Promise<void> {
    return this.encolar(async () => {
      if (this.sucio()) return
      await this.guardarAhora({ forzar: true })
    })
  }

  /**
   * El guardado en sí: corre dentro de la cola. Con `forzar` se manda aunque no haya cambios;
   * `reintento` es el único reintento de una pantalla cerrada.
   */
  private async guardarAhora(o: { forzar?: boolean; reintento?: boolean } = {}): Promise<void> {
    if (!this.editable || this.foto.conflicto) return
    const asig = limpia(this.foto.hist.presente)
    if (!o.forzar && iguales(asig, this.guardadoServidor)) {
      this.poner({ guardado: this.estadoGuardado() })
      return
    }
    this.poner({ guardado: 'guardando' })
    try {
      const r = await this.o.pedir<RespuestaAsignacion>(`/api/planes/${this.fecha}/asignacion`, 'PUT', { version: this.version, jornadas: asig })
      this.version = Math.max(this.version, r.version)
      // Lo que el servidor no pudo planificar no queda en la pantalla (ni en el historial).
      const descartados = r.descartados ?? []
      this.guardadoServidor = descartados.length ? limpia(quitar(asig, descartados)) : asig
      const h = this.foto.hist
      const sinDescartados = (a: Asig) => (descartados.length ? quitar(a, descartados) : a)
      const dia = this.foto.dia
      this.poner({
        dia: dia && {
          ...dia,
          plan: { ...dia.plan, version: this.version },
          paradas: r.paradas,
          jornadas: dia.jornadas.map((j) => {
            const p: JornadaPlan | undefined = r.planes?.[j.id]
            return p ? { ...j, plan: planConIdsDeParada(p, j.id, r.paradas) } : j
          }),
        },
        hist: descartados.length ? { pasado: h.pasado.map(sinDescartados), presente: sinDescartados(h.presente), futuro: h.futuro.map(sinDescartados) } : h,
      })
      if (descartados.length && this.abierto) {
        this.avisar('aviso', `${descartados.length} destino(s) ya no se pueden planificar (entregados, anulados, sin punto o en otro plan): los saqué.`)
        void this.refrescar()
      }
      this.poner({ guardado: this.estadoGuardado() })
      // Lo que se tocó mientras se guardaba sale en el próximo guardado.
      if (this.sucio()) this.programar()
    } catch (e) {
      const status = e instanceof ErrorApi ? e.status : 0
      const version = this.version
      if ((status === 409 || status === 422) && (await this.sincronizarAhora())) {
        // Cambió la versión (o los camiones) en el servidor y ya nos pusimos al día. Si nadie más
        // tocó la asignación se vuelve a guardar sola; si sí, queda el conflicto para que elija.
        if (this.foto.conflicto || !this.sucio()) return
        if (this.version > version) {
          // Abierta, se vuelve a guardar en un rato; cerrada, una sola vez más y ya (sin temporizadores).
          if (this.abierto) return this.programar()
          if (!o.reintento) await this.guardarAhora({ reintento: true })
          return
        }
        // Misma versión y lo rechaza igual: no se insiste solo.
        this.poner({ guardado: 'error' })
        this.avisar('error', `No pude guardar: ${(e as Error).message}`)
      } else if (status >= 400 && status < 500 && status !== 409 && status !== 422) {
        // Lo que el servidor rechaza no se reintenta solo (el próximo cambio lo vuelve a intentar).
        this.poner({ guardado: 'error' })
        this.avisar('error', `No pude guardar: ${(e as Error).message}`)
      } else {
        // Sin conexión o el servidor falló: se reintenta en un rato (si la pantalla sigue abierta).
        this.poner({ guardado: 'error' })
        if (!this.abierto) return
        this.avisar('error', `No pude guardar: ${(e as Error).message}. Reintento en unos segundos.`)
        this.cancelarTimer()
        this.timer = setTimeout(() => {
          this.timer = null
          void this.guardar()
        }, this.reintentoMs)
      }
    }
  }

  // ───────────────────────── Otras escrituras del plan

  /**
   * Una escritura del plan que no es la asignación (sumar, editar o sacar un camión, traer
   * citaciones, volver a borrador). Va por la cola, después de guardar lo pendiente, y lo que devuelve
   * el servidor se mezcla con lo que el analista haya tocado mientras tanto.
   */
  mutar<T>(pedido: () => Promise<T>, diaDe: (r: T) => PlanDia = (r) => r as PlanDia, origen: 'propia' | 'forzar' = 'propia'): Promise<T> {
    this.cancelarTimer()
    return this.encolarEscritura(async () => {
      await this.guardarAhora()
      const r = await pedido()
      this.aplicar(diaDe(r), origen)
      return r
    })
  }

  /** Confirma el plan con la versión que dejó la última escritura (por la cola). */
  confirmar(): Promise<ResultadoConfirmar> {
    this.cancelarTimer()
    return this.encolarEscritura(async () => {
      await this.guardarAhora()
      if (this.foto.conflicto || this.sucio()) throw new Error(SIN_GUARDAR)
      try {
        return await this.o.pedir<ResultadoConfirmar>(`/api/planes/${this.fecha}/confirmar`, 'POST', { version: this.version })
      } catch (e) {
        if (e instanceof ErrorApi && e.status === 409) void this.sincronizar()
        throw e
      }
    })
  }

  // ───────────────────────── Conflicto

  /** «Ver lo suyo» (descarta lo mío) o «Guardar lo mío encima» (los camiones que sumó se mantienen). */
  resolverConflicto(como: 'suyo' | 'mio'): Promise<void> {
    const antes = this.foto.conflicto
    this.poner({ conflicto: null, guardado: 'pendiente' })
    return this.encolar(async () => {
      let d: PlanDia
      try {
        d = await this.o.pedir<PlanDia>(`/api/planes/${this.fecha}`)
      } catch (e) {
        this.poner({ conflicto: antes, guardado: antes ? 'conflicto' : this.estadoGuardado() })
        this.avisar('error', (e as Error).message)
        return
      }
      if (como === 'suyo') return this.aplicar(d, 'forzar')
      this.version = Math.max(this.version, d.plan.version)
      this.guardadoServidor = limpia(asignacionDeParadas(d.jornadas, d.paradas))
      this.poner({ dia: d, hist: alinearHistoria(this.foto.hist, d.jornadas) })
      await this.guardarAhora()
    })
  }

  // ───────────────────────── Propuesta del optimizador (vista previa)

  /** Llega una propuesta pedida sobre `base`. Si la asignación cambió mientras pensaba, no sirve. */
  proponer(p: Propuesta, base: Asig): boolean {
    if (!iguales(this.foto.hist.presente, base)) {
      this.avisar('aviso', 'Cambiaste el plan mientras se pensaba la propuesta: pedila de nuevo.')
      return false
    }
    this.propuestaBase = limpia(base)
    this.poner({ propuesta: p })
    return true
  }

  descartarPropuesta(): void {
    this.propuestaBase = null
    if (this.foto.propuesta) this.poner({ propuesta: null })
  }

  /** Aplica la propuesta (con deshacer) si el plan sigue como cuando se pidió. */
  aplicarPropuesta(): boolean {
    const p = this.foto.propuesta
    const base = this.propuestaBase
    this.descartarPropuesta()
    if (!p || !base) return false
    if (!iguales(this.foto.hist.presente, base)) {
      this.avisar('aviso', 'El plan cambió desde que pediste la propuesta: pedila de nuevo.')
      return false
    }
    return this.cambiar(() => alinear(p.asignacion, this.foto.dia?.jornadas ?? []))
  }
}
