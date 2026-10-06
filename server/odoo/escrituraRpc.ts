/**
 * Qué escribe el TMS en Odoo (módulo tms_service) y cómo, sin depender del transporte: recibe la
 * función que ejecuta un método de un modelo (execute_kw). La usa OdooJsonRpc y la prueban los
 * tests contra un Odoo falso (odooFalso.ts).
 *
 * Lo que se respeta del módulo de Odoo (ver docs/odoo.md):
 *  - Los números (CT/…, HDR/…) los pone Odoo con su secuencia al crear: nunca se mandan.
 *  - Tipo de vehículo y patentes se copian del vehículo, como el onchange del formulario.
 *  - Los renglones se crean con `tms_stock_picking_id`: el create/write del renglón deja el remito
 *    apuntando a él (`tms_roadmap_line_id`) y de ahí salen la hoja y la citación del remito.
 *    Al borrar un renglón, Odoo limpia el remito solo (ondelete set null).
 *  - Los estados cambian con los mismos botones de la pantalla (action_post, action_completed,
 *    action_cancel), que además dejan su mensaje en el chatter.
 *  - Los renglones del TMS llevan "TMS" en su Etiqueta (`name`, que la lista no muestra): así se
 *    distinguen de los que alguien agregue a mano, que no se tocan.
 */
import { aHoraOdoo, hhmm, ZONA_HORARIA } from '../../shared/tiempo'
import type { CierreParaOdoo, DetalleEntrega, JornadaParaOdoo, RemitoEnOtraCitacion, ResultadoEscritura } from './tipos'

export type Ejecutar = <T>(modelo: string, metodo: string, args: unknown[], kwargs?: Record<string, unknown>) => Promise<T>

type Rec = Record<string, unknown> & { id: number }

export const MODELOS = {
  citacion: 'tms.citation',
  hoja: 'tms.roadmap',
  renglon: 'tms.roadmap.line',
  remito: 'tms.stock.picking',
  vehiculo: 'tms.transport',
  servicio: 'tms.service',
} as const

/** Etiqueta (`name`) de los renglones que escribe el TMS. */
export const MARCA_RENGLON = 'TMS'

/**
 * Un error de Odoo al escribir una jornada cuando la citación ya existía o se llegó a crear: lleva su id para que el
 * TMS la guarde (si no, un camión que después se saca del plan dejaría esa citación viva en Odoo).
 */
export class ErrorConCitacion extends Error {
  constructor(
    causa: unknown,
    readonly citacionId: number,
  ) {
    super(String((causa as Error)?.message ?? causa))
  }
}

/**
 * Odoo no lo va a aceptar nunca tal como está (el remito o la citación no existen, la citación está cancelada):
 * reintentar no sirve. La cola de lo que marca el chofer lo da por fallido enseguida en vez de esperar días.
 */
export class ErrorOdooDefinitivo extends Error {}

/** El id de la citación que quedó en Odoo según el error de una escritura (null si no se sabe de ninguna). */
export function citacionDelError(err: unknown): number | null {
  return err instanceof ErrorConCitacion ? err.citacionId : null
}

/** Id de un many2one tal como lo devuelve Odoo ([id, nombre] o false). */
export const idDe = (v: unknown): number | null => (Array.isArray(v) ? (v[0] as number) : typeof v === 'number' ? v : null)
const texto = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)

/** Lo que hay que escribir para que `actual` quede como `deseado` (vacío = ya está igual). */
export function diferencias(actual: Record<string, unknown>, deseado: Record<string, unknown>): Record<string, unknown> {
  const cambios: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(deseado)) {
    let a = actual[k]
    if (Array.isArray(a)) a = a[0]
    if (a === undefined || a === null || a === '') a = false
    const b = v === undefined || v === null || v === '' ? false : v
    const iguales = typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : a === b
    if (!iguales) cambios[k] = v
  }
  return cambios
}

/** Hora del día para Odoo (float, 7.25 = 7:15). Odoo no acepta 24 ni más: se topea en 23:59. */
export function horaParaOdoo(min: number): number {
  return aHoraOdoo(Math.max(0, Math.min(Math.round(min), 24 * 60 - 1)))
}

