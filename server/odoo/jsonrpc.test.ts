/**
 * La escritura en Odoo (OdooJsonRpc + EscritorOdoo) contra el Odoo falso: qué se crea, que sea
 * idempotente y que respete lo que hace el módulo tms_service.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../config'
import { silentLogger } from '../log'
import { citacionDelError, MARCA_RENGLON } from './escrituraRpc'
import { OdooJsonRpc } from './jsonrpc'
import { iniciarOdooFalso, type OdooFalso } from './odooFalso'
import { OdooSinEscritura, type JornadaParaOdoo } from './tipos'

let odoo: OdooFalso

function cliente(extra: Record<string, string> = {}) {
  const config = loadConfig({ ODOO_URL: odoo.url, ODOO_DB: odoo.db, ODOO_USUARIO: odoo.usuario, ODOO_CLAVE: odoo.clave, ODOO_ESCRITURA: '1', ...extra })
  return new OdooJsonRpc(config, silentLogger)
}

function sembrarBasico(o: OdooFalso) {
  o.sembrar('res.partner', [
    { id: 312, name: 'JUGUETERÍA LA BRUJITA' },
    { id: 490, name: 'EL MUNDO DEL JUGUETE' },
    { id: 4962, name: 'TRANSPORTES BENTO' },
  ])
  o.sembrar('tms.transportista', [{ id: 209, partner_id: 4962, name: 'TRANSPORTES BENTO' }])
  o.sembrar('tms.transport', [
    { id: 592, name: 'Camion Bento 121', patente_trc: 'LGG 987', patente_semi: 'LGG 987', transport_type_id: 368, transportista_id: 209, active: true },
    { id: 601, name: 'Camion BR SEMI', patente_trc: 'SAO034', patente_semi: 'DAR202', transport_type_id: false, transportista_id: 209, active: true },
  ])
  o.sembrar(
    'tms.stock.picking',
    [13263, 13264, 13265, 13266].map((id) => ({ id, name: `RI/${id}`, partner_id: id === 13264 ? 490 : 312, delivery_state: 'no', tms_roadmap_line_id: false, cantidad_bultos: 10 })),
  )
}

const jornada = (extra: Partial<JornadaParaOdoo> = {}): JornadaParaOdoo => ({
  fecha: '2026-10-06',
  citacionId: null,
  transportistaOdooId: 209,
  vehiculoOdooId: 592,
  servicioOdooId: null,
  area: 'pg',
  horaCitacion: 420,
  vueltas: [
    {
      numero: 1,
      remitos: [
        { remitoOdooId: 13263, partnerOdooId: 312, bultos: 8, direccion: 'Gaspar M. de Jovellanos 1235, CABA' },
        { remitoOdooId: 13264, partnerOdooId: 490, bultos: 22, direccion: 'Paracas 253, CABA' },
      ],
    },
    { numero: 2, remitos: [{ remitoOdooId: 13265, partnerOdooId: 312, bultos: 5.5 }] },
  ],
  ayudantes: 2,
  ...extra,
})

beforeEach(async () => {
  odoo = await iniciarOdooFalso()
  sembrarBasico(odoo)
})
afterEach(async () => {
  await odoo.cerrar()
})

describe('escribirJornada', () => {
  it('crea la citación, una hoja de ruta con todas las vueltas y un renglón por remito', async () => {
    const r = await cliente().escribirJornada(jornada())
    const cit = odoo.registro('tms.citation', r.citacionId)!
    expect(cit).toMatchObject({
      name: 'CT/00001',
      date: '2026-10-06',
      empresa_id: 209,
      transport_id: 592,
      transport_type_id: 368,
      patente_tractor: 'LGG 987',
      patente_semi: 'LGG 987',
      service_id: 10,
      area: 'pg',
      hour_citation: 7,
      state: 'pending',
    })
    expect(r.citacion).toBe('CT/00001')
    expect(r.hojasRuta).toHaveLength(1)
    const hoja = odoo.registro('tms.roadmap', r.hojasRuta[0])!
    expect(hoja).toMatchObject({ name: 'HDR/00001', citation_id: r.citacionId, transport_id: 592, patente: 'LGG 987', in_ruta: '2', date: '2026-10-06', assistants: 2, state: 'pending' })
    expect(r.hojaPorVuelta).toEqual({ 1: hoja.id, 2: hoja.id })

    const renglones = odoo.tabla('tms.roadmap.line')
    expect(renglones).toHaveLength(3)
    expect(renglones.map((l) => [l.tms_stock_picking_id, l.in_ruta, l.bulk_defendant, l.type_roadmap, l.name])).toEqual([
      [13263, '1', 8, 'delivery', MARCA_RENGLON],
      [13264, '1', 22, 'delivery', MARCA_RENGLON],
      [13265, '2', 5.5, 'delivery', MARCA_RENGLON],
    ])
    expect(renglones[0]).toMatchObject({ partner_id: 312, direction: 'Gaspar M. de Jovellanos 1235, CABA' })
    // El remito queda apuntando a su renglón, su hoja y su citación (lo hace Odoo).
    expect(odoo.registro('tms.stock.picking', 13263)).toMatchObject({ tms_roadmap_line_id: renglones[0].id, tms_roadmap_id: hoja.id, tms_citation_id: r.citacionId })
    expect(hoja.total_bulk_defendant).toBe(35.5)
    // Confirmada con el botón de Odoo (deja su mensaje).
    expect(odoo.llamadas.some((l) => l.metodo === 'action_post')).toBe(true)
    expect(r.lineas).toEqual({ creadas: 3, actualizadas: 0, borradas: 0 })
  })

  it('es idempotente: la segunda vez no crea ni cambia nada', async () => {
    const c = cliente()
    const r1 = await c.escribirJornada(jornada())
    const antes = odoo.escrituras().length
    const r2 = await c.escribirJornada(jornada({ citacionId: r1.citacionId }))
    expect(r2.citacionId).toBe(r1.citacionId)
    expect(r2.hojasRuta).toEqual(r1.hojasRuta)
    expect(odoo.escrituras().slice(antes)).toEqual([])
    expect(odoo.tabla('tms.citation')).toHaveLength(1)
    expect(odoo.tabla('tms.roadmap')).toHaveLength(1)
    expect(odoo.tabla('tms.roadmap.line')).toHaveLength(3)
  })

  it('al cambiar el plan mueve, saca y agrega renglones sin tocar los cargados a mano', async () => {
    const c = cliente()
    const r1 = await c.escribirJornada(jornada())
    // Alguien agrega a mano un retiro en la hoja de ruta.
    odoo.sembrar('tms.roadmap.line', [{ id: 9001, name: 'New', roadmap_id: r1.hojasRuta[0], type_roadmap: 'pickup', in_ruta: '1', is_canceled: false, bulk_defendant: 3 }])
    const r2 = await c.escribirJornada(
      jornada({
        citacionId: r1.citacionId,
        horaCitacion: 450,
        vueltas: [
          { numero: 1, remitos: [{ remitoOdooId: 13265, partnerOdooId: 312, bultos: 5.5 }] },
          { numero: 2, remitos: [{ remitoOdooId: 13263, partnerOdooId: 312, bultos: 8 }, { remitoOdooId: 13266, partnerOdooId: 312, bultos: 1 }] },
        ],
      }),
    )
    expect(r2.citacionId).toBe(r1.citacionId)
    expect(odoo.registro('tms.citation', r1.citacionId)!.hour_citation).toBe(7.5)
    const renglones = odoo.tabla('tms.roadmap.line')
    const porRemito = new Map(renglones.map((l) => [l.tms_stock_picking_id, l]))
    expect(porRemito.get(13265)!.in_ruta).toBe('1')
    expect(porRemito.get(13263)!.in_ruta).toBe('2')
    expect(porRemito.has(13264)).toBe(false)
    expect(porRemito.get(13266)).toBeTruthy()
    expect(odoo.registro('tms.roadmap.line', 9001)).toBeTruthy()
    // El que salió del plan quedó libre en Odoo.
    expect(odoo.registro('tms.stock.picking', 13264)).toMatchObject({ tms_roadmap_line_id: false, tms_citation_id: false })
    expect(r2.lineas).toEqual({ creadas: 1, actualizadas: 2, borradas: 1 })
  })

  it('con ODOO_HOJA_POR=vuelta escribe una hoja por vuelta y borra la que sobra', async () => {
    const c = cliente({ ODOO_HOJA_POR: 'vuelta' })
    const r1 = await c.escribirJornada(jornada())
    expect(r1.hojasRuta).toHaveLength(2)
    expect(r1.hojasRuta.map((id) => odoo.registro('tms.roadmap', id)!.in_ruta)).toEqual(['1', '2'])
    const r2 = await c.escribirJornada(jornada({ citacionId: r1.citacionId, vueltas: [jornada().vueltas[0]] }))
    expect(r2.hojasRuta).toEqual([r1.hojasRuta[0]])
    expect(odoo.tabla('tms.roadmap')).toHaveLength(1)
    expect(odoo.tabla('tms.roadmap.line')).toHaveLength(2)
  })

  it('copia el tipo y las patentes del vehículo como el formulario de Odoo', async () => {
    const r = await cliente().escribirJornada(jornada({ vehiculoOdooId: 601 }))
    expect(odoo.registro('tms.citation', r.citacionId)).toMatchObject({ patente_tractor: 'SAO034', patente_semi: 'DAR202', transport_type_id: false })
    expect(odoo.registro('tms.roadmap', r.hojasRuta[0])!.patente).toBe('DAR202')
  })

  it('no toca una citación despachada y crea otra si la anterior se canceló', async () => {
    const c = cliente()
    const r1 = await c.escribirJornada(jornada())
    await c.cancelarCitacion(r1.citacionId)
    const r2 = await c.escribirJornada(jornada({ citacionId: r1.citacionId }))
    expect(r2.citacionId).not.toBe(r1.citacionId)
    expect(r2.avisos?.[0]).toMatch(/cancelada/)
    await c.cerrarCitacion({ citacionId: r2.citacionId, horaFin: 900, extraMin: 0 })
    await expect(c.escribirJornada(jornada({ citacionId: r2.citacionId }))).rejects.toThrow(/despachada/)
  })

  it('avisa si un remito ya está en otra citación de Odoo y si no existe', async () => {
    const c = cliente()
    const otra = await c.escribirJornada(jornada({ vehiculoOdooId: 601, vueltas: [{ numero: 1, remitos: [{ remitoOdooId: 13266, partnerOdooId: 312, bultos: 1 }] }] }))
    const r = await c.escribirJornada(
      jornada({ vueltas: [{ numero: 1, remitos: [{ remitoOdooId: 13266, partnerOdooId: 312, bultos: 1 }, { remitoOdooId: 99999, partnerOdooId: null, bultos: 1 }] }] }),
    )
    expect(r.enOtraCitacion).toEqual([{ remitoOdooId: 13266, remito: 'RI/13266', citacionId: otra.citacionId, citacion: 'CT/00001' }])
    expect(r.avisos?.some((a) => a.includes('99999'))).toBe(true)
  })

  it('sin el servicio PG explica qué falta', async () => {
    const vacio = await iniciarOdooFalso()
    const anterior = odoo
    odoo = vacio
    try {
      for (const s of vacio.tabla('tms.service')) s.code = 'X'
      await expect(cliente().escribirJornada(jornada())).rejects.toThrow(/código PG/)
    } finally {
      odoo = anterior
      await vacio.cerrar()
    }
  })

  it('con la escritura apagada no llama a Odoo', async () => {
    const c = cliente({ ODOO_ESCRITURA: '0' })
    await expect(c.escribirJornada(jornada())).rejects.toBeInstanceOf(OdooSinEscritura)
    await expect(c.marcarEntrega(13263, 'delivered', new Date())).rejects.toBeInstanceOf(OdooSinEscritura)
    expect(odoo.llamadas).toHaveLength(0)
  })
})

describe('lectura', () => {
  it('los importes y horas que no se cargaron en la citación llegan null, no 0 (Odoo manda 0.0 o false)', async () => {
    const hoy = new Date().toISOString().slice(0, 10)
    odoo.sembrar('tms.citation', [
      // Despachada sin importes cargados: Odoo devuelve 0.0 en los Float/Monetary vacíos.
      { id: 801, name: 'CT/00801', date: hoy, empresa_id: 209, transport_id: 592, service_id: 10, area: 'pg', state: 'completed', hour_citation: 7, hour_arrival: 16.5, extra_hours: 1.5, tolls_quantity: 0, amount_service: 0, amount_extra_hours: 0.0, tolls_amount: 0, amount_total: 0 },
      // Lo vacío como false (el Odoo falso y algunos campos): tampoco es un número.
      { id: 802, name: 'CT/00802', date: hoy, empresa_id: 209, transport_id: 601, service_id: 10, area: 'pg', state: 'completed', hour_citation: 7, hour_arrival: false, extra_hours: false, amount_service: 676141, amount_extra_hours: false, tolls_amount: false },
    ])
    odoo.sembrar('tms.stock.picking', [{ id: 13300, name: 'RI/13300', create_date: `${hoy} 10:00:00`, partner_id: 312, delivery_state: 'no', amount_totals: 0, cantidad_bultos: 3 }])
    const l = await cliente().leer()
    const c801 = l.citaciones.find((c) => c.id === 801)!
    expect(c801).toMatchObject({ hour_citation: 7, hour_arrival: 16.5, extra_hours: 1.5, amount_service: null, amount_extra_hours: null, tolls_amount: null, tolls_quantity: null, amount_total: null })
    const c802 = l.citaciones.find((c) => c.id === 802)!
    expect(c802).toMatchObject({ hour_arrival: null, extra_hours: null, amount_service: 676141, amount_extra_hours: null, tolls_amount: null, amount_total: null })
    expect(l.remitos.find((r) => r.id === 13300)?.amount_totals).toBeNull()
  })
})

describe('entregas y cierre', () => {
  it('marca la entrega, deja el mensaje y cancela el renglón si no se entregó', async () => {
    const c = cliente()
    await c.escribirJornada(jornada())
    const cuando = new Date('2026-10-06T17:32:00Z')
    await c.marcarEntrega(13263, 'delivered', cuando, { receptor: 'Marta' })
    expect(odoo.registro('tms.stock.picking', 13263)!.delivery_state).toBe('delivered')
    expect(odoo.mensajes.at(-1)).toMatchObject({ modelo: 'tms.stock.picking', id: 13263 })
    expect(odoo.mensajes.at(-1)!.cuerpo).toMatch(/Entregado el 06\/10\/2026 a las 14:32.*Recibió: Marta/)

    await c.marcarEntrega(13264, 'returned', cuando, { motivo: 'Cerrado' })
    const linea = odoo.registro('tms.stock.picking', 13264)!.tms_roadmap_line_id as number
    expect(odoo.registro('tms.roadmap.line', linea)!.is_canceled).toBe(true)
    expect(odoo.mensajes.at(-1)!.cuerpo).toMatch(/Motivo: Cerrado/)

    // Repetirlo no vuelve a escribir ni a dejar otro mensaje.
    const n = odoo.escrituras().length
    await c.marcarEntrega(13264, 'returned', cuando, { motivo: 'Cerrado' })
    expect(odoo.escrituras().length).toBe(n)

    // Al final se entregó: el renglón vuelve a contar.
    await c.marcarEntrega(13264, 'delivered', cuando)
    expect(odoo.registro('tms.roadmap.line', linea)!.is_canceled).toBe(false)
  })

  it('cierra la citación con la hora de liberación, las horas extra reales y los peajes', async () => {
    const c = cliente()
    const r = await c.escribirJornada(jornada())
    await c.cerrarCitacion({ citacionId: r.citacionId, horaFin: 15 * 60 + 29, extraMin: 29, peajes: { cantidad: 2, importe: 3400 }, importeServicio: 676141 })
    const cit = odoo.registro('tms.citation', r.citacionId)!
    expect(cit.hour_arrival).toBeCloseTo(15.4833, 4)
    expect(cit.extra_hours).toBeCloseTo(0.4833, 4)
    expect(cit).toMatchObject({ tolls_quantity: 2, tolls_amount: 3400, amount_service: 676141, state: 'completed' })
    expect(cit.amount_extra_hours).toBeUndefined()
    expect(odoo.registro('tms.roadmap', r.hojasRuta[0])!.state).toBe('completed')
  })

  it('una liberación después de medianoche no rompe la restricción de Odoo', async () => {
    const c = cliente()
    const r = await c.escribirJornada(jornada())
    await c.cerrarCitacion({ citacionId: r.citacionId, horaFin: 24 * 60 + 30, extraMin: 1050 })
    expect(odoo.registro('tms.citation', r.citacionId)!.hour_arrival).toBeLessThan(24)
  })

  it('cancelar suelta los remitos y cancela la citación', async () => {
    const c = cliente()
    const r = await c.escribirJornada(jornada())
    await c.cancelarCitacion(r.citacionId)
    expect(odoo.registro('tms.citation', r.citacionId)!.state).toBe('canceled')
    expect(odoo.tabla('tms.roadmap.line')).toHaveLength(0)
    expect(odoo.registro('tms.stock.picking', 13263)).toMatchObject({ tms_roadmap_line_id: false, tms_citation_id: false })
    // Cancelar dos veces no falla.
    await c.cancelarCitacion(r.citacionId)
  })

  it('un error de Odoo llega con su mensaje', async () => {
    const c = cliente()
    odoo.fallarProxima('create', 'No tiene permiso para crear citaciones')
    await expect(c.escribirJornada(jornada())).rejects.toThrow('No tiene permiso para crear citaciones')
  })
})

describe('escribir sin duplicar ni pisar', () => {
  it('si falla a mitad de camino, el reintento usa la citación que ya se había creado (no cita dos veces)', async () => {
    const c = cliente()
    odoo.fallarProxima('action_post')
    await expect(c.escribirJornada(jornada())).rejects.toThrow()
    expect(odoo.tabla('tms.citation')).toHaveLength(1)
    // El TMS no llegó a guardar el id: vuelve a intentar sin citación.
    const r = await c.escribirJornada(jornada())
    expect(odoo.tabla('tms.citation')).toHaveLength(1)
    expect(odoo.registro('tms.citation', r.citacionId)!.state).toBe('pending')
    expect(odoo.tabla('tms.roadmap')).toHaveLength(1)
    expect(odoo.tabla('tms.roadmap.line')).toHaveLength(3)
    expect(r.enOtraCitacion).toEqual([])
    expect(r.avisos?.join(' ')).toMatch(/usó la citación CT\/00001/)
  })

  it('no le cambia el servicio ni el área a una citación que ya existe', async () => {
    odoo.sembrar('tms.service', [{ id: 13, name: 'Grande Cadenas', code: 'GC', active: true }])
    odoo.sembrar('tms.citation', [
      { id: 880, name: 'CT/00880', date: '2026-10-06', empresa_id: 209, transport_id: 592, service_id: 13, area: 'gc', hour_citation: 6, state: 'pending' },
    ])
    await cliente().escribirJornada(jornada({ citacionId: 880 }))
    expect(odoo.registro('tms.citation', 880)).toMatchObject({ service_id: 13, area: 'gc', hour_citation: 7 })
  })

  it('un remito que vuelve a salir después de no entregarse no avisa "está en otra citación"', async () => {
    const c = cliente()
    const ayer = await c.escribirJornada(jornada({ fecha: '2026-10-05', vueltas: [{ numero: 1, remitos: [{ remitoOdooId: 13266, partnerOdooId: 312, bultos: 1 }] }] }))
    await c.marcarEntrega(13266, 'returned', new Date('2026-10-05T18:00:00Z'))
    await c.cerrarCitacion({ citacionId: ayer.citacionId, horaFin: 900, extraMin: 0 })
    const hoy = await c.escribirJornada(jornada({ fecha: '2026-10-06', vueltas: [{ numero: 1, remitos: [{ remitoOdooId: 13266, partnerOdooId: 312, bultos: 1 }] }] }))
    expect(hoy.citacionId).not.toBe(ayer.citacionId)
    expect(hoy.enOtraCitacion).toEqual([])
  })
})

describe('leer', () => {
  it('relee por id los remitos que el TMS tiene abiertos aunque tengan más de 45 días', async () => {
    const reciente = new Date().toISOString().slice(0, 19).replace('T', ' ')
    for (const r of odoo.tabla('tms.stock.picking')) r.create_date = reciente
    odoo.sembrar('tms.stock.picking', [{ id: 9001, name: 'RI/09001', partner_id: 312, create_date: '2025-12-01 10:00:00', estado_despacho: 'void', delivery_state: 'no', tms_roadmap_line_id: false }])
    const c = cliente()
    expect((await c.leer()).remitos.map((r) => r.id)).not.toContain(9001)
    const l = await c.leer({ remitos: [9001, 13263] })
    expect(l.remitos.filter((r) => r.id === 9001)).toMatchObject([{ estado_despacho: 'void' }])
    expect(l.remitos.filter((r) => r.id === 13263)).toHaveLength(1)
  })
})

describe('una escritura que falla con la citación ya creada', () => {
  it('el error trae el id de la citación, para que el TMS la guarde', async () => {
    odoo.fallarProxima('action_post')
    const err = await cliente()
      .escribirJornada(jornada())
      .catch((e: unknown) => e)
    expect(odoo.tabla('tms.citation')).toHaveLength(1)
    expect(citacionDelError(err)).toBe(odoo.tabla('tms.citation')[0].id)
  })

  it('si se pierde la respuesta al crearla, el error trae la que quedó en Odoo', async () => {
    let cortar = true
    const f: typeof fetch = async (url, init) => {
      const r = await fetch(url, init)
      if (cortar && String(init?.body).includes('"tms.citation","create"')) {
        cortar = false
        throw new Error('Se cortó la conexión')
      }
      return r
    }
    const config = loadConfig({ ODOO_URL: odoo.url, ODOO_DB: odoo.db, ODOO_USUARIO: odoo.usuario, ODOO_CLAVE: odoo.clave, ODOO_ESCRITURA: '1' })
    const err = await new OdooJsonRpc(config, silentLogger, f).escribirJornada(jornada()).catch((e: unknown) => e)
    expect(String((err as Error).message)).toMatch(/cortó/)
    expect(odoo.tabla('tms.citation')).toHaveLength(1)
    expect(citacionDelError(err)).toBe(odoo.tabla('tms.citation')[0].id)
  })

  it('un error antes de tocar la citación no trae ninguna', async () => {
    odoo.fallarProxima('create')
    const err = await cliente()
      .escribirJornada(jornada())
      .catch((e: unknown) => e)
    expect(odoo.tabla('tms.citation')).toHaveLength(0)
    expect(citacionDelError(err)).toBeNull()
  })
})

describe('lo que ya viajó', () => {
  it('no se agrega a la hoja de ruta, pero su renglón no se borra', async () => {
    const c = cliente()
    const r = await c.escribirJornada(jornada())
    // 13264 ya se entregó (sigue en su parada: el camión salió) y 13265 salió del plan.
    await c.escribirJornada(jornada({ citacionId: r.citacionId, conservar: [13264], vueltas: [{ numero: 1, remitos: [{ remitoOdooId: 13263, partnerOdooId: 312, bultos: 8 }] }] }))
    const renglones = odoo.tabla('tms.roadmap.line').map((l) => l.tms_stock_picking_id).sort()
    expect(renglones).toEqual([13263, 13264])
  })
})

describe('leer los renglones', () => {
  it('trae la Etiqueta de cada renglón y el de un remito abierto aunque su citación sea vieja', async () => {
    const reciente = new Date().toISOString().slice(0, 19).replace('T', ' ')
    for (const r of odoo.tabla('tms.stock.picking')) r.create_date = reciente
    const c = cliente()
    await c.escribirJornada(jornada())
    // Una citación de hace meses, cargada a mano, con el 13266 en su hoja.
    const vieja = await c.ejecutar<number>('tms.citation', 'create', [{ date: '2025-12-01', empresa_id: 209, transport_id: 592, service_id: 10, area: 'pg', hour_citation: 7 }])
    const hoja = await c.ejecutar<number>('tms.roadmap', 'create', [{ date: '2025-12-01', area: 'pg', citation_id: vieja }])
    const linea = await c.ejecutar<number>('tms.roadmap.line', 'create', [{ roadmap_id: hoja, tms_stock_picking_id: 13266, type_roadmap: 'delivery' }])
    const l = await c.leer({ remitos: [13266] })
    const nombres = new Map((l.lineasHojaRuta ?? []).map((x) => [x.tms_stock_picking_id, x.name]))
    expect(nombres.get(13263)).toBe(MARCA_RENGLON)
    expect(nombres.get(13266)).toBe('New')
    expect(l.lineasHojaRuta?.find((x) => x.id === linea)).toBeDefined()
  })
})
