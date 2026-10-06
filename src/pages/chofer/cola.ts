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
 *    manda cuando la vuelvan a confirmar, en vez de tirarse con el 409. La espera es de esa jornada:
 *    lo de las otras (la que el chofer abrió después) sigue saliendo. Un camión sacado del plan no se
 *    espera para siempre: si el chofer ya no está en esa jornada, o pasaron unas horas, lo que quedó
 *    se muestra como no recibido (con "Reintentar", por si logística lo vuelve a poner).
 *  - Las fotos de una entrega (o de un "no pude") van detrás de su marca, una por renglón, y se
 *    guardan juntas con ella (todo o nada): la entrega llega con muy poca señal y cada foto se
 *    reintenta sola. Las marcas salen antes que las fotos que esperan (una foto de 300 KB con una
 *    raya de señal no frena el "Llegué" de la parada siguiente); entre las marcas, siempre en orden.
 *  - Si una foto no pasa (no parece una foto, muy grande, el teléfono no la puede leer), queda el
 *    aviso a la vista y lo demás sigue. La foto de una app vieja (adentro de la entrega) que no pasa:
 *    la entrega se manda igual, "sin foto" con el motivo, y se avisa.
 *  - Cada acción guarda el token con el que se hizo: si el chofer sale de la jornada sin señal, lo
 *    que quedó se sigue mandando solo.
 */
import { useSyncExternalStore } from 'react'
import { api, ErrorApi } from '@/lib/api'
import { ahoraMs } from '@/lib/reloj'
import { OPS_CON_FOTO, rutaDeOp, type MiJornada, type OpChofer, type PosicionChofer } from '@shared/chofer'
import { colaActualizar, colaAgregar, colaAgregarVarias, colaListar, colaQuitar, type ItemCola } from './almacen'
import { baseApi, nuevoId } from './conexion'
import type { FotoLista } from './foto'

/** Una jornada que logística está cambiando: lo suyo espera guardado (lo de las otras jornadas sigue saliendo). */
export type PausaCola = {
  jornadaId: number
  estado: 'borrador' | 'cancelada'
  /** Desde cuándo espera (a un camión sacado del plan no se lo espera para siempre). */
  desde: number
  /** Cuándo se vuelve a probar. */
  hasta: number
}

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
  /**
   * Las jornadas que logística está cambiando (volvió a borrador o la sacó): lo de cada una espera
   * guardado. Se borra apenas un envío de esa jornada termina en otra cosa (salió, no hay señal, se
   * rechazó) o la pantalla ve que ya la confirmaron.
   */
  pausas: PausaCola[]
  proximoIntento: number | null
  /** El renglón que se está mandando ahora (para decir "Subiendo 2 de 5 fotos"). */
  enVuelo: number | null
  /** Las fotos que salieron desde que empezó esta tanda (se vuelve a 0 cuando llega una foto y no quedaba ninguna). */
  fotosSubidas: number
}

type Oyente = () => void

const ESPERAS = [3_000, 6_000, 12_000, 25_000, 45_000, 60_000]
/** Con la jornada en borrador se vuelve a probar cada medio minuto (logística suele tardar unos minutos). */
export const ESPERA_PAUSA = 30_000
/**
 * Un camión sacado del plan puede volver (logística lo agrega de nuevo y vuelve la misma jornada): se
 * espera un rato mientras el chofer sigue en esa jornada. Después, lo que quedó se muestra como no recibido.
 */
export const ESPERA_MAX_SACADA = 2 * 60 * 60_000
/** Puntos del GPS por lote (el servidor acepta hasta 2000). */
const PUNTOS_POR_LOTE = 400

const INICIAL: EstadoCola = { items: [], rechazadas: [], enviando: false, ultimoOk: null, sinConexion: false, tokenVencido: null, pausas: [], proximoIntento: null, enVuelo: null, fotosSubidas: 0 }

/** El teléfono no pudo leer la foto que tenía guardada (se borró del almacenamiento): no es falta de señal. */
class FotoIlegible extends Error {}

