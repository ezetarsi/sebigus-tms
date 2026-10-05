/**
 * API para el WMS (y otras integraciones de máquina a máquina). Sin usuario: header `X-API-Key`
 * con la clave TMS_API_KEY. Ver docs/api-wms.md.
 *
 *   GET  /api/integraciones/salud
 *   GET  /api/integraciones/wms/hoja-de-carga?fecha=YYYY-MM-DD
 *   POST /api/integraciones/wms/listos           { remitos: [{ remito | odooId | codigoWms, bultos? }], listo? }
 *   GET  /api/integraciones/wms/remitos?remito=RI/00074 | odooId=12970 | codigoWms=T15901
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { and, asc, eq, inArray, ne, or, type SQL } from 'drizzle-orm'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { fechaBA, hhmm } from '../../shared/tiempo'
import type { AppEnv, Contexto } from '../contexto'
import { destinos, eventos, jornadas, paradas, pedidos, planes, transportistas, vehiculos } from '../db/schema'

const sha = (s: string) => createHash('sha256').update(s).digest()

/** Exige la clave de integraciones (comparación en tiempo constante). */
export function requiereClaveApi(ctx: Contexto): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const clave = ctx.config.apiKey
    if (!clave) return c.json({ error: 'La API de integraciones está apagada: falta TMS_API_KEY en el servidor.' }, 503)
    const dada = c.req.header('x-api-key') ?? ''
    if (!dada || !timingSafeEqual(sha(dada), sha(clave))) return c.json({ error: 'Falta la clave de la API (header X-API-Key) o no es válida.' }, 401)
    await next()
  }
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/

type FilaParada = { parada: typeof paradas.$inferSelect; destino: typeof destinos.$inferSelect }

