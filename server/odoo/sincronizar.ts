/**
 * Odoo → TMS: trae transportistas, vehículos, destinos y remitos. Idempotente (upserts por id de
 * Odoo). Lo que el TMS ya planificó (pedido con parada) no lo pisa con el "pendiente" de Odoo, y un
 * remito que el TMS soltó no pasa a "planificado" por un renglón de hoja de ruta que escribió el propio TMS.
 * Lo que Odoo anula o entrega antes de que salga el camión sale de su parada (y una parada que se queda sin
 * nada que entregar sale del recorrido); lo de un camión que ya salió queda donde está: es historia.
 *
 * El punto de entrega es `direccion_entrega` del remito: para los clientes del interior ya es la
 * dirección del EXPRESO que se lo lleva (no la del cliente). Varios remitos con la misma dirección
 * (o del mismo contacto en el mismo número de calle) son un mismo destino y, al rutear, una sola parada.
 *
 * Cada remito se clasifica por su transportista (shared/alcance.ts): reparto propio, expreso, retiro o
 * sin transportista. Los retiros no entran al mapa de Planificar.
 */
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { destinos, eventos, paradas, pedidos, sincronizaciones, transportistas, vehiculos, type EstadoPedido } from '../db/schema'
import type { Logger } from '../log'
import { normalizarClave, partirDireccion } from '../geo/geocodificador'
import { clasificarEntrega, esRepartoPropio, fueraDeZona, RX_RETIRO } from '../../shared/alcance'
import { fechaBA, minutoBA } from '../../shared/tiempo'
import { leerZona } from '../zona'
import { MARCA_RENGLON } from './escrituraRpc'
import type { ContactoOdoo, LecturaOdoo, OdooTms, RemitoOdoo } from './tipos'

export type ResumenSync = {
  transportistas: number
  vehiculos: number
  destinosNuevos: number
  pedidos: number
  pendientes: number
  /** Paradas que salieron del recorrido porque Odoo anuló o entregó todo lo que llevaban antes de que saliera el camión. */
  paradasVacias?: number
  ms: number
}

/** Paleta de las jornadas en el mapa: se reparte por orden. */
export const COLORES_JORNADA = ['#df1484', '#00a8e2', '#41ab34', '#f08a01', '#8b5cf6', '#14b8a6', '#eab308', '#ef4444', '#3b82f6', '#ec4899']

function texto(v: string | null | undefined): string {
  return (v ?? '').replace(/\s+/g, ' ').trim()
}

function direccionDeContacto(c: ContactoOdoo | undefined): string {
  if (!c) return ''
  return [texto(c.street), texto(c.zip), texto(c.city)].filter(Boolean).join(', ')
}

/** Estado del pedido en el TMS según lo que dice Odoo. */
export function estadoDesdeOdoo(r: RemitoOdoo): EstadoPedido {
  if (r.estado_despacho === 'void') return 'anulado'
  if (r.delivery_state === 'delivered') return 'entregado'
  if (r.delivery_state === 'returned') return 'no_entregado'
  if (r.tms_roadmap_id) return 'planificado'
  return 'pendiente'
}

/** La última lectura de cada Odoo: la usan los que procesan después de sincronizar (la historia de costos). */
export const ultimaLectura = new WeakMap<OdooTms, LecturaOdoo>()

export async function sincronizarOdoo(db: Db, odoo: OdooTms, log: Logger, origen = 'manual'): Promise<ResumenSync> {
  const t0 = Date.now()
  const [reg] = await db.insert(sincronizaciones).values({ origen }).returning({ id: sincronizaciones.id })
  try {
    // Los remitos que en el TMS siguen abiertos se releen aunque sean viejos (la lectura trae los últimos 45 días).
    const abiertos = await db
      .select({ odooId: pedidos.odooId })
      .from(pedidos)
      .where(and(isNotNull(pedidos.odooId), inArray(pedidos.estado, ['pendiente', 'planificado', 'en_ruta', 'no_entregado'])))
    const lectura = await odoo.leer({ remitos: abiertos.map((p) => p.odooId!) })
    ultimaLectura.set(odoo, lectura)
    const resumen = await aplicarLectura(db, lectura)
    resumen.ms = Date.now() - t0
    await db.update(sincronizaciones).set({ fin: new Date(), ok: true, resumen }).where(eq(sincronizaciones.id, reg.id))
    log.info(`Odoo (${odoo.modo}): ${resumen.pedidos} remitos (${resumen.pendientes} pendientes), ${resumen.destinosNuevos} destinos nuevos, ${resumen.ms} ms`)
    return resumen
  } catch (err) {
    await db
      .update(sincronizaciones)
      .set({ fin: new Date(), ok: false, error: String((err as Error)?.message ?? err) })
      .where(eq(sincronizaciones.id, reg.id))
    throw err
  }
}