/** La foto como bytes en memoria: si el teléfono ya no la puede leer, se sabe acá y no como un "sin señal" eterno. */
async function legible(b: Blob): Promise<Blob> {
  try {
    return new Blob([await b.arrayBuffer()], { type: b.type || 'image/jpeg' })
  } catch {
    throw new FotoIlegible('El teléfono no pudo leer la foto que tenía guardada')
  }
}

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
    const e = { ...this.estado, ...parcial }
    // La espera de una jornada que ya no tiene nada en la cola (salió, se rechazó, se dio por visto) no dice nada.
    if (e.pausas.some((p) => !e.items.some((i) => i.jornadaId === p.jornadaId))) e.pausas = e.pausas.filter((p) => e.items.some((i) => i.jornadaId === p.jornadaId))
    this.estado = e
    for (const fn of this.oyentes) fn()
  }

  /** Las esperas sin la de esa jornada (el último envío de ella terminó en otra cosa). */
  private sinPausa(jornadaId: number): PausaCola[] {
    return this.estado.pausas.filter((p) => p.jornadaId !== jornadaId)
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

  /**
   * Suma una acción a la cola y prueba mandarla ya. `adjunto`: las fotos de una entrega o de un "no pude" (van detrás,
   * una por renglón, guardadas junto con la marca), o la foto del ticket de un gasto.
   */
  async agregar(op: OpChofer, adjunto: FotoLista[] | Blob | null = null): Promise<void> {
    await this.iniciar()
    await this.enSerie(async () => {
      if (this.jornadaId == null) throw new Error('Sin jornada')
      const base = { jornadaId: this.jornadaId, token: this.token, creado: Date.now(), intentos: 0 }
      // Las marcas que llevan sus fotos aparte, detrás de ellas.
      if (op.tipo === 'entregada' || op.tipo === 'no_entregada') {
        const fotos = Array.isArray(adjunto) ? adjunto : adjunto ? [{ foto: adjunto, miniatura: null }] : []
        const marca: ItemCola = { ...base, op: { ...op, fotos: fotos.length }, foto: null }
        const sueltas: ItemCola[] = fotos.map((f, orden) => ({
          ...base,
          op: { tipo: 'foto', id: `${op.id}-f${orden}`, ts: op.ts, paradaId: op.paradaId, opId: op.id, de: op.tipo, orden, total: fotos.length },
          foto: f.foto,
          miniatura: f.miniatura,
        }))
        const nuevos = await colaAgregarVarias([marca, ...sueltas])
        // Una tanda nueva de fotos: si no quedaba ninguna por subir, la cuenta de "subidas" arranca de nuevo.
        const quedaban = this.estado.items.some((x) => x.op.tipo === 'foto')
        this.cambiar({ items: [...this.estado.items, ...nuevos], ...(sueltas.length && !quedaban ? { fotosSubidas: 0 } : {}) })
      } else {
        const item = await colaAgregar({ ...base, op, foto: adjunto instanceof Blob ? adjunto : null })
        this.cambiar({ items: [...this.estado.items, item] })
      }
    })
    this.ahora()
  }

  /**
   * Posiciones del GPS de la web: se juntan en el último lote pendiente (no en uno por punto),
   * salvo que ese lote sea el que se está mandando en este momento.
   *
   * `de`: la jornada y el token con que se midieron. No se toman de la sesión abierta porque los
   * últimos puntos llegan cuando la pantalla se cierra (al Salir la cola ya no tiene jornada) y se
   * mandan igual, con el token de esa jornada.
   */
  async agregarPosiciones(ps: PosicionChofer[], de: { jornadaId: number; token: string }): Promise<void> {
    if (!ps.length) return
    await this.iniciar()
    await this.enSerie(async () => {
      const ultimo = this.estado.items.at(-1)
      if (
        ultimo &&
        ultimo.op.tipo === 'posiciones' &&
        ultimo.jornadaId === de.jornadaId &&
        ultimo.token === de.token &&
        ultimo.seq !== this.enVuelo &&
        ultimo.op.posiciones.length < PUNTOS_POR_LOTE
      ) {
        const nuevo: ItemCola = { ...ultimo, op: { ...ultimo.op, posiciones: [...ultimo.op.posiciones, ...ps] } }
        await colaActualizar(nuevo)
        this.cambiar({ items: this.estado.items.map((x) => (x.seq === nuevo.seq ? nuevo : x)) })
      } else {
        const op: OpChofer = { tipo: 'posiciones', id: nuevoId(), ts: ahoraMs(), posiciones: ps }
        const item = await colaAgregar({ jornadaId: de.jornadaId, token: de.token, op, foto: null, creado: Date.now(), intentos: 0 })
        this.cambiar({ items: [...this.estado.items, item] })
      }
    })
    this.ahora()
  }

  /** La pantalla vio que logística ya confirmó esa jornada: lo que esperaba sale ya, sin esperar el próximo intento. */
  reanudar(jornadaId: number) {
    if (this.estado.pausas.some((p) => p.jornadaId === jornadaId)) this.cambiar({ pausas: this.sinPausa(jornadaId) })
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
        // Se toma dentro del turno: si se le estaban sumando puntos, se espera a que termine. Lo de una
        // jornada en espera no frena lo de las otras (el orden importa dentro de cada jornada, no entre ellas).
        // Las marcas (chiquitas) antes que las fotos que esperan: cada foto va detrás de su marca igual.
        const it = await this.enSerie(() => {
          const ahora = Date.now()
          const libre = (i: ItemCola) => !this.estado.pausas.some((p) => p.jornadaId === i.jornadaId && p.hasta > ahora)
          const x = this.estado.items.find((i) => libre(i) && i.op.tipo !== 'foto') ?? this.estado.items.find(libre) ?? null
          this.enVuelo = x?.seq ?? null
          if (this.estado.enVuelo !== this.enVuelo) this.cambiar({ enVuelo: this.enVuelo })
          return x
        })
        if (!it) {
          this.despuesDeLaEspera()
          return
        }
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
          this.cambiar({
            items: this.estado.items.filter((x) => x.seq !== it.seq),
            ultimoOk: Date.now(),
            sinConexion: false,
            pausas: this.sinPausa(it.jornadaId),
            enVuelo: null,
            ...(it.op.tipo === 'foto' ? { fotosSubidas: this.estado.fotosSubidas + 1 } : {}),
          })
        })
        if (it.op.tipo !== 'posiciones' && it.jornadaId === this.jornadaId) this.alConfirmar?.(it.op)
      }
    } finally {
      this.enVuelo = null
      this.cambiar({ enviando: false, enVuelo: null })
    }
  }

  /** Qué hacer con un envío que falló. true = seguir con el próximo; false = cortar y esperar. */
  private async alFallar(it: ItemCola, token: string, e: unknown): Promise<boolean> {
    const status = e instanceof ErrorApi ? e.status : 0
    const msg = (e as Error).message
    if (it.op.tipo === 'foto' && (e instanceof FotoIlegible || status === 400 || status === 413)) {
      // Esa foto no va a pasar nunca (no se puede leer, no parece una foto, es enorme): queda el aviso a la vista y lo
      // demás sigue. La entrega ya está en el servidor; logística ve que esa foto no llegó.
      await this.avisarSinFoto(it, msg)
      return true
    }
    if (e instanceof FotoIlegible) {
      // La de una app vieja (adentro de la entrega o del gasto): la marca se manda igual, sin la foto.
      await this.sinLaFoto(it, msg)
      return true
    }
    if (status === 401) {
      // Con otra jornada abierta, el token de ésta ya no va a volver: se muestra. Si no, hay que volver a poner el código.
      if (this.token && it.jornadaId !== this.jornadaId) {
        await this.rechazar(it, 'El código de esa jornada venció antes de que se pudiera mandar')
        return true
      }
      this.cambiar({ tokenVencido: token, pausas: this.sinPausa(it.jornadaId) })
      return false
    }
    if (status === 409 || status === 404) {
      // ¿La jornada volvió a borrador o la sacaron? Entonces se espera: no es un rechazo.
      const estado = await this.estadoJornada(token)
      if (estado === 'borrador' || estado === 'cancelada') return this.pausar(it, estado, msg)
      if (estado == null) {
        await this.esperar(it, msg, this.proximaEspera(), { sinConexion: true })
        return false
      }
      // La jornada está activa (o ya terminó): es un rechazo de verdad (abajo), y la espera ya no corre.
    }
    if (status === 410 && it.op.tipo === 'posiciones') {
      // La jornada ya terminó: el servidor guardó los puntos de antes del fin y no quiere los de después (el
      // chofer ya no está trabajando). No es algo que logística no recibió: el lote está listo.
      await this.enSerie(async () => {
        await colaQuitar(it.seq!)
        this.enVuelo = null
        this.cambiar({ items: this.estado.items.filter((x) => x.seq !== it.seq), pausas: this.sinPausa(it.jornadaId) })
      })
      return true
    }
    if (it.foto && (status === 400 || status === 413)) {
      // La foto no pasó: la entrega (o el gasto) se manda igual, sin la foto, y se avisa.
      await this.sinLaFoto(it, msg)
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

  /**
   * La marca se manda igual, sin la foto que traía adentro (app vieja), y queda el aviso. La entrega va "sin foto" con
   * el motivo: logística sabe que la foto no se pudo subir.
   */
  private sinLaFoto(it: ItemCola, error: string): Promise<void> {
    return this.enSerie(async () => {
      const op: OpChofer = it.op.tipo === 'entregada' ? { ...it.op, fotos: 0, sinFoto: { motivo: 'no_subio', texto: error } } : it.op
      const sinFoto: ItemCola = { ...it, op, foto: null, sinFoto: error }
      await colaActualizar(sinFoto)
      if (this.enVuelo === it.seq) this.enVuelo = null
      this.cambiar({ items: this.estado.items.map((x) => (x.seq === it.seq ? sinFoto : x)), pausas: this.sinPausa(it.jornadaId) })
    })
  }

  /** Una foto suelta que no va a pasar: sale de la cola y queda el aviso a la vista (sin la foto, que no sirve). */
  private avisarSinFoto(it: ItemCola, error: string): Promise<void> {
    return this.enSerie(async () => {
      const aviso: ItemCola = { ...it, foto: null, miniatura: null, rechazo: { tipo: 'sin_foto', error, ts: Date.now() } }
      await colaActualizar(aviso).catch(() => {})
      if (this.enVuelo === it.seq) this.enVuelo = null
      this.cambiar({ items: this.estado.items.filter((x) => x.seq !== it.seq), rechazadas: [...this.estado.rechazadas, aviso], pausas: this.sinPausa(it.jornadaId), enVuelo: null })
    })
  }

  private proximaEspera(): number {
    return ESPERAS[Math.min(this.fallos++, ESPERAS.length - 1)]
  }

  /**
   * La jornada de ese envío está en borrador o la sacaron del plan: lo suyo espera y se sigue con lo de
   * las otras jornadas (true). A un camión sacado del plan se lo espera sólo mientras el chofer siga en
   * esa jornada y por unas horas; si no, lo que quedó se muestra como no recibido.
   */
  private async pausar(it: ItemCola, estado: PausaCola['estado'], error: string): Promise<boolean> {
    const ahora = Date.now()
    const abierta = this.jornadaId != null && it.jornadaId === this.jornadaId
    const previa = this.estado.pausas.find((p) => p.jornadaId === it.jornadaId && p.estado === estado)
    const desde = previa?.desde ?? ahora
    if (estado === 'cancelada' && (!abierta || ahora - desde > ESPERA_MAX_SACADA)) {
      await this.rechazar(it, abierta ? 'Logística sacó este camión del plan y no lo volvió a poner' : 'Logística sacó ese camión del plan antes de que se pudiera mandar')
      return true
    }
    await this.enSerie(async () => {
      const act: ItemCola = { ...it, intentos: it.intentos + 1, error }
      await colaActualizar(act).catch(() => {})
      this.enVuelo = null
      const pausa: PausaCola = { jornadaId: it.jornadaId, estado, desde, hasta: ahora + ESPERA_PAUSA }
      this.cambiar({ items: this.estado.items.map((x) => (x.seq === it.seq ? act : x)), pausas: [...this.sinPausa(it.jornadaId), pausa], sinConexion: false })
    })
    return true
  }

  /** No quedó nada para mandar ya, salvo lo que espera a que logística confirme su jornada: se vuelve a probar al terminar la espera. */
  private despuesDeLaEspera() {
    const ahora = Date.now()
    const vence = this.estado.pausas.map((p) => p.hasta).filter((h) => h > ahora)
    if (!vence.length) return
    const proxima = Math.min(...vence)
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.ahora(), proxima - ahora)
    this.cambiar({ proximoIntento: proxima })
  }

  private async esperar(it: ItemCola, error: string, espera: number, extra: Partial<EstadoCola>) {
    await this.enSerie(async () => {
      const act: ItemCola = { ...it, intentos: it.intentos + 1, error }
      await colaActualizar(act).catch(() => {})
      this.enVuelo = null
      // No hay señal o el servidor anda mal: no se sabe si la jornada sigue en espera, así que no se dice.
      this.cambiar({ items: this.estado.items.map((x) => (x.seq === it.seq ? act : x)), proximoIntento: Date.now() + espera, pausas: this.sinPausa(it.jornadaId), ...extra })
    })
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.ahora(), espera)
  }

  private rechazar(it: ItemCola, error: string): Promise<void> {
    return this.enSerie(async () => {
      const r: ItemCola = { ...it, rechazo: { tipo: 'rechazada', error, ts: Date.now() } }
      await colaActualizar(r).catch(() => {})
      if (this.enVuelo === it.seq) this.enVuelo = null
      this.cambiar({ items: this.estado.items.filter((x) => x.seq !== it.seq), rechazadas: [...this.estado.rechazadas, r], pausas: this.sinPausa(it.jornadaId) })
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
    if (it.op.tipo === 'foto' && !it.foto) throw new FotoIlegible('La foto no quedó guardada en el teléfono')
    const conFoto = OPS_CON_FOTO.includes(it.op.tipo) && it.foto
    let cuerpo: unknown = it.op.tipo === 'posiciones' ? { posiciones: it.op.posiciones } : datos
    if (conFoto) {
      const fd = new FormData()
      fd.set('datos', JSON.stringify(datos))
      fd.set('foto', await legible(it.foto!), it.op.tipo === 'foto' ? `remito-${it.op.orden + 1}.jpg` : 'foto.jpg')
      // La miniatura es un lujo: si no se puede leer, la foto va igual.
      const mini = it.miniatura ? await legible(it.miniatura).catch(() => null) : null
      if (mini) fd.set('miniatura', mini, 'miniatura.jpg')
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

/** La espera de esa jornada (la de la sesión abierta, para la pantalla), si logística la está cambiando. */
export const pausaDe = (c: EstadoCola, jornadaId: number | null | undefined): PausaCola | null =>
  jornadaId == null ? null : (c.pausas.find((p) => p.jornadaId === jornadaId) ?? null)

/** ¿Ese pendiente espera a que logística confirme su jornada? */
export const esperaConfirmacion = (c: EstadoCola, it: ItemCola) => c.pausas.some((p) => p.jornadaId === it.jornadaId)

export type ProgresoFotos = {
  /** Las que faltan subir (en el teléfono). */
  pendientes: number
  /** Las que salieron en esta tanda. */
  subidas: number
  /** subidas + pendientes. */
  total: number
  /** La que está saliendo ahora (1..total), o null si no se está subiendo ninguna. */
  subiendo: number | null
}

/** "Subiendo 2 de 5 fotos" / "5 fotos subidas": cómo va la tanda de fotos. */
export function progresoFotos(c: EstadoCola): ProgresoFotos {
  const fotos = c.items.filter((x) => x.op.tipo === 'foto')
  const pendientes = fotos.length
  const subidas = c.fotosSubidas
  const enVuelo = c.enviando && c.enVuelo != null && fotos.some((x) => x.seq === c.enVuelo)
  return { pendientes, subidas, total: pendientes + subidas, subiendo: enVuelo ? subidas + 1 : null }
}

/** Las fotos de una parada que todavía están en el teléfono (para mostrarlas y contar las que faltan subir). */
export const fotosEnCola = (c: EstadoCola, paradaId: number): ItemCola[] => c.items.filter((x) => x.op.tipo === 'foto' && x.op.paradaId === paradaId)
