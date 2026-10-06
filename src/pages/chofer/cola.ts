/**
 * La cola de lo que el chofer hizo y falta mandar. Todo pasa por acá (con o sin señal): se guarda en
 * el teléfono, se manda en orden y, si no hay conexión, se reintenta solo (cada vez más espaciado,
 * y enseguida cuando vuelve la señal). Cada acción lleva su id: si llegó pero no supimos la
 * respuesta, reenviarla no duplica nada.
 */
import { useSyncExternalStore } from 'react'
import { api, ErrorApi } from '@/lib/api'
import { OPS_CON_FOTO, rutaDeOp, type OpChofer, type PosicionChofer } from '@shared/chofer'
import { colaActualizar, colaAgregar, colaListar, colaQuitar, type ItemCola } from './almacen'
import { baseApi, nuevoId } from './conexion'

export type EstadoCola = {
  items: ItemCola[]
  enviando: boolean
  /** La última vez que habló bien con el servidor. */
  ultimoOk: number | null
  /** El último intento falló por falta de conexión. */
  sinConexion: boolean
  /** El servidor dice que el token venció: hay que volver a poner el código. */
  sinSesion: boolean
  /** Lo que el servidor rechazó (no se reintenta). */
  rechazadas: (ItemCola & { error: string })[]
  proximoIntento: number | null
}

type Oyente = () => void

const ESPERAS = [3_000, 6_000, 12_000, 25_000, 45_000, 60_000]

class Cola {
  private estado: EstadoCola = { items: [], enviando: false, ultimoOk: null, sinConexion: false, sinSesion: false, rechazadas: [], proximoIntento: null }
  private oyentes = new Set<Oyente>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private fallos = 0
  private listo: Promise<void> | null = null
  token: string | null = null
  jornadaId: number | null = null
  /** Se llama cada vez que una acción (no posiciones) quedó guardada en el servidor. */
  alConfirmar: ((op: OpChofer) => void) | null = null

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

  /** Carga lo pendiente guardado en el teléfono (una vez). */
  iniciar(): Promise<void> {
    this.listo ??= (async () => {
      const items = await colaListar()
      this.cambiar({ items })
      if (typeof window !== 'undefined') {
        window.addEventListener('online', () => this.ahora())
        document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && this.ahora())
        // Por las dudas (el evento online no siempre llega): cada 20 s si hay algo.
        setInterval(() => this.estado.items.length && !this.estado.enviando && this.ahora(), 20_000)
      }
    })()
    return this.listo
  }

  configurar(token: string | null, jornadaId: number | null) {
    this.token = token
    this.jornadaId = jornadaId
    if (token) this.cambiar({ sinSesion: false })
    this.ahora()
  }

  /** Suma una acción a la cola y prueba mandarla ya. */
  async agregar(op: OpChofer, foto: Blob | null = null): Promise<void> {
    await this.iniciar()
    if (this.jornadaId == null) throw new Error('Sin jornada')
    const item = await colaAgregar({ jornadaId: this.jornadaId, op, foto, creado: Date.now(), intentos: 0 })
    this.cambiar({ items: [...this.estado.items, item] })
    this.ahora()
  }

  /** Posiciones del GPS de la web: se juntan en el último lote pendiente (no en uno por punto). */
  async agregarPosiciones(ps: PosicionChofer[]): Promise<void> {
    if (!ps.length) return
    await this.iniciar()
    const ultimo = this.estado.items.at(-1)
    if (ultimo && ultimo.op.tipo === 'posiciones' && ultimo.op.posiciones.length < 400 && !this.estado.enviando) {
      const nuevo: ItemCola = { ...ultimo, op: { ...ultimo.op, posiciones: [...ultimo.op.posiciones, ...ps] } }
      await colaActualizar(nuevo)
      this.cambiar({ items: this.estado.items.map((x) => (x.seq === nuevo.seq ? nuevo : x)) })
    } else {
      await this.agregar({ tipo: 'posiciones', id: nuevoId(), ts: Date.now(), posiciones: ps })
      return
    }
    this.ahora()
  }

  /** Reintenta ya (botón "Reintentar", volvió la señal). */
  ahora() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.cambiar({ proximoIntento: null })
    void this.procesar()
  }

  private async procesar() {
    if (this.estado.enviando || !this.token || this.jornadaId == null) return
    if (!this.estado.items.length) return
    this.cambiar({ enviando: true })
    try {
      while (this.estado.items.length) {
        const it = this.estado.items[0]
        if (it.jornadaId !== this.jornadaId) {
          // Quedó de otra jornada (otro día / otro código): no se puede mandar con este token.
          await this.descartar(it, 'Quedó de una jornada anterior')
          continue
        }
        try {
          await this.enviar(it)
          await colaQuitar(it.seq!)
          this.fallos = 0
          this.cambiar({ items: this.estado.items.slice(1), ultimoOk: Date.now(), sinConexion: false })
          if (it.op.tipo !== 'posiciones') this.alConfirmar?.(it.op)
        } catch (e) {
          const status = e instanceof ErrorApi ? e.status : 0
          const msg = (e as Error).message
          if (status === 401) {
            this.cambiar({ sinSesion: true })
            return
          }
          if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
            await this.descartar(it, msg)
            continue
          }
          // Sin conexión o el servidor con problemas: esperar y reintentar.
          const act = { ...it, intentos: it.intentos + 1, error: msg }
          await colaActualizar(act).catch(() => {})
          const espera = ESPERAS[Math.min(this.fallos++, ESPERAS.length - 1)]
          this.cambiar({ items: [act, ...this.estado.items.slice(1)], sinConexion: status === 0, proximoIntento: Date.now() + espera })
          this.timer = setTimeout(() => this.ahora(), espera)
          return
        }
      }
    } finally {
      this.cambiar({ enviando: false })
    }
  }

  private async descartar(it: ItemCola, error: string) {
    await colaQuitar(it.seq!)
    this.cambiar({ items: this.estado.items.filter((x) => x.seq !== it.seq), rechazadas: [...this.estado.rechazadas, { ...it, error }].slice(-20) })
  }

  private async enviar(it: ItemCola) {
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
    await api(ruta, { method: 'POST', body: cuerpo, chofer: this.token, credentials: 'omit', signal: AbortSignal.timeout(conFoto ? 60_000 : 20_000) })
  }
}

export const cola = new Cola()

export function useCola(): EstadoCola {
  return useSyncExternalStore(cola.suscribir, () => cola.actual)
}