/**
 * ¿El camión todavía no salió hacia esa parada? SQL sobre los alias `pa` (paradas), `jo` (jornadas) y `pl` (planes).
 * La parada sigue pendiente y: el plan está en borrador y es de hoy o de un día que viene (uno de un día que ya pasó
 * es historia), o está confirmado y es de un día que viene, o de hoy y todavía no llegó la hora de citación. La
 * jornada pasa a "en curso" sólo desde la app del chofer: si el chofer no la usa queda "confirmada" para siempre, y lo
 * que Odoo marque entregado después (porque se entregó en ese viaje) tiene que seguir en su parada para Costos.
 */
export function sinSalir(ahora: Date) {
  const hoy = fechaBA(ahora)
  const minuto = minutoBA(ahora)
  return sql`(pa.estado = 'pendiente' and ((jo.estado = 'borrador' and pl.fecha >= ${hoy}::date)
    or (jo.estado = 'confirmada' and (pl.fecha > ${hoy}::date or (pl.fecha = ${hoy}::date and jo.inicio_min > ${minuto}::int)))))`
}

export async function aplicarLectura(db: Db, l: LecturaOdoo, opciones: { ahora?: Date } = {}): Promise<ResumenSync> {
  const ahora = opciones.ahora ?? new Date()
  const contactos = new Map(l.contactos.map((c) => [c.id, c]))
  const conVehiculos = new Set(l.vehiculos.filter((v) => v.transportista_id && !RX_RETIRO.test(v.name)).map((v) => v.transportista_id!))

  // ── Transportistas
  const idTransportista = new Map<number, number>()
  for (const t of l.transportistas) {
    const c = contactos.get(t.partner_id)
    const valores = {
      odooPartnerId: t.partner_id,
      nombre: texto(c?.name) || `Transportista ${t.id}`,
      cuit: c?.vat ?? null,
      telefono: c?.phone ?? null,
      direccion: direccionDeContacto(c) || null,
      reparte: conVehiculos.has(t.id),
    }
    const [fila] = await db
      .insert(transportistas)
      .values({ odooId: t.id, ...valores })
      .onConflictDoUpdate({
        target: transportistas.odooId,
        // Lo que se tocó a mano en Flota manda sobre lo que dice Odoo.
        set: {
          ...valores,
          telefono: sql`case when ${transportistas.manuales} ? 'telefono' then ${transportistas.telefono} else ${valores.telefono} end`,
          reparte: sql`case when ${transportistas.manuales} ? 'reparte' then ${transportistas.reparte} else ${valores.reparte} end`,
        },
      })
      .returning({ id: transportistas.id })
    idTransportista.set(t.id, fila.id)
  }

  // ── Vehículos (la capacidad y los costos que se carguen en el TMS no se pisan)
  for (const v of l.vehiculos) {
    const valores = {
      nombre: texto(v.name),
      patente: texto(v.patente_trc) || null,
      patenteSemi: texto(v.patente_semi) || null,
      tipo: v.tipo,
      transportistaId: v.transportista_id ? (idTransportista.get(v.transportista_id) ?? null) : null,
      activo: v.active,
      esRetiro: RX_RETIRO.test(v.name),
    }
    await db
      .insert(vehiculos)
      .values({
        odooId: v.id,
        ...valores,
        capacidadBultos: v.package_limit && v.package_limit > 0 ? Math.round(v.package_limit) : null,
        capacidadKg: v.weight_capacity_limit && v.weight_capacity_limit > 0 ? Math.round(v.weight_capacity_limit) : null,
      })
      .onConflictDoUpdate({
        target: vehiculos.odooId,
        // Lo que se tocó a mano en Flota manda sobre lo que dice Odoo.
        set: {
          ...valores,
          nombre: sql`case when ${vehiculos.manuales} ? 'nombre' then ${vehiculos.nombre} else ${valores.nombre} end`,
          tipo: sql`case when ${vehiculos.manuales} ? 'tipo' then ${vehiculos.tipo} else ${valores.tipo} end`,
          activo: sql`case when ${vehiculos.manuales} ? 'activo' then ${vehiculos.activo} else ${valores.activo} end`,
          esRetiro: sql`case when ${vehiculos.manuales} ? 'esRetiro' then ${vehiculos.esRetiro} else ${valores.esRetiro} end`,
        },
      })
  }

  // ── Destinos y pedidos
  const nombreTransportista = new Map(l.transportistas.map((t) => [t.id, texto(contactos.get(t.partner_id)?.name)]))
  const direccionTransportista = new Map(l.transportistas.map((t) => [t.id, normalizarClave(direccionDeContacto(contactos.get(t.partner_id)))]))
  let destinosNuevos = 0
  const cacheDestino = new Map<string, number>()
  const zona = await leerZona(db)
  const tipoDe = (r: RemitoOdoo) => clasificarEntrega(r.carrier_id ? nombreTransportista.get(r.carrier_id) : null, r.carrier_id != null)

  async function destinoDe(r: RemitoOdoo): Promise<number | null> {
    const cliente = contactos.get(r.partner_address_id ?? r.partner_id ?? -1) ?? contactos.get(r.partner_id ?? -1)
    let direccion = texto(r.direccion_entrega)
    if (!direccion) direccion = direccionDeContacto(cliente)
    if (!direccion) return null
    const clave = `dir:${normalizarClave(direccion)}`

    // ¿Es el depósito de un expreso? El remito va por un expreso (no por el reparto propio ni es un
    // retiro) y la dirección de entrega no es la del cliente (o coincide con la del transportista).
    const expreso = r.carrier_id && tipoDe(r) === 'expreso' ? nombreTransportista.get(r.carrier_id) : undefined
    const dirCliente = normalizarClave(direccionDeContacto(cliente))
    const dirNorm = normalizarClave(direccion)
    const esExpreso =
      !!expreso && (dirNorm === direccionTransportista.get(r.carrier_id!) || (dirCliente !== '' && !dirNorm.startsWith(normalizarClave(texto(cliente?.street)))))
    const nombre = esExpreso ? expreso! : texto(cliente?.display_name ?? cliente?.name) || direccion

    // El destino es el contacto de entrega (SPEC §3): la misma dirección escrita distinto en dos remitos ("URIBURU
    // 531, 1044, Capital Federal" / "URIBURU 531 Capital Federal…") es el mismo lugar. Se reconoce por el contacto y
    // el número de la calle; dos direcciones de verdad distintas del mismo contacto (otro número) siguen separadas.
    // Los expresos se juntan por dirección (muchos clientes, un depósito).
    const numero = !esExpreso && cliente ? numeroDeCalle(direccion) : null
    const claveContacto = numero ? `c:${cliente!.id}:${numero}` : null
    if (claveContacto) {
      const hit = cacheDestino.get(claveContacto)
      if (hit) return hit
      const suyos = await db
        .select({ id: destinos.id, direccion: destinos.direccion })
        .from(destinos)
        .where(and(eq(destinos.odooPartnerId, cliente!.id), eq(destinos.esExpreso, false)))
        .orderBy(asc(destinos.id))
      const mismo = suyos.find((d) => numeroDeCalle(d.direccion) === numero)
      if (mismo) {
        cacheDestino.set(claveContacto, mismo.id)
        return mismo.id
      }
    }
    const recordar = (id: number) => {
      cacheDestino.set(clave, id)
      if (claveContacto) cacheDestino.set(claveContacto, id)
      return id
    }
    const hit = cacheDestino.get(clave)
    if (hit) return recordar(hit)

    const [ya] = await db.select({ id: destinos.id, esExpreso: destinos.esExpreso, nombre: destinos.nombre }).from(destinos).where(eq(destinos.clave, clave))
    if (ya) {
      // Antes el reparto propio se tomaba por expreso y el destino quedaba con el nombre "Reparto Propio" y sin su
      // contacto: se arregla con los datos del cliente (el punto, si ya se ubicó, no se toca).
      if (ya.esExpreso && !esExpreso && esRepartoPropio(ya.nombre)) {
        await db
          .update(destinos)
          .set({ esExpreso: false, nombre, odooPartnerId: cliente?.id ?? null, telefono: cliente?.phone ?? null, actualizado: new Date() })
          .where(eq(destinos.id, ya.id))
      }
      return recordar(ya.id)
    }
    const p = partirDireccion(direccion)
    const conCoordenadas = cliente?.lat && cliente.lng && !esExpreso ? { lat: cliente.lat, lng: cliente.lng, geoFuente: 'odoo', geoPrecision: 'exacta' } : {}
    const [nuevo] = await db
      .insert(destinos)
      .values({
        clave,
        odooPartnerId: esExpreso ? null : (cliente?.id ?? null),
        nombre,
        direccion,
        localidad: p.esCaba ? 'CABA' : p.localidad,
        cp: p.cp,
        provincia: p.esCaba ? 'Ciudad Autónoma de Buenos Aires' : 'Buenos Aires',
        esExpreso,
        telefono: esExpreso ? null : (cliente?.phone ?? null),
        ...conCoordenadas,
        fueraDeZona: 'lat' in conCoordenadas ? fueraDeZona(zona, conCoordenadas.lat, conCoordenadas.lng) : false,
      })
      .returning({ id: destinos.id })
    destinosNuevos++
    return recordar(nuevo.id)
  }

  // Los renglones de hoja de ruta que escribió el propio TMS (llevan "TMS" en su Etiqueta). Un remito en uno de esos
  // está "planificado" porque lo puso el TMS: si el TMS ya lo soltó (no tiene parada), sigue pendiente hasta que la
  // próxima escritura limpie Odoo. Uno que puso una persona (aunque sea en una citación que creó el TMS, o en una que
  // se trajo con "Traer citaciones") está planificado de verdad: lo decidió alguien en Odoo.
  const renglonesTms = new Set((l.lineasHojaRuta ?? []).filter((x) => x.name === MARCA_RENGLON).map((x) => x.id))

  let pendientes = 0
  for (const r of l.remitos) {
    const destinoId = await destinoDe(r)
    const cliente = contactos.get(r.partner_id ?? -1)
    const segunOdoo = estadoDesdeOdoo(r)
    const deHojaDelTms = segunOdoo === 'planificado' && r.tms_roadmap_line_id != null && renglonesTms.has(r.tms_roadmap_line_id)
    const estado: EstadoPedido = deHojaDelTms ? 'pendiente' : segunOdoo
    if (estado === 'pendiente') pendientes++
    const valores = {
      nombre: r.name,
      fechaCarga: r.fecha_entrega ? new Date(r.fecha_entrega + 'Z') : r.create_date ? new Date(r.create_date + 'Z') : null,
      clienteOdooId: r.partner_id,
      clienteNombre: texto(cliente?.display_name ?? cliente?.name),
      destinoId,
      bultos: Math.round((r.cantidad_bultos ?? 0) * 100) / 100,
      lineas: r.cantidad_lineas ?? 0,
      expreso: r.carrier_id ? (nombreTransportista.get(r.carrier_id) ?? null) : null,
      expresoOdooId: r.carrier_id,
      tipoEntrega: tipoDe(r),
      venta: r.sale_name,
      codigoWms: r.codigo_wms,
      importe: r.amount_totals,
      estadoOdoo: r.estado_despacho,
      estadoWms: r.estado_digip,
      observaciones: texto(r.observaciones) || null,
      odooHojaRutaId: r.tms_roadmap_id,
      actualizado: new Date(),
    }
    // ¿Se suelta de su parada? Si Odoo lo anuló o ya se entregó y el camión todavía no salió hacia esa parada (ver
    // sinSalir: lo de un camión que ya salió, aunque el chofer no use la app, viajó en él; queda en su parada y Costos
    // lo cuenta); o si Odoo le cambió la dirección (otro destino) y el plan está en borrador (el analista lo vuelve a
    // ubicar). Con el camión confirmado o en la calle, el remito sigue en su parada y con su destino: la hoja de ruta,
    // la carga y Odoo tienen que decir lo mismo. (La parada de un día que ya pasó es historia: ahí el destino sigue a
    // Odoo.)
    const cierra = estado === 'anulado' || estado === 'entregado'
    const otroDestino = sql`${pedidos.destinoId} is distinct from ${destinoId}::int`
    const enBorrador = sql`exists (select 1 from paradas pa join jornadas jo on jo.id = pa.jornada_id where pa.id = ${pedidos.paradaId} and jo.estado = 'borrador')`
    const enViaje = sql`exists (select 1 from paradas pa join jornadas jo on jo.id = pa.jornada_id where pa.id = ${pedidos.paradaId} and jo.estado in ('confirmada', 'en_curso'))`
    const noSalio = sql`exists (select 1 from paradas pa join jornadas jo on jo.id = pa.jornada_id join planes pl on pl.id = jo.plan_id where pa.id = ${pedidos.paradaId} and ${sinSalir(ahora)})`
    const suelta = cierra ? sql`((${otroDestino} and ${enBorrador}) or ${noSalio})` : sql`(${otroDestino} and ${enBorrador})`
    const queda = sql`(${pedidos.paradaId} is not null and not ${suelta})`
    await db
      .insert(pedidos)
      .values({ odooId: r.id, ...valores, estado })
      .onConflictDoUpdate({
        target: pedidos.odooId,
        set: {
          ...valores,
          paradaId: sql`case when ${queda} then ${pedidos.paradaId} else null end`,
          destinoId: sql`case when ${queda} and ${enViaje} then ${pedidos.destinoId} else ${destinoId}::int end`,
          // Lo que el TMS ya tiene en una parada manda, salvo que Odoo lo haya anulado o entregado.
          estado: sql`case when ${queda} and ${estado} not in ('anulado','entregado') then ${pedidos.estado} else ${estado} end`,
        },
      })
  }

  // Una parada que se quedó sin remitos (Odoo anuló, entregó o le cambió la dirección a todo lo que llevaba) antes de
  // que el camión salga, sale del recorrido: no aparece en la hoja de ruta, en la de carga ni en la app del chofer, y
  // Costos no la cuenta. Queda anotado en la bitácora del camión. (Las horas estimadas de las paradas que siguen
  // quedan como estaban: llega antes.)
  const vacias = await db
    .delete(paradas)
    .where(
      and(
        sql`not exists (select 1 from pedidos pe where pe.parada_id = ${paradas.id})`,
        sql`exists (select 1 from paradas pa join jornadas jo on jo.id = pa.jornada_id join planes pl on pl.id = jo.plan_id where pa.id = ${paradas.id} and ${sinSalir(ahora)})`,
      ),
    )
    .returning({ id: paradas.id, jornadaId: paradas.jornadaId, destinoId: paradas.destinoId, vuelta: paradas.vuelta, orden: paradas.orden })
  if (vacias.length) {
    await db.insert(eventos).values(
      vacias.map((p) => ({
        jornadaId: p.jornadaId,
        tipo: 'parada.sin_remitos',
        entidad: 'parada',
        entidadId: String(p.id),
        datos: { destinoId: p.destinoId, vuelta: p.vuelta, orden: p.orden, motivo: 'Odoo anuló, entregó o le cambió la dirección a todo lo que llevaba antes de que saliera el camión.' },
      })),
    )
  }

  return {
    transportistas: l.transportistas.length,
    vehiculos: l.vehiculos.length,
    destinosNuevos,
    pedidos: l.remitos.length,
    pendientes,
    paradasVacias: vacias.length,
    ms: 0,
  }
}

/**
 * El número de la calle de una dirección ("URIBURU 531, 1044, Capital Federal" → "531"): el último número de dos o
 * más cifras antes de la primera coma, sin piso ni departamento. null si no tiene (no se puede comparar).
 */
export function numeroDeCalle(direccion: string): string | null {
  const calle = normalizarClave(direccion.split(',')[0] ?? '').split(/\s(?:piso|dto|depto|dpto|departamento|of|oficina|local|lote|timbre|pb)\b/)[0]
  const numeros = calle.match(/\b\d{2,6}\b/g)
  return numeros ? numeros[numeros.length - 1] : null
}

/** Destinos sin punto: los geocodifica de a uno (los proveedores limitan la velocidad). */
export async function destinosSinUbicar(db: Db, limite = 500) {
  return db
    .select()
    .from(destinos)
    .where(and(isNull(destinos.lat), inArray(destinos.id, db.select({ id: pedidos.destinoId }).from(pedidos).where(inArray(pedidos.estado, ['pendiente', 'planificado'])))))
    .limit(limite)
}