function fechaHoraBA(d: Date): string {
  return new Intl.DateTimeFormat('es-AR', { timeZone: ZONA_HORARIA, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(d)
    .replace(',', ' a las')
}

/** El texto que queda en el chatter del remito. */
export function textoEntrega(estado: 'delivered' | 'returned' | 'no', cuando: Date, d: DetalleEntrega = {}): string {
  const partes: string[] = []
  if (estado === 'delivered') partes.push(`Entregado el ${fechaHoraBA(cuando)} (TMS).`)
  else if (estado === 'returned') partes.push(`No entregado el ${fechaHoraBA(cuando)}: vuelve al depósito (TMS).`)
  else partes.push(`El TMS deshizo la entrega el ${fechaHoraBA(cuando)}: vuelve a "No entregado".`)
  if (d.receptor) partes.push(`Recibió: ${d.receptor}.`)
  if (d.bultos != null) partes.push(`Bultos: ${d.bultos}.`)
  if (d.motivo) partes.push(`Motivo: ${d.motivo}.`)
  if (d.nota) partes.push(`Nota: ${d.nota}`)
  return partes.join(' ')
}

export type ResultadoJornada = ResultadoEscritura & { enOtraCitacion: RemitoEnOtraCitacion[] }

export class EscritorOdoo {
  private servicioPg: number | null = null

  constructor(
    private x: Ejecutar,
    private opciones: { hojaPor: 'jornada' | 'vuelta' } = { hojaPor: 'jornada' },
  ) {}

  private buscar<T extends Rec = Rec>(modelo: string, dominio: unknown[], campos: string[], extra: Record<string, unknown> = {}): Promise<T[]> {
    return this.x<T[]>(modelo, 'search_read', [dominio], { fields: campos, context: { active_test: false }, ...extra })
  }

  private async uno<T extends Rec = Rec>(modelo: string, id: number, campos: string[]): Promise<T | null> {
    const [r] = await this.buscar<T>(modelo, [['id', '=', id]], campos)
    return r ?? null
  }

  private async crear(modelo: string, valores: Record<string, unknown>): Promise<number> {
    const id = await this.x<number | number[]>(modelo, 'create', [valores])
    return Array.isArray(id) ? id[0] : id
  }

  private escribir(modelo: string, ids: number[], valores: Record<string, unknown>): Promise<boolean> {
    return this.x<boolean>(modelo, 'write', [ids, valores])
  }

  /** El servicio "PEDIDOS GENERALES" (código PG), como lo busca el botón GENERAR CITACIÓN de Odoo. */
  async servicioPG(): Promise<number> {
    if (this.servicioPg) return this.servicioPg
    const [s] = await this.buscar(MODELOS.servicio, [['code', '=', 'PG']], ['id', 'name'], { limit: 1 })
    if (!s) throw new Error('No existe en Odoo el Servicio con código PG ("PEDIDOS GENERALES"): hay que crearlo antes de citar.')
    this.servicioPg = s.id
    return s.id
  }

  /**
   * Crea o actualiza la citación de una jornada y su hoja de ruta. Si algo falla con la citación ya creada (o
   * adoptada), el error es un ErrorConCitacion con su id: el TMS la guarda igual, así un camión que después se saca
   * del plan cancela esa citación en vez de dejarla viva en Odoo.
   */
  async escribirJornada(j: JornadaParaOdoo): Promise<ResultadoJornada> {
    const conocida: { citacionId: number | null } = { citacionId: null }
    try {
      return await this.escribirJornadaEn(j, conocida)
    } catch (err) {
      throw conocida.citacionId != null && !(err instanceof ErrorConCitacion) ? new ErrorConCitacion(err, conocida.citacionId) : err
    }
  }

  /** La citación viva (borrador o pendiente) de ese camión, ese día y esa área, si hay. */
  private async citacionViva(j: JornadaParaOdoo, campos: string[]): Promise<Rec | undefined> {
    const [viva] = await this.buscar(
      MODELOS.citacion,
      [
        ['date', '=', j.fecha],
        ['transport_id', '=', j.vehiculoOdooId],
        ['area', '=', j.area],
        ['state', 'in', ['draft', 'pending']],
      ],
      campos,
      { order: 'id', limit: 1 },
    )
    return viva
  }

  private async escribirJornadaEn(j: JornadaParaOdoo, conocida: { citacionId: number | null }): Promise<ResultadoJornada> {
    const avisos: string[] = []
    const servicio = j.servicioOdooId ?? (await this.servicioPG())
    const vehiculo = await this.uno(MODELOS.vehiculo, j.vehiculoOdooId, ['name', 'patente_trc', 'patente_semi', 'transport_type_id', 'transportista_id'])
    if (!vehiculo) throw new Error(`El vehículo ${j.vehiculoOdooId} no existe en Odoo.`)
    const patenteTractor = texto(vehiculo.patente_trc)
    const patenteSemi = texto(vehiculo.patente_semi)
    // Igual que el onchange de la hoja de ruta: la del tractor y, si hay semi, la del semi.
    const patenteHoja = patenteSemi ?? patenteTractor

    // ── La citación
    const valoresCitacion: Record<string, unknown> = {
      date: j.fecha,
      empresa_id: j.transportistaOdooId,
      transport_id: j.vehiculoOdooId,
      transport_type_id: idDe(vehiculo.transport_type_id) ?? false,
      patente_tractor: patenteTractor ?? false,
      patente_semi: patenteSemi ?? false,
      service_id: servicio,
      area: j.area,
      hour_citation: horaParaOdoo(j.horaCitacion),
    }
    if (j.observaciones !== undefined) valoresCitacion.observations = j.observaciones || false
    const camposCitacion = ['name', 'state', ...Object.keys(valoresCitacion)]
    let citacion: Rec | null = null
    let reemplaza: string | null = null
    if (j.citacionId) {
      const c = await this.uno(MODELOS.citacion, j.citacionId, camposCitacion)
      if (c?.state === 'completed') throw new Error(`La citación ${c.name} ya está despachada en Odoo: no se modifica.`)
      if (c?.state === 'canceled') reemplaza = `La citación ${c.name} estaba cancelada en Odoo`
      else if (c) citacion = c
      else reemplaza = `La citación ${j.citacionId} ya no existe en Odoo`
    }
    if (!citacion) {
      // Antes de crear: ¿ya hay una citación viva de reparto para ese camión ese día? Puede ser la que creó un
      // intento anterior que falló a mitad de camino (o cuya respuesta no llegó), o una que cargó una persona. Se usa
      // esa: el mismo camión no queda citado (y pago) dos veces.
      const viva = await this.citacionViva(j, camposCitacion)
      if (viva) {
        citacion = viva
        avisos.push(`${reemplaza ? `${reemplaza}: se` : 'Se'} usó la citación ${viva.name} que ya estaba en Odoo para ese camión ese día.`)
      } else if (reemplaza) avisos.push(`${reemplaza}: se creó una nueva.`)
    }
    if (citacion) {
      conocida.citacionId = citacion.id
      // El servicio y el área de una citación que ya existe no se tocan (si la cargó una persona, son suyos).
      const { service_id: _servicio, area: _area, ...aActualizar } = valoresCitacion
      const cambios = diferencias(citacion, aActualizar)
      if (Object.keys(cambios).length) await this.escribir(MODELOS.citacion, [citacion.id], cambios)
    } else {
      let id: number
      try {
        id = await this.crear(MODELOS.citacion, valoresCitacion)
      } catch (err) {
        // La respuesta pudo perderse con la citación ya creada (un corte, un timeout). Antes de crear no había ninguna
        // viva de ese camión ese día: si ahora aparece una, es la que se acaba de crear.
        const creada = await this.citacionViva(j, ['id']).catch(() => undefined)
        if (creada) conocida.citacionId = creada.id
        throw err
      }
      conocida.citacionId = id
      citacion = await this.uno(MODELOS.citacion, id, ['name', 'state'])
      if (!citacion) throw new Error('Odoo creó la citación pero no la devuelve.')
    }
    const citacionId = citacion.id

    // ── Las hojas de ruta: una por jornada (con la vuelta en cada renglón) o una por vuelta.
    const vueltas = j.vueltas.filter((v) => v.remitos.length).sort((a, b) => a.numero - b.numero)
    const grupos: { inRuta: number; vueltas: number[] }[] =
      this.opciones.hojaPor === 'vuelta'
        ? vueltas.map((v) => ({ inRuta: v.numero, vueltas: [v.numero] }))
        : vueltas.length
          ? [{ inRuta: Math.max(...vueltas.map((v) => v.numero)), vueltas: vueltas.map((v) => v.numero) }]
          : []
    for (const g of grupos) if (g.inRuta < 1 || g.inRuta > 6) throw new Error(`Odoo admite vueltas del 1 al 6 (vino la ${g.inRuta}).`)

    const hojas = await this.buscar(MODELOS.hoja, [['citation_id', '=', citacionId]], ['name', 'state', 'in_ruta', 'date', 'transport_id', 'patente', 'area', 'assistants', 'citation_id'], { order: 'id' })
    const renglones = hojas.length
      ? await this.buscar(
          MODELOS.renglon,
          [['roadmap_id', 'in', hojas.map((h) => h.id)]],
          ['name', 'roadmap_id', 'tms_stock_picking_id', 'in_ruta', 'partner_id', 'direction', 'bulk_defendant', 'type_roadmap'],
          { order: 'id' },
        )
      : []
    const deLaHoja = (hojaId: number) => renglones.filter((r) => idDe(r.roadmap_id) === hojaId)
    const tieneDelTms = (hojaId: number) => deLaHoja(hojaId).some((r) => r.name === MARCA_RENGLON)

    const usadas = new Set<number>()
    const hojaPorVuelta: Record<number, number> = {}
    for (const g of grupos) {
      const libres = hojas.filter((h) => !usadas.has(h.id))
      const mismaVuelta = (h: Rec) => this.opciones.hojaPor !== 'vuelta' || Number(h.in_ruta) === g.inRuta
      // Primero la que ya tiene renglones del TMS; si no, una vacía del mismo día (nunca una armada a mano).
      const hoja =
        libres.find((h) => mismaVuelta(h) && tieneDelTms(h.id)) ??
        libres.find((h) => tieneDelTms(h.id)) ??
        libres.find((h) => mismaVuelta(h) && deLaHoja(h.id).length === 0 && h.date === j.fecha)
      const valoresHoja: Record<string, unknown> = {
        date: j.fecha,
        transport_id: j.vehiculoOdooId,
        patente: patenteHoja ?? false,
        area: j.area,
        citation_id: citacionId,
        in_ruta: String(g.inRuta),
        assistants: Math.max(0, Math.round(j.ayudantes ?? 0)),
      }
      let hojaId: number
      if (hoja) {
        const cambios = diferencias(hoja, valoresHoja)
        if (Object.keys(cambios).length) await this.escribir(MODELOS.hoja, [hoja.id], cambios)
        hojaId = hoja.id
      } else {
        hojaId = await this.crear(MODELOS.hoja, valoresHoja)
      }
      usadas.add(hojaId)
      for (const v of g.vueltas) hojaPorVuelta[v] = hojaId
    }

    // ── Los renglones: uno por remito. Se reconcilian contra lo que ya hay en TODAS las hojas de la
    // citación (un remito pudo cambiar de vuelta o de hoja).
    type Deseado = { remitoOdooId: number; valores: Record<string, unknown> }
    const deseados = new Map<number, Deseado>()
    for (const v of vueltas) {
      for (const r of v.remitos) {
        if (deseados.has(r.remitoOdooId)) {
          avisos.push(`El remito ${r.remitoOdooId} venía dos veces en la jornada: va una sola.`)
          continue
        }
        deseados.set(r.remitoOdooId, {
          remitoOdooId: r.remitoOdooId,
          valores: {
            name: MARCA_RENGLON,
            roadmap_id: hojaPorVuelta[v.numero],
            tms_stock_picking_id: r.remitoOdooId,
            partner_id: r.partnerOdooId ?? false,
            direction: texto(r.direccion) ?? false,
            type_roadmap: 'delivery',
            in_ruta: String(v.numero),
            bulk_defendant: Math.round(r.bultos * 100) / 100,
          },
        })
      }
    }

    // Lo que ya viajó (entregado, o anulado con el camión ya en la calle) no se agrega, pero su renglón tampoco se borra:
    // es lo que llevó el camión.
    const conservar = new Set(j.conservar ?? [])
    const borrar: number[] = []
    const actualizar: { id: number; cambios: Record<string, unknown> }[] = []
    const yaEstan = new Set<number>()
    for (const r of renglones) {
      const remito = idDe(r.tms_stock_picking_id)
      const deseado = remito ? deseados.get(remito) : undefined
      if (deseado && !yaEstan.has(remito!)) {
        // Si alguien lo había cargado a mano en esta citación, el TMS lo adopta.
        yaEstan.add(remito!)
        const cambios = diferencias(r, deseado.valores)
        delete cambios.tms_stock_picking_id
        if (Object.keys(cambios).length) actualizar.push({ id: r.id, cambios })
      } else if (r.name === MARCA_RENGLON && !(remito != null && conservar.has(remito))) {
        borrar.push(r.id)
      }
    }
    const nuevos = [...deseados.values()].filter((d) => !yaEstan.has(d.remitoOdooId))

    // Los remitos nuevos: ¿existen? ¿ya están en otra citación?
    const enOtraCitacion: RemitoEnOtraCitacion[] = []
    let aCrear = nuevos
    if (nuevos.length) {
      const remitos = await this.buscar(MODELOS.remito, [['id', 'in', nuevos.map((n) => n.remitoOdooId)]], ['name', 'tms_citation_id', 'delivery_state'])
      const porId = new Map(remitos.map((r) => [r.id, r]))
      aCrear = nuevos.filter((n) => {
        if (!porId.has(n.remitoOdooId)) avisos.push(`El remito ${n.remitoOdooId} no existe en Odoo: quedó afuera de la hoja de ruta.`)
        return porId.has(n.remitoOdooId)
      })
      // Un remito que vuelve a salir después de no entregarse sigue apuntando a la citación de la vuelta anterior
      // (su renglón queda cancelado, la citación suele estar despachada): eso no es "estar en otra citación".
      const otras = aCrear
        .map((n) => porId.get(n.remitoOdooId)!)
        .filter((r) => r.delivery_state !== 'returned')
        .map((r) => idDe(r.tms_citation_id))
        .filter((x): x is number => x != null && x !== citacionId)
      const vivas = otras.length
        ? new Set((await this.buscar(MODELOS.citacion, [['id', 'in', [...new Set(otras)]], ['state', 'in', ['draft', 'pending']]], ['id'])).map((c) => c.id))
        : new Set<number>()
      for (const n of aCrear) {
        const r = porId.get(n.remitoOdooId)!
        const otra = idDe(r.tms_citation_id)
        if (otra && otra !== citacionId && r.delivery_state !== 'returned' && vivas.has(otra)) {
          const nombre = Array.isArray(r.tms_citation_id) ? String(r.tms_citation_id[1]) : String(otra)
          enOtraCitacion.push({ remitoOdooId: r.id, remito: String(r.name), citacionId: otra, citacion: nombre })
        }
      }
    }

    // Primero se borra (suelta los remitos), después se actualiza y al final se crea.
    if (borrar.length) await this.x<boolean>(MODELOS.renglon, 'unlink', [borrar])
    for (const a of actualizar) await this.escribir(MODELOS.renglon, [a.id], a.cambios)
    if (aCrear.length) await this.x<number[]>(MODELOS.renglon, 'create', [aCrear.map((n) => n.valores)])

    // Hojas que quedaron de más (menos vueltas que antes): se borran sólo si tenían únicamente
    // renglones del TMS (que ya se borraron). Una hoja armada a mano, o con algo que ya viajó, no se toca.
    for (const h of hojas) {
      if (usadas.has(h.id)) continue
      const suyos = deLaHoja(h.id)
      if (suyos.length && suyos.every((r) => r.name === MARCA_RENGLON && !conservar.has(idDe(r.tms_stock_picking_id) ?? -1))) {
        await this.x<boolean>(MODELOS.hoja, 'unlink', [[h.id]])
      }
    }

    // ── Confirmada: como el botón Confirmar (citación y hojas en "Pendiente").
    if (j.confirmar !== false) {
      if (citacion.state === 'draft') await this.x(MODELOS.citacion, 'action_post', [[citacionId]])
      else if (citacion.state === 'pending' && usadas.size) {
        const borradores = await this.buscar(MODELOS.hoja, [['id', 'in', [...usadas]], ['state', '=', 'draft']], ['id'])
        if (borradores.length) await this.escribir(MODELOS.hoja, borradores.map((h) => h.id), { state: 'pending' })
      }
    }

    return {
      citacionId,
      citacion: texto(citacion.name) ?? undefined,
      hojasRuta: [...usadas],
      hojaPorVuelta,
      lineas: { creadas: aCrear.length, actualizadas: actualizar.length, borradas: borrar.length },
      avisos,
      enOtraCitacion,
    }
  }

  async marcarEntrega(remitoOdooId: number, estado: 'delivered' | 'returned' | 'no', cuando: Date, detalle: DetalleEntrega = {}): Promise<void> {
    const r = await this.uno(MODELOS.remito, remitoOdooId, ['name', 'delivery_state', 'tms_roadmap_line_id'])
    if (!r) throw new ErrorOdooDefinitivo(`El remito ${remitoOdooId} no existe en Odoo.`)
    if ((r.delivery_state || 'no') !== estado) {
      await this.escribir(MODELOS.remito, [remitoOdooId], { delivery_state: estado })
      await this.x(MODELOS.remito, 'message_post', [[remitoOdooId]], {
        body: textoEntrega(estado, cuando, detalle),
        message_type: 'comment',
        subtype_xmlid: 'mail.mt_note',
      })
    }
    // El renglón de la hoja: "Cancelar Envío" si no se entregó (no cuenta como despachado en el
    // tablero de Odoo y baja la efectividad de la hoja); si después se entregó, se vuelve atrás.
    const renglon = idDe(r.tms_roadmap_line_id)
    if (renglon) {
      const l = await this.uno(MODELOS.renglon, renglon, ['is_canceled'])
      const cancelado = estado === 'returned'
      if (l && Boolean(l.is_canceled) !== cancelado) await this.escribir(MODELOS.renglon, [renglon], { is_canceled: cancelado })
    }
  }

  async cerrarCitacion(c: CierreParaOdoo): Promise<void> {
    const cit = await this.uno(MODELOS.citacion, c.citacionId, ['name', 'state'])
    if (!cit) throw new ErrorOdooDefinitivo(`La citación ${c.citacionId} no existe en Odoo.`)
    if (cit.state === 'canceled') throw new ErrorOdooDefinitivo(`La citación ${cit.name} está cancelada en Odoo: no se cierra.`)
    const valores: Record<string, unknown> = {
      hour_arrival: horaParaOdoo(c.horaFin),
      extra_hours: Math.round((Math.max(0, c.extraMin) / 60) * 10000) / 10000,
    }
    if (c.peajes) {
      valores.tolls_quantity = Math.max(0, Math.round(c.peajes.cantidad))
      valores.tolls_amount = Math.max(0, c.peajes.importe)
    }
    if (c.importeServicio != null) valores.amount_service = c.importeServicio
    if (c.importeExtra != null) valores.amount_extra_hours = c.importeExtra
    if (c.observaciones) valores.observations = c.observaciones
    await this.escribir(MODELOS.citacion, [c.citacionId], valores)
    if (c.completar !== false && cit.state !== 'completed') {
      if (cit.state === 'draft') await this.x(MODELOS.citacion, 'action_post', [[c.citacionId]])
      await this.x(MODELOS.citacion, 'action_completed', [[c.citacionId]])
    }
  }

  async cancelarCitacion(citacionId: number): Promise<void> {
    const cit = await this.uno(MODELOS.citacion, citacionId, ['name', 'state'])
    if (!cit || cit.state === 'canceled') return
    if (cit.state === 'completed') throw new Error(`La citación ${cit.name} ya está despachada en Odoo: no se cancela.`)
    const hojas = await this.buscar(MODELOS.hoja, [['citation_id', '=', citacionId]], ['id'])
    if (hojas.length) {
      const propios = await this.buscar(MODELOS.renglon, [['roadmap_id', 'in', hojas.map((h) => h.id)], ['name', '=', MARCA_RENGLON]], ['id'])
      if (propios.length) await this.x<boolean>(MODELOS.renglon, 'unlink', [propios.map((r) => r.id)])
    }
    await this.x(MODELOS.citacion, 'action_cancel', [[citacionId]])
  }
}

/** Para los logs: "CT/00042 (7:00, 2 vueltas)". */
export function describirJornada(j: JornadaParaOdoo, r?: ResultadoEscritura): string {
  return `${r?.citacion ?? 'citación nueva'} (${hhmm(j.horaCitacion)}, ${j.vueltas.length} vuelta${j.vueltas.length === 1 ? '' : 's'})`
}
