/**
 * Odoo falso para las pruebas: un servidor JSON-RPC (/jsonrpc, servicios "common" y "object") que
 * imita lo que hace el módulo tms_service de Odoo 19 con lo que el TMS lee y escribe, y anota
 * cada llamada.
 *
 * Imita (de tms_service/models/*.py):
 *  - Secuencias: CT/00001 (tms.citation), HDR/00001 (tms.roadmap); el renglón queda "New".
 *  - tms.roadmap.line create/write: deja el remito apuntando al renglón (tms_roadmap_line_id) y de
 *    ahí salen tms_roadmap_id y tms_citation_id del remito (related store).
 *  - Borrar un renglón limpia el remito (ondelete set null); borrar una hoja borra sus renglones.
 *  - action_post / action_completed / action_cancel con sus mismos errores, y que cambian el
 *    estado de las hojas.
 *  - La restricción de horas de la citación (0 ≤ hora < 24) y los campos obligatorios.
 *  - search_read / read devuelven los many2one como [id, nombre] y lo vacío como false.
 *
 * Uso: `const odoo = await iniciarOdooFalso(); … odoo.url … await odoo.cerrar()`.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'

export type Llamada = { modelo: string; metodo: string; args: unknown[]; kwargs: Record<string, unknown> }
type Registro = Record<string, unknown> & { id: number }

/** Campos many2one de cada modelo (y a qué modelo apuntan). */
const M2O: Record<string, Record<string, string>> = {
  'tms.citation': { empresa_id: 'tms.transportista', transport_id: 'tms.transport', transport_type_id: 'tms.transport.type', service_id: 'tms.service' },
  'tms.roadmap': { transport_id: 'tms.transport', citation_id: 'tms.citation' },
  'tms.roadmap.line': { roadmap_id: 'tms.roadmap', tms_stock_picking_id: 'tms.stock.picking', partner_id: 'res.partner', transport_id: 'tms.transport' },
  'tms.stock.picking': { partner_id: 'res.partner', tms_roadmap_line_id: 'tms.roadmap.line', tms_roadmap_id: 'tms.roadmap', tms_citation_id: 'tms.citation', carrier_id: 'tms.transportista' },
  'tms.transport': { transport_type_id: 'tms.transport.type', transportista_id: 'tms.transportista' },
  'tms.transportista': { partner_id: 'res.partner' },
}

const OBLIGATORIOS: Record<string, string[]> = {
  'tms.citation': ['empresa_id', 'transport_id', 'service_id', 'date', 'area', 'hour_citation'],
  'tms.roadmap': ['date', 'area'],
  'tms.roadmap.line': ['type_roadmap'],
}

const SELECCIONES: Record<string, Record<string, string[]>> = {
  'tms.citation': { area: ['pg', 'gc', 'millan', 'other'], state: ['draft', 'pending', 'completed', 'canceled'] },
  'tms.roadmap': { area: ['pg', 'gc', 'millan', 'other'], state: ['draft', 'pending', 'completed', 'canceled'], in_ruta: ['1', '2', '3', '4', '5', '6'] },
  'tms.roadmap.line': { in_ruta: ['1', '2', '3', '4', '5', '6'], type_roadmap: ['delivery', 'pickup', 'samples'] },
  'tms.stock.picking': { delivery_state: ['no', 'delivered', 'returned'] },
}

class ErrorOdoo extends Error {
  constructor(
    readonly nombre: string,
    mensaje: string,
  ) {
    super(mensaje)
  }
}
const validacion = (m: string) => new ErrorOdoo('odoo.exceptions.ValidationError', m)

export type OdooFalso = {
  url: string
  db: string
  usuario: string
  clave: string
  llamadas: Llamada[]
  /** Los registros de un modelo (para mirar en los tests). */
  tabla: (modelo: string) => Registro[]
  registro: (modelo: string, id: number) => Registro | undefined
  /** Agrega registros a mano (vehículos, remitos…). */
  sembrar: (modelo: string, registros: Registro[]) => void
  /** Mensajes del chatter. */
  mensajes: { modelo: string; id: number; cuerpo: string }[]
  /** Las llamadas que escriben (create, write, unlink, action_*, message_post). */
  escrituras: () => Llamada[]
  /** Hace fallar la próxima llamada a ese método. */
  fallarProxima: (metodo: string, mensaje?: string) => void
  cerrar: () => Promise<void>
}

