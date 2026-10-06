/**
 * La cola de lo que el chofer hizo y falta mandar. Todo pasa por acá (con o sin señal): se guarda en
 * el teléfono, se manda en orden y, si no hay conexión, se reintenta solo (cada vez más espaciado,
 * y enseguida cuando vuelve la señal). Cada acción lleva su id: si llegó pero no supimos la
 * respuesta, reenviarla no duplica nada.
 *
 * Nada se pierde en silencio:
 *  - Lo que el servidor rechaza queda guardado y a la vista (con el motivo) hasta que el chofer lo
 *    ve: puede reintentarlo o darlo por visto.
 *  - Si logística volvió la jornada a borrador (o la sacó), lo hecho espera en el teléfono y se
 *    manda cuando la vuelvan a confirmar, en vez de tirarse con el 409.
 *  - Si la foto no pasa (no parece una foto, muy grande), la entrega se manda igual sin la foto y
 *    se avisa.
 *  - Cada acción guarda el token con el que se hizo: si el chofer sale de la jornada sin señal, lo
 *    que quedó se sigue mandando solo.
 */
import { useSyncExternalStore } from 'react'
import { api, ErrorApi } from '@/lib/api'
import { OPS_CON_FOTO, rutaDeOp, type MiJornada, type OpChofer, type PosicionChofer } from '@shared/chofer'
import { colaActualizar, colaAgregar, colaListar, colaQuitar, type ItemCola } from './almacen'
import { baseApi, nuevoId } from './conexion'

export type PausaCola = { jornadaId: number; estado: 'borrador' | 'cancelada' }

export type EstadoCola = {
  /** Lo que falta mandar, en orden. */
  items: ItemCola[]
  /** Lo que el servidor no aceptó (o se guardó sin la foto): guardado y a la vista hasta que el chofer lo vea. */
  rechazadas: ItemCola[]
  enviando: boolean
  /** La última vez que habló bien con el servidor. */
  ultimoOk: number | null
  /** El último intento falló por falta de conexión. */
  sinConexion: boolean
  /** El token que el servidor dio por vencido: hay que volver a poner el código de esa jornada. */
  tokenVencido: string | null
  /** Logística está cambiando la jornada (volvió a borrador o la sacó): lo hecho espera guardado. */
  pausa: PausaCola | null
  proximoIntento: number | null
}

type Oyente = () => void

const ESPERAS = [3_000, 6_000, 12_000, 25_000, 45_000, 60_000]
/** Con la jornada en borrador se vuelve a probar cada medio minuto (logística suele tardar unos minutos). */
const ESPERA_PAUSA = 30_000
/** Puntos del GPS por lote (el servidor acepta hasta 2000). */
const PUNTOS_POR_LOTE = 400

const INICIAL: EstadoCola = { items: [], rechazadas: [], enviando: false, ultimoOk: null, sinConexion: false, tokenVencido: null, pausa: null, proximoIntento: null }

/** Cómo se manda un pedido (se cambia en las pruebas). */
export type Mandar = <T>(ruta: string, opciones: Parameters<typeof api>[1]) => Promise<T>

export class Cola {
  private estado: EstadoCola = INICIAL
  private oyentes = new Set<Oyente>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private fallos = 0
  private listo: Promise<void> | null = null
  /**
   * Todo lo que cambia la cola (en el teléfono y en memoria) pasa de a uno. Así el envío nunca toma
   * una versión vieja de un lote al que se le están sumando puntos, ni un cambio pisa a otro.
   */
  private turno: Promise<unknown> = Promise.resolve()
  /** El ítem que se está mandando ahora: a ése no se le suman puntos (se quita al confirmarse). */
  private enVuelo: number | null = null
  token: string | null = null
  jornadaId: number | null = null
  /** Se llama cada vez que una acción (no posiciones) de la jornada abierta quedó guardada en el servidor. */
  alConfirmar: ((op: OpChofer) => void) | null = null