export function registrarIntegraciones(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db
  const clave = requiereClaveApi(ctx)

  app.get('/api/integraciones/salud', clave, (c) => c.json({ ok: true, momento: new Date().toISOString() }))

  /**
   * La hoja de carga del día: por jornada (camión) y vuelta, las paradas en el orden en que se
   * CARGAN (al revés del de entrega: lo último que se entrega entra primero) con sus remitos.
   */
  app.get('/api/integraciones/wms/hoja-de-carga', clave, async (c) => {
    const fecha = c.req.query('fecha') ?? fechaBA()
    if (!FECHA.test(fecha)) return c.json({ error: 'La fecha va como AAAA-MM-DD.' }, 400)
    const [plan] = await db.select().from(planes).where(eq(planes.fecha, fecha))
    if (!plan) return c.json({ error: `No hay plan para el ${fecha}.` }, 404)

    const filasJornadas = await db
      .select({ jornada: jornadas, vehiculo: vehiculos, transportista: transportistas })
      .from(jornadas)
      .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
      .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
      .where(and(eq(jornadas.planId, plan.id), ne(jornadas.estado, 'cancelada'), eq(jornadas.origen, 'tms')))
      .orderBy(asc(jornadas.inicioMin), asc(jornadas.id))
    const ids = filasJornadas.map((f) => f.jornada.id)
    const filasParadas: FilaParada[] = ids.length
      ? await db
          .select({ parada: paradas, destino: destinos })
          .from(paradas)
          .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
          .where(inArray(paradas.jornadaId, ids))
          .orderBy(asc(paradas.vuelta), asc(paradas.orden))
      : []
    const filasPedidos = filasParadas.length
      ? await db
          .select()
          .from(pedidos)
          .where(
            inArray(
              pedidos.paradaId,
              filasParadas.map((f) => f.parada.id),
            ),
          )
          .orderBy(asc(pedidos.id))
      : []

    const remito = (p: typeof pedidos.$inferSelect) => ({
      id: p.id,
      odooId: p.odooId,
      remito: p.nombre,
      codigoWms: p.codigoWms,
      cliente: p.clienteNombre,
      bultos: p.bultos,
      expreso: p.expreso,
      estado: p.estado,
      listo: p.listoDespacho?.toISOString() ?? null,
      bultosPreparados: p.bultosPreparados,
    })

    const salida = filasJornadas.map(({ jornada: j, vehiculo: v, transportista: t }) => {
      const suyas = filasParadas.filter((f) => f.parada.jornadaId === j.id)
      const numeros = [...new Set(suyas.map((f) => f.parada.vuelta))].sort((a, b) => a - b)
      const vueltas = numeros.map((numero) => {
        const deEntrega = suyas.filter((f) => f.parada.vuelta === numero).sort((a, b) => a.parada.orden - b.parada.orden)
        const planVuelta = j.plan?.vueltas.find((x) => x.numero === numero)
        const paradasCarga = [...deEntrega].reverse().map((f, i) => {
          const rs = filasPedidos.filter((p) => p.paradaId === f.parada.id && p.estado !== 'anulado').map(remito)
          return {
            ordenCarga: i + 1,
            ordenEntrega: deEntrega.length - i,
            paradaId: f.parada.id,
            destino: { id: f.destino.id, nombre: f.destino.nombre, direccion: f.destino.direccion, esExpreso: f.destino.esExpreso },
            llegadaEstimada: f.parada.etaLlegada != null ? hhmm(f.parada.etaLlegada) : null,
            bultos: Math.round(rs.reduce((s, r) => s + r.bultos, 0) * 100) / 100,
            remitos: rs,
          }
        })
        const bultos = paradasCarga.reduce((s, p) => s + p.bultos, 0)
        const remitos = paradasCarga.reduce((s, p) => s + p.remitos.length, 0)
        const listos = paradasCarga.reduce((s, p) => s + p.remitos.filter((r) => r.listo).length, 0)
        return {
          numero,
          salidaEstimada: planVuelta ? hhmm(planVuelta.salida) : null,
          bultos: Math.round(bultos * 100) / 100,
          remitos,
          remitosListos: listos,
          paradas: paradasCarga,
        }
      })
      return {
        jornadaId: j.id,
        estado: j.estado,
        color: j.color,
        vehiculo: { id: v.id, nombre: v.nombre, patente: v.patente, patenteSemi: v.patenteSemi, tipo: v.tipo },
        transportista: t ? { id: t.id, nombre: t.nombre } : null,
        citacion: hhmm(j.inicioMin),
        chofer: j.choferNombre,
        odooCitacionId: j.odooCitacionId,
        vueltas,
      }
    })
    return c.json({ fecha, plan: { id: plan.id, estado: plan.estado, version: plan.version }, jornadas: salida })
  })

  /** El WMS avisa que estos remitos están preparados (o, con listo:false, que ya no). */
  app.post('/api/integraciones/wms/listos', clave, async (c) => {
    const esquema = z.object({
      remitos: z
        .array(
          z
            .object({
              remito: z.string().min(1).max(60).optional(),
              odooId: z.number().int().positive().optional(),
              codigoWms: z.string().min(1).max(60).optional(),
              bultos: z.number().min(0).max(100_000).optional(),
            })
            .refine((r) => r.remito || r.odooId || r.codigoWms, 'Cada remito va con remito, odooId o codigoWms'),
        )
        .min(1)
        .max(1000),
      listo: z.boolean().default(true),
      /** Cuándo quedó listo (ISO 8601). Por defecto, ahora. */
      momento: z.string().datetime({ offset: true }).optional(),
    })
    const body = esquema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Datos inválidos', detalle: body.error.issues }, 400)
    const momento = body.data.momento ? new Date(body.data.momento) : new Date()
    const marcados: { id: number; remito: string }[] = []
    const noEncontrados: unknown[] = []
    await db.transaction(async (tx) => {
      for (const r of body.data.remitos) {
        const condiciones: SQL[] = []
        if (r.odooId) condiciones.push(eq(pedidos.odooId, r.odooId))
        if (r.remito) condiciones.push(eq(pedidos.nombre, r.remito))
        if (r.codigoWms) condiciones.push(eq(pedidos.codigoWms, r.codigoWms))
        const filas = await tx.select({ id: pedidos.id, nombre: pedidos.nombre }).from(pedidos).where(or(...condiciones))
        if (filas.length !== 1) {
          noEncontrados.push({ ...r, motivo: filas.length ? 'Hay más de un remito que coincide: mandá el odooId.' : 'No existe en el TMS.' })
          continue
        }
        await tx
          .update(pedidos)
          .set(body.data.listo ? { listoDespacho: momento, bultosPreparados: r.bultos ?? null, actualizado: new Date() } : { listoDespacho: null, bultosPreparados: null, actualizado: new Date() })
          .where(eq(pedidos.id, filas[0].id))
        marcados.push({ id: filas[0].id, remito: filas[0].nombre })
      }
      if (marcados.length) {
        await tx.insert(eventos).values({ tipo: body.data.listo ? 'wms.listos' : 'wms.no_listos', entidad: 'pedido', datos: { remitos: marcados.map((m) => m.remito), momento } })
      }
    })
    if (marcados.length) ctx.bus.publicar({ canal: 'pedidos', tipo: 'remitos-listos', datos: { ids: marcados.map((m) => m.id), listo: body.data.listo } })
    return c.json({ marcados: marcados.length, remitos: marcados, noEncontrados }, noEncontrados.length && !marcados.length ? 404 : 200)
  })

  /** En qué anda un remito: estado, en qué camión y vuelta va, si se entregó. */
  app.get('/api/integraciones/wms/remitos', clave, async (c) => estadoRemito(c, ctx))
}

