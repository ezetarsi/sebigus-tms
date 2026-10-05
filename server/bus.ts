/**
 * Bus de eventos en memoria para la pantalla en vivo (Server-Sent Events en /api/vivo).
 *
 * Canales:
 *  - `plan:<fecha>`  → cambió algo del plan de ese día (otro analista movió una parada, se optimizó…)
 *  - `vivo`          → posiciones y estados de las jornadas en curso
 *  - `pedidos`       → terminó una sincronización con Odoo
 */
import { EventEmitter } from 'node:events'

export type EventoBus = {
  canal: string
  tipo: string
  datos: unknown
  /** Quién lo provocó (para no rebotarle su propio cambio). */
  origen?: string
}

export class Bus {
  private emisor = new EventEmitter()

  constructor() {
    this.emisor.setMaxListeners(0)
  }

  publicar(evento: EventoBus): void {
    this.emisor.emit(evento.canal, evento)
    this.emisor.emit('*', evento)
  }

  /** Se suscribe a uno o varios canales ('*' = todos). Devuelve la función para desuscribirse. */
  escuchar(canales: string[], fn: (e: EventoBus) => void): () => void {
    for (const c of canales) this.emisor.on(c, fn)
    return () => {
      for (const c of canales) this.emisor.off(c, fn)
    }
  }
}