  constructor(private readonly mandar: Mandar = api) {}

  get actual(): EstadoCola {
    return this.estado
  }

  suscribir = (fn: Oyente) => {
    this.oyentes.add(fn)
    return () => void this.oyentes.delete(fn)
  }

  private cambiar(parcial: Partial<EstadoCola>) {
    this.estado = { ...this.estado, ...parcial }
    for (const fn of this.oyentes) fn()
  }

  private enSerie<T>(fn: () => T | Promise<T>): Promise<T> {
    const r = this.turno.then(fn)
    this.turno = r.catch(() => {})
    return r
  }

  /** Carga lo pendiente guardado en el teléfono (una vez). */
  iniciar(): Promise<void> {
    this.listo ??= this.enSerie(async () => {
      const todo = await colaListar()
      this.cambiar({ items: todo.filter((x) => !x.rechazo), rechazadas: todo.filter((x) => !!x.rechazo) })
      if (typeof window !== 'undefined') {
        window.addEventListener('online', () => this.ahora())
        document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && this.ahora())
        // Por las dudas (el evento online no siempre llega): cada 20 s si hay algo.
        setInterval(() => this.estado.items.length && !this.estado.enviando && this.ahora(), 20_000)
      }
    })
    return this.listo
  }

  /** La sesión abierta (o ninguna: lo que quedó se sigue mandando con el token de cada cosa). */
  configurar(token: string | null, jornadaId: number | null) {
    this.token = token
    this.jornadaId = jornadaId
    // Un vencido de otro token (el de antes de volver a poner el código) ya no corresponde.
    if (this.estado.tokenVencido && this.estado.tokenVencido !== token) this.cambiar({ tokenVencido: null })
    this.ahora()
  }

  /** ¿El servidor dio por vencido el token de esta sesión? */
  vencida(token: string): boolean {
    return this.estado.tokenVencido === token
  }

  /** Suma una acción a la cola y prueba mandarla ya. */
  async agregar(op: OpChofer, foto: Blob | null = null): Promise<void> {
    await this.iniciar()
    await this.enSerie(async () => {
      if (this.jornadaId == null) throw new Error('Sin jornada')
      const item = await colaAgregar({ jornadaId: this.jornadaId, token: this.token, op, foto, creado: Date.now(), intentos: 0 })
      this.cambiar({ items: [...this.estado.items, item] })
    })
    this.ahora()
  }

  /**
   * Posiciones del GPS de la web: se juntan en el último lote pendiente (no en uno por punto),
   * salvo que ese lote sea el que se está mandando en este momento.
   */
  async agregarPosiciones(ps: PosicionChofer[]): Promise<void> {
    if (!ps.length) return
    await this.iniciar()
    await this.enSerie(async () => {
      if (this.jornadaId == null) return
      const ultimo = this.estado.items.at(-1)
      if (ultimo && ultimo.op.tipo === 'posiciones' && ultimo.jornadaId === this.jornadaId && ultimo.seq !== this.enVuelo && ultimo.op.posiciones.length < PUNTOS_POR_LOTE) {
        const nuevo: ItemCola = { ...ultimo, op: { ...ultimo.op, posiciones: [...ultimo.op.posiciones, ...ps] } }
        await colaActualizar(nuevo)
        this.cambiar({ items: this.estado.items.map((x) => (x.seq === nuevo.seq ? nuevo : x)) })
      } else {
        const op: OpChofer = { tipo: 'posiciones', id: nuevoId(), ts: Date.now(), posiciones: ps }
        const item = await colaAgregar({ jornadaId: this.jornadaId, token: this.token, op, foto: null, creado: Date.now(), intentos: 0 })
        this.cambiar({ items: [...this.estado.items, item] })
      }
    })
    this.ahora()
  }

  /** Reintenta ya (botón "Reintentar", volvió la señal). */
  ahora() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.estado.proximoIntento != null) this.cambiar({ proximoIntento: null })
    void this.procesar()
  }

  /** Algo rechazado se vuelve a mandar (por si logística ya lo arregló). */
  async reintentar(seq: number): Promise<void> {
    await this.enSerie(async () => {
      const r = this.estado.rechazadas.find((x) => x.seq === seq)
      if (!r || r.rechazo?.tipo !== 'rechazada') return
      const nuevo: ItemCola = { ...r, rechazo: null, intentos: 0, error: null }
      await colaActualizar(nuevo)
      this.cambiar({
        rechazadas: this.estado.rechazadas.filter((x) => x.seq !== seq),
        // En su lugar de siempre: el orden importa (una entrega antes del "terminé").
        items: [...this.estado.items, nuevo].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)),
      })
    })
    this.ahora()
  }

  /** El chofer ya vio lo rechazado: recién ahí se borra del teléfono. */
  async olvidar(seq: number): Promise<void> {
    await this.enSerie(async () => {
      await colaQuitar(seq)
      this.cambiar({ rechazadas: this.estado.rechazadas.filter((x) => x.seq !== seq) })
    })
  }

  /** Con qué token se manda: lo de la jornada abierta, con el de ahora (el código se pudo volver a poner); lo de otra, con el suyo. */
  private tokenDe(it: ItemCola): string | null {
    if (this.token && it.jornadaId === this.jornadaId) return this.token
    return it.token ?? null
  }

  private async procesar() {
    if (this.estado.enviando || !this.estado.items.length) return
    this.cambiar({ enviando: true })
    try {
      for (;;) {
        // Se toma dentro del turno: si se le estaban sumando puntos, se espera a que termine.
        const it = await this.enSerie(() => {
          const x = this.estado.items[0] ?? null
          this.enVuelo = x?.seq ?? null
          return x
        })
        if (!it) return
        const token = this.tokenDe(it)
        if (!token) {
          // Sin sesión abierta todavía: espera a que el chofer entre. Con otra jornada abierta ya no se puede mandar.
          if (!this.token) return
          await this.rechazar(it, 'Quedó de una jornada anterior y ya no se puede mandar')
          continue
        }
        try {
          await this.enviar(it, token)
        } catch (e) {
          if (await this.alFallar(it, token, e)) continue
          return
        }
        await this.enSerie(async () => {
          if (it.sinFoto) {
            // Se guardó, pero sin la foto: queda el aviso a la vista.
            const aviso: ItemCola = { ...it, foto: null, rechazo: { tipo: 'sin_foto', error: it.sinFoto, ts: Date.now() } }
            await colaActualizar(aviso)
            this.cambiar({ rechazadas: [...this.estado.rechazadas, aviso] })
          } else {
            await colaQuitar(it.seq!)
          }
          this.fallos = 0
          this.enVuelo = null
          this.cambiar({ items: this.estado.items.filter((x) => x.seq !== it.seq), ultimoOk: Date.now(), sinConexion: false, pausa: null })
        })
        if (it.op.tipo !== 'posiciones' && it.jornadaId === this.jornadaId) this.alConfirmar?.(it.op)
      }
    } finally {
      this.enVuelo = null
      this.cambiar({ enviando: false })
    }
  }

  /** Qué hacer con un envío que falló. true = seguir con el próximo; false = cortar y esperar. */
  private async alFallar(it: ItemCola, token: string, e: unknown): Promise<boolean> {
    const status = e instanceof ErrorApi ? e.status : 0
    const msg = (e as Error).message
    if (status === 401) {
      // Con otra jornada abierta, el token de ésta ya no va a volver: se muestra. Si no, hay que volver a poner el código.
      if (this.token && it.jornadaId !== this.jornadaId) {
        await this.rechazar(it, 'El código de esa jornada venció antes de que se pudiera mandar')
        return true
      }
      this.cambiar({ tokenVencido: token })
      return false
    }
    if (status === 409 || status === 404) {
      // ¿La jornada volvió a borrador o la sacaron? Entonces se espera: no es un rechazo.
      const estado = await this.estadoJornada(token)
      if (estado === 'borrador' || estado === 'cancelada') {
        await this.esperar(it, msg, ESPERA_PAUSA, { pausa: { jornadaId: it.jornadaId, estado }, sinConexion: false })
        return false
      }
      if (estado == null) {
        await this.esperar(it, msg, this.proximaEspera(), { sinConexion: true })
        return false
      }
    }
    if (it.foto && (status === 400 || status === 413)) {
      // La foto no pasó: la entrega (o el gasto) se manda igual, sin la foto, y se avisa.
      await this.enSerie(async () => {
        const sinFoto: ItemCola = { ...it, foto: null, sinFoto: msg }
        await colaActualizar(sinFoto)
        this.cambiar({ items: this.estado.items.map((x) => (x.seq === it.seq ? sinFoto : x)) })
      })
      return true
    }
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
      await this.rechazar(it, msg)
      return true
    }
    // Sin conexión o el servidor con problemas: esperar y reintentar.
    await this.esperar(it, msg, this.proximaEspera(), { sinConexion: status === 0 })
    return false
  }

  private proximaEspera(): number {
    return ESPERAS[Math.min(this.fallos++, ESPERAS.length - 1)]
  }

  private async esperar(it: ItemCola, error: string, espera: number, extra: Partial<EstadoCola>) {
    await this.enSerie(async () => {
      const act: ItemCola = { ...it, intentos: it.intentos + 1, error }
      await colaActualizar(act).catch(() => {})
      this.enVuelo = null
      this.cambiar({ items: this.estado.items.map((x) => (x.seq === it.seq ? act : x)), proximoIntento: Date.now() + espera, ...extra })
    })
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.ahora(), espera)
  }

  private rechazar(it: ItemCola, error: string): Promise<void> {
    return this.enSerie(async () => {
      const r: ItemCola = { ...it, rechazo: { tipo: 'rechazada', error, ts: Date.now() } }
      await colaActualizar(r).catch(() => {})
      if (this.enVuelo === it.seq) this.enVuelo = null
      this.cambiar({ items: this.estado.items.filter((x) => x.seq !== it.seq), rechazadas: [...this.estado.rechazadas, r] })
    })
  }

  /** El estado de la jornada según el servidor ('sin_jornada' si ya no existe; null si no se pudo saber). */
  private async estadoJornada(token: string): Promise<MiJornada['estado'] | 'sin_jornada' | null> {
    try {
      const j = await this.mandar<MiJornada>(baseApi() + '/api/chofer/jornada', { chofer: token, credentials: 'omit', signal: AbortSignal.timeout(15_000) })
      return j.estado
    } catch (e) {
      return e instanceof ErrorApi && e.status === 404 ? 'sin_jornada' : null
    }
  }

  private async enviar(it: ItemCola, token: string) {
    const ruta = baseApi() + rutaDeOp(it.op)
    const { tipo: _, ...datos } = it.op as OpChofer & Record<string, unknown>
    const conFoto = OPS_CON_FOTO.includes(it.op.tipo) && it.foto
    let cuerpo: unknown = it.op.tipo === 'posiciones' ? { posiciones: it.op.posiciones } : datos
    if (conFoto) {
      const fd = new FormData()
      fd.set('datos', JSON.stringify(datos))
      fd.set('foto', it.foto!, 'foto.jpg')
      cuerpo = fd
    }
    await this.mandar(ruta, { method: 'POST', body: cuerpo, chofer: token, credentials: 'omit', signal: AbortSignal.timeout(conFoto ? 60_000 : 20_000) })
  }
}

export const cola = new Cola()

export function useCola(): EstadoCola {
  return useSyncExternalStore(cola.suscribir, () => cola.actual)
}

/** Lo rechazado de verdad (no los avisos de "se guardó sin la foto"). */
export const rechazadasDeVerdad = (c: EstadoCola) => c.rechazadas.filter((x) => x.rechazo?.tipo === 'rechazada')