async function estadoRemito(c: Context<AppEnv>, ctx: Contexto) {
  const db = ctx.database.db
  const q = c.req.query()
  const condicion = q.odooId ? eq(pedidos.odooId, Number(q.odooId)) : q.remito ? eq(pedidos.nombre, q.remito) : q.codigoWms ? eq(pedidos.codigoWms, q.codigoWms) : null
  if (!condicion) return c.json({ error: 'Indicá remito, odooId o codigoWms.' }, 400)
  const filas = await db
    .select({ pedido: pedidos, destino: destinos, parada: paradas, jornada: jornadas, vehiculo: vehiculos, plan: planes })
    .from(pedidos)
    .leftJoin(destinos, eq(destinos.id, pedidos.destinoId))
    .leftJoin(paradas, eq(paradas.id, pedidos.paradaId))
    .leftJoin(jornadas, eq(jornadas.id, paradas.jornadaId))
    .leftJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(planes, eq(planes.id, jornadas.planId))
    .where(condicion)
  if (!filas.length) return c.json({ error: 'No existe ese remito en el TMS.' }, 404)
  if (filas.length > 1) return c.json({ error: 'Hay más de un remito que coincide: usá el odooId.' }, 409)
  const { pedido: p, destino: d, parada, jornada, vehiculo, plan } = filas[0]
  return c.json({
    id: p.id,
    odooId: p.odooId,
    remito: p.nombre,
    codigoWms: p.codigoWms,
    cliente: p.clienteNombre,
    bultos: p.bultos,
    estado: p.estado,
    listo: p.listoDespacho?.toISOString() ?? null,
    bultosPreparados: p.bultosPreparados,
    destino: d ? { id: d.id, nombre: d.nombre, direccion: d.direccion, esExpreso: d.esExpreso } : null,
    viaje:
      parada && jornada
        ? {
            fecha: plan?.fecha ?? null,
            jornadaId: jornada.id,
            vehiculo: vehiculo?.nombre ?? null,
            patente: vehiculo?.patente ?? null,
            vuelta: parada.vuelta,
            ordenEntrega: parada.orden,
            llegadaEstimada: parada.etaLlegada != null ? hhmm(parada.etaLlegada) : null,
            estadoParada: parada.estado,
            entregado: parada.salidaReal?.toISOString() ?? null,
            receptor: parada.receptor,
            motivo: parada.motivo,
          }
        : null,
    odooHojaRutaId: p.odooHojaRutaId,
  })
}
