/**
 * Lo que la app del chofer guarda en el teléfono (IndexedDB): la última jornada que mandó el
 * servidor (para abrir sin señal), la cola de lo que falta enviar con sus fotos, y las fotos que
 * sacó para una entrega que todavía no confirmó (si Android cierra la app mientras la cámara está
 * abierta, no se pierden). Si IndexedDB no está (modo privado raro), queda en memoria: la app anda
 * igual mientras no se cierre.
 */
import type { OpChofer } from '@shared/chofer'

export type ItemCola = {
  seq?: number
  jornadaId: number
  /**
   * El token de la sesión en la que se hizo: si el chofer sale de la jornada (o entra con otro
   * código) lo que quedó se sigue mandando con el suyo.
   */
  token?: string | null
  op: OpChofer
  /** La foto: la de una foto suelta de una entrega ('foto'), o la del ticket de un gasto (y la de las apps viejas). */
  foto: Blob | null
  /** La miniatura de una foto suelta (la que muestra logística en las listas). */
  miniatura?: Blob | null
  creado: number
  intentos: number
  /** Último error al intentar mandarlo (para mostrar). */
  error?: string | null
  /** La foto no pasó (no parecía una foto, muy grande): se manda sin ella y se avisa. */
  sinFoto?: string | null
  /**
   * El servidor no lo aceptó (o se guardó sin la foto). Queda en el teléfono, a la vista, hasta que
   * el chofer lo vea: nunca se borra en silencio.
   */
  rechazo?: { tipo: 'rechazada' | 'sin_foto'; error: string; ts: number } | null
}

const NOMBRE = 'tms-chofer'
const VERSION = 1

let abriendo: Promise<IDBDatabase | null> | null = null

function abrir(): Promise<IDBDatabase | null> {
  abriendo ??= new Promise((ok) => {
    try {
      if (typeof indexedDB === 'undefined') return ok(null)
      const req = indexedDB.open(NOMBRE, VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv')
        if (!db.objectStoreNames.contains('cola')) db.createObjectStore('cola', { keyPath: 'seq', autoIncrement: true })
      }
      req.onsuccess = () => ok(req.result)
      req.onerror = () => ok(null)
      req.onblocked = () => ok(null)
    } catch {
      ok(null)
    }
  })
  return abriendo
}

function pedido<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, mal) => {
    r.onsuccess = () => ok(r.result)
    r.onerror = () => mal(r.error)
  })
}

// Respaldo en memoria.
const memKv = new Map<string, unknown>()
let memCola: ItemCola[] = []
let memSeq = 0

export async function leer<T>(clave: string): Promise<T | undefined> {
  const db = await abrir()
  if (!db) return memKv.get(clave) as T | undefined
  return (await pedido(db.transaction('kv').objectStore('kv').get(clave))) as T | undefined
}

export async function guardar(clave: string, valor: unknown): Promise<void> {
  const db = await abrir()
  if (!db) {
    memKv.set(clave, valor)
    return
  }
  await pedido(db.transaction('kv', 'readwrite').objectStore('kv').put(valor, clave))
}

export async function borrar(clave: string): Promise<void> {
  const db = await abrir()
  if (!db) {
    memKv.delete(clave)
    return
  }
  await pedido(db.transaction('kv', 'readwrite').objectStore('kv').delete(clave))
}

export async function colaListar(): Promise<ItemCola[]> {
  const db = await abrir()
  if (!db) return [...memCola]
  const items = (await pedido(db.transaction('cola').objectStore('cola').getAll())) as ItemCola[]
  return items.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
}

export async function colaAgregar(item: ItemCola): Promise<ItemCola> {
  const db = await abrir()
  if (!db) {
    const nuevo = { ...item, seq: ++memSeq }
    memCola.push(nuevo)
    return nuevo
  }
  const { seq: _, ...sinSeq } = item
  const seq = (await pedido(db.transaction('cola', 'readwrite').objectStore('cola').add(sinSeq))) as number
  return { ...item, seq }
}

/** Varias cosas juntas, todas o ninguna (una entrega con sus fotos): devuelve cada una con su número. */
export async function colaAgregarVarias(items: ItemCola[]): Promise<ItemCola[]> {
  const db = await abrir()
  if (!db) {
    const nuevos = items.map((it) => ({ ...it, seq: ++memSeq }))
    memCola.push(...nuevos)
    return nuevos
  }
  const tx = db.transaction('cola', 'readwrite')
  const almacen = tx.objectStore('cola')
  const pedidos = items.map((it) => {
    const { seq: _, ...sinSeq } = it
    return pedido(almacen.add(sinSeq)) as Promise<number>
  })
  const fin = new Promise<void>((ok, mal) => {
    tx.oncomplete = () => ok()
    tx.onerror = () => mal(tx.error)
    tx.onabort = () => mal(tx.error ?? new Error('No se pudo guardar en el teléfono'))
  })
  const seqs = await Promise.all(pedidos)
  await fin
  return items.map((it, i) => ({ ...it, seq: seqs[i] }))
}

export async function colaActualizar(item: ItemCola): Promise<void> {
  const db = await abrir()
  if (!db) {
    memCola = memCola.map((x) => (x.seq === item.seq ? item : x))
    return
  }
  await pedido(db.transaction('cola', 'readwrite').objectStore('cola').put(item))
}

export async function colaQuitar(seq: number): Promise<void> {
  const db = await abrir()
  if (!db) {
    memCola = memCola.filter((x) => x.seq !== seq)
    return
  }
  await pedido(db.transaction('cola', 'readwrite').objectStore('cola').delete(seq))
}

export async function colaVaciar(): Promise<void> {
  const db = await abrir()
  if (!db) {
    memCola = []
    return
  }
  await pedido(db.transaction('cola', 'readwrite').objectStore('cola').clear())
}