export async function iniciarOdooFalso(opciones: { db?: string; usuario?: string; clave?: string } = {}): Promise<OdooFalso> {
  const db = opciones.db ?? 'odoo_prueba'
  const usuario = opciones.usuario ?? 'api.tms'
  const clave = opciones.clave ?? 'clave-de-prueba'
  const UID = 77
  const tablas = new Map<string, Map<number, Registro>>()
  const secuencias = new Map<string, number>()
  const llamadas: Llamada[] = []
  const mensajes: { modelo: string; id: number; cuerpo: string }[] = []
  let proximoId = 5000
  const fallas = new Map<string, string>()

  const tabla = (modelo: string) => {
    let t = tablas.get(modelo)
    if (!t) tablas.set(modelo, (t = new Map()))
    return t
  }
  const sembrar = (modelo: string, registros: Registro[]) => {
    for (const r of registros) tabla(modelo).set(r.id, { ...r })
  }

  // Datos base: el servicio PG y un tipo de vehículo.
  sembrar('tms.service', [
    { id: 10, name: 'PEDIDOS GENERALES', code: 'PG', active: true },
    { id: 11, name: 'Retiro', code: 'RET', active: true },
  ])
  sembrar('tms.transport.type', [{ id: 368, name: 'Camión mediano', code: 'CM', active: true }])

  const nombreDe = (modelo: string, id: number): string => {
    const r = tabla(modelo).get(id)
    return String(r?.name ?? `${modelo},${id}`)
  }

  const siguiente = (codigo: string, prefijo: string) => {
    const n = (secuencias.get(codigo) ?? 0) + 1
    secuencias.set(codigo, n)
    return `${prefijo}${String(n).padStart(5, '0')}`
  }

  function validar(modelo: string, r: Registro) {
    for (const campo of OBLIGATORIOS[modelo] ?? []) {
      if (r[campo] === undefined || r[campo] === false || r[campo] === null || r[campo] === '') throw validacion(`Falta el campo obligatorio ${campo} en ${modelo}`)
    }
    for (const [campo, valores] of Object.entries(SELECCIONES[modelo] ?? {})) {
      const v = r[campo]
      if (v !== undefined && v !== false && !valores.includes(v as string)) throw validacion(`Valor inválido para ${modelo}.${campo}: ${JSON.stringify(v)}`)
    }
    for (const [campo, destino] of Object.entries(M2O[modelo] ?? {})) {
      const v = r[campo]
      if (v !== undefined && v !== false && v !== null) {
        if (typeof v !== 'number') throw validacion(`${modelo}.${campo} tiene que ser un id (vino ${JSON.stringify(v)})`)
        if (tablas.has(destino) && !tabla(destino).has(v)) throw new ErrorOdoo('odoo.exceptions.MissingError', `${destino}(${v}) no existe`)
      }
    }
    if (modelo === 'tms.citation') {
      for (const campo of ['hour_citation', 'hour_arrival']) {
        const v = r[campo]
        if (typeof v === 'number' && (v < 0 || v >= 24)) throw validacion('La hora debe estar entre 0 y 24.')
      }
    }
  }

  /** Lo que Odoo recalcula (related store, compute store). */
  function recalcular() {
    const remitos = tabla('tms.stock.picking')
    for (const r of remitos.values()) {
      const linea = r.tms_roadmap_line_id ? tabla('tms.roadmap.line').get(r.tms_roadmap_line_id as number) : undefined
      if (r.tms_roadmap_line_id && !linea) r.tms_roadmap_line_id = false
      const hoja = linea?.roadmap_id ? tabla('tms.roadmap').get(linea.roadmap_id as number) : undefined
      r.tms_roadmap_id = hoja ? hoja.id : false
      r.tms_citation_id = hoja?.citation_id ? hoja.citation_id : false
    }
    for (const h of tabla('tms.roadmap').values()) {
      const lineas = [...tabla('tms.roadmap.line').values()].filter((l) => l.roadmap_id === h.id && !l.is_canceled)
      h.total_bulk_defendant = lineas.reduce((s, l) => s + Number(l.bulk_defendant ?? 0), 0)
    }
    for (const l of tabla('tms.roadmap.line').values()) {
      const h = l.roadmap_id ? tabla('tms.roadmap').get(l.roadmap_id as number) : undefined
      l.state = h?.state ?? 'draft'
      l.transport_id = h?.transport_id ?? false
    }
  }

  function cumple(r: Registro, dominio: unknown[]): boolean {
    return dominio.every((cond) => {
      if (!Array.isArray(cond)) return true
      const [campo, op, valor] = cond as [string, string, unknown]
      let v = r[campo]
      if (v === undefined) v = false
      switch (op) {
        case '=':
          return v === valor
        case '!=':
          return v !== valor
        case 'in':
          return (valor as unknown[]).includes(v)
        case 'not in':
          return !(valor as unknown[]).includes(v)
        case '>=':
          return (v as number | string) >= (valor as number | string)
        case '<=':
          return (v as number | string) <= (valor as number | string)
        default:
          throw new ErrorOdoo('ValueError', `Operador no soportado en el Odoo falso: ${op}`)
      }
    })
  }

  function leerRegistro(modelo: string, r: Registro, campos?: string[]): Record<string, unknown> {
    const salida: Record<string, unknown> = { id: r.id }
    const lista = campos?.length ? campos : Object.keys(r)
    for (const c of lista) {
      if (c === 'id') continue
      const v = r[c]
      const destino = M2O[modelo]?.[c]
      if (destino) salida[c] = typeof v === 'number' ? [v, nombreDe(destino, v)] : false
      else salida[c] = v === undefined || v === null ? false : v
    }
    return salida
  }

  function crear(modelo: string, valores: Record<string, unknown>): number {
    const id = ++proximoId
    const r: Registro = { id, ...valores }
    if (modelo === 'tms.citation') {
      r.name ??= siguiente('tms.citation', 'CT/')
      r.state ??= 'draft'
      r.area ??= 'pg'
      r.hour_citation ??= 7
      r.hour_arrival ??= 14
    } else if (modelo === 'tms.roadmap') {
      r.name ??= siguiente('tms.roadmap', 'HDR/')
      r.state ??= 'draft'
      r.area ??= 'pg'
      r.in_ruta ??= '1'
      r.assistants ??= 0
    } else if (modelo === 'tms.roadmap.line') {
      r.name ??= 'New'
      r.date ??= new Date().toISOString().slice(0, 19).replace('T', ' ')
      r.type_roadmap ??= 'delivery'
      r.in_ruta ??= '1'
      r.is_canceled ??= false
      r.bulk_defendant ??= 0
      r.bulk_picking ??= 0
    }
    validar(modelo, r)
    tabla(modelo).set(id, r)
    if (modelo === 'tms.roadmap.line' && r.tms_stock_picking_id) {
      const remito = tabla('tms.stock.picking').get(r.tms_stock_picking_id as number)
      if (remito) remito.tms_roadmap_line_id = id
    }
    recalcular()
    return id
  }

  function escribir(modelo: string, ids: number[], valores: Record<string, unknown>) {
    for (const id of ids) {
      const r = tabla(modelo).get(id)
      if (!r) throw new ErrorOdoo('odoo.exceptions.MissingError', `${modelo}(${id}) no existe o fue borrado`)
      const nuevo = { ...r, ...valores }
      validar(modelo, nuevo)
      Object.assign(r, valores)
      if (modelo === 'tms.roadmap.line') {
        // Igual que el write de Odoo: vincula el remito del renglón (el "else" de Odoo no hace nada).
        if (r.tms_stock_picking_id) {
          const remito = tabla('tms.stock.picking').get(r.tms_stock_picking_id as number)
          if (remito) remito.tms_roadmap_line_id = r.id
        }
      }
    }
    recalcular()
    return true
  }

  function borrar(modelo: string, ids: number[]) {
    for (const id of ids) {
      if (!tabla(modelo).has(id)) throw new ErrorOdoo('odoo.exceptions.MissingError', `${modelo}(${id}) no existe o fue borrado`)
      if (modelo === 'tms.roadmap') {
        for (const l of [...tabla('tms.roadmap.line').values()]) if (l.roadmap_id === id) tabla('tms.roadmap.line').delete(l.id)
      }
      tabla(modelo).delete(id)
    }
    recalcular()
    return true
  }

  function accion(modelo: string, metodo: string, ids: number[]) {
    if (modelo !== 'tms.citation') throw new ErrorOdoo('AttributeError', `${modelo} no tiene ${metodo}`)
    for (const id of ids) {
      const c = tabla(modelo).get(id)
      if (!c) throw new ErrorOdoo('odoo.exceptions.MissingError', `${modelo}(${id}) no existe`)
      const hojas = [...tabla('tms.roadmap').values()].filter((h) => h.citation_id === id)
      if (metodo === 'action_post') {
        if (c.state === 'canceled') throw validacion('No se pueden publicar hojas de ruta canceladas.')
        c.state = 'pending'
        for (const h of hojas) h.state = 'pending'
        mensajes.push({ modelo, id, cuerpo: 'La hoja de ruta ha sido publicada.' })
      } else if (metodo === 'action_completed') {
        if (c.state === 'completed') throw validacion('No se pueden completar hojas de ruta ya completadas.')
        if (c.state === 'canceled') throw validacion('No se pueden completar hojas de ruta canceladas.')
        c.state = 'completed'
        for (const h of hojas) h.state = 'completed'
        mensajes.push({ modelo, id, cuerpo: 'La hoja de ruta ha sido completada.' })
      } else if (metodo === 'action_cancel') {
        if (c.state === 'canceled') throw validacion('La hoja de ruta ya está cancelada.')
        c.state = 'canceled'
        for (const h of hojas) h.state = 'canceled'
        mensajes.push({ modelo, id, cuerpo: 'La hoja de ruta ha sido cancelada.' })
      } else throw new ErrorOdoo('AttributeError', `${modelo} no tiene ${metodo}`)
    }
    recalcular()
    return true
  }

  function ejecutar(modelo: string, metodo: string, args: unknown[], kwargs: Record<string, unknown>): unknown {
    const falla = fallas.get(metodo)
    if (falla !== undefined) {
      fallas.delete(metodo)
      throw new ErrorOdoo('odoo.exceptions.UserError', falla)
    }
    switch (metodo) {
      case 'search_read': {
        const dominio = (args[0] ?? kwargs.domain ?? []) as unknown[]
        const campos = (args[1] ?? kwargs.fields) as string[] | undefined
        let filas = [...tabla(modelo).values()].filter((r) => cumple(r, dominio))
        if (kwargs.order === 'id') filas.sort((a, b) => a.id - b.id)
        if (typeof kwargs.limit === 'number') filas = filas.slice(0, kwargs.limit)
        return filas.map((r) => leerRegistro(modelo, r, campos))
      }
      case 'search': {
        const dominio = (args[0] ?? []) as unknown[]
        return [...tabla(modelo).values()].filter((r) => cumple(r, dominio)).map((r) => r.id)
      }
      case 'read': {
        const ids = args[0] as number[]
        const campos = (args[1] ?? kwargs.fields) as string[] | undefined
        return ids.map((id) => {
          const r = tabla(modelo).get(id)
          if (!r) throw new ErrorOdoo('odoo.exceptions.MissingError', 'Record does not exist or has been deleted.')
          return leerRegistro(modelo, r, campos)
        })
      }
      case 'create': {
        const v = args[0]
        return Array.isArray(v) ? v.map((x) => crear(modelo, x as Record<string, unknown>)) : crear(modelo, v as Record<string, unknown>)
      }
      case 'write':
        return escribir(modelo, args[0] as number[], args[1] as Record<string, unknown>)
      case 'unlink':
        return borrar(modelo, args[0] as number[])
      case 'message_post': {
        const ids = args[0] as number[]
        for (const id of ids) mensajes.push({ modelo, id, cuerpo: String(kwargs.body ?? '') })
        return ++proximoId
      }
      default:
        if (metodo.startsWith('action_')) return accion(modelo, metodo, args[0] as number[])
        throw new ErrorOdoo('AttributeError', `El Odoo falso no sabe hacer ${modelo}.${metodo}`)
    }
  }

  const servidor = http.createServer((req, res) => {
    let cuerpo = ''
    req.on('data', (d) => (cuerpo += d))
    req.on('end', () => {
      const responder = (datos: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(datos))
      }
      let id: unknown = null
      try {
        if (req.url !== '/jsonrpc' || req.method !== 'POST') {
          res.writeHead(404)
          res.end()
          return
        }
        const j = JSON.parse(cuerpo) as { id: unknown; params: { service: string; method: string; args: unknown[] } }
        id = j.id
        const { service, method, args } = j.params
        if (service === 'common' && method === 'login') {
          const [d, u, c] = args as string[]
          return responder({ jsonrpc: '2.0', id, result: d === db && u === usuario && c === clave ? UID : false })
        }
        if (service === 'common' && method === 'version') return responder({ jsonrpc: '2.0', id, result: { server_version: '19.0' } })
        if (service === 'object' && method === 'execute_kw') {
          const [d, uid, c, modelo, metodo, a, kw] = args as [string, number, string, string, string, unknown[], Record<string, unknown> | undefined]
          if (d !== db || uid !== UID || c !== clave) throw new ErrorOdoo('odoo.exceptions.AccessDenied', 'Access Denied')
          llamadas.push({ modelo, metodo, args: a, kwargs: kw ?? {} })
          return responder({ jsonrpc: '2.0', id, result: ejecutar(modelo, metodo, a ?? [], kw ?? {}) })
        }
        throw new ErrorOdoo('KeyError', `Servicio desconocido ${service}.${method}`)
      } catch (err) {
        const e = err as ErrorOdoo
        responder({ jsonrpc: '2.0', id, error: { code: 200, message: 'Odoo Server Error', data: { name: e.nombre ?? 'Exception', message: e.message, debug: '' } } })
      }
    })
  })
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok))
  const { port } = servidor.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${port}`,
    db,
    usuario,
    clave,
    llamadas,
    mensajes,
    tabla: (modelo) => [...tabla(modelo).values()],
    registro: (modelo, id) => tabla(modelo).get(id),
    sembrar,
    escrituras: () => llamadas.filter((l) => ['create', 'write', 'unlink', 'message_post'].includes(l.metodo) || l.metodo.startsWith('action_')),
    fallarProxima: (metodo, m = 'Falla simulada') => void fallas.set(metodo, m),
    cerrar: () => new Promise<void>((ok) => servidor.close(() => ok())),
  }
}
