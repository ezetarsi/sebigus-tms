/**
 * De la base a las filas de costos: junta cada jornada con su vehículo, su transportista, lo que
 * llevó (renglones de las hojas de ruta de Odoo, o paradas y remitos del TMS) y sus gastos.
 */
import { and, between, eq, inArray, ne, notExists, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Executor } from '../db/client'
import { gastos, jornadas, odooHojasRuta, odooHojasRutaLineas, paradas, pedidos, planes, transportistas, vehiculos } from '../db/schema'
import { normalizarClave } from '../geo/geocodificador'
import { instanteBA } from '../../shared/tiempo'
import { MOTIVO_SIN_MARCAR } from '../../shared/chofer'
import type { Area, FilaCosto } from '../../shared/costos'
import { ESTADOS_TMS_QUE_CUENTAN } from './importar'
import { filaCosto, type EntradaFila } from './modelo'

export type FiltroCostos = {
  desde: string
  hasta: string
  /** Vacío = todas. */
  areas?: Area[]
  /** Incluir los retiros (Cabify, remis, expresos que retiran): no son repartos nuestros. */
  retiros?: boolean
  vehiculoId?: number
  /** A quién se le paga (la empresa de la citación o, si no hay, el dueño del vehículo): el mismo criterio que el ranking. */
  transportistaId?: number
  jornadaId?: number
}

/** Misma dirección escrita distinto ("GASPAR M. DE JOVELLANOS" / "GASPAR M DE JOVELLANOS") = un destino. */
export function claveDireccion(d: string | null | undefined): string {
  return normalizarClave(d ?? '')
    .replace(/[.,-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

type Volumen = EntradaFila['volumen']
const volumenVacio = (): Volumen => ({ bultos: 0, bultosDemandados: 0, paradas: 0, remitos: 0, vueltas: 0, importe: null, remitosConImporte: 0 })

/** La jornada del TMS dueña de una citación (para no contar también la de Odoo). */
const duena = alias(jornadas, 'duena')

export async function filasDeCostos(db: Executor, f: FiltroCostos): Promise<FilaCosto[]> {
  const condiciones = [
    between(planes.fecha, f.desde, f.hasta),
    or(
      // Una citación de Odoo cuenta una sola vez: si salió con una jornada del TMS, cuenta esa. Con la
      // misma lista de estados que hace contar a la del TMS: si se suma un estado, las dos cambian juntas.
      and(
        eq(jornadas.origen, 'odoo'),
        eq(jornadas.estado, 'terminada'),
        notExists(
          db
            .select({ uno: sql`1` })
            .from(duena)
            .where(and(eq(duena.origen, 'tms'), eq(duena.odooCitacionId, jornadas.odooCitacionId), inArray(duena.estado, ESTADOS_TMS_QUE_CUENTAN))),
        ),
      ),
      and(eq(jornadas.origen, 'tms'), inArray(jornadas.estado, ESTADOS_TMS_QUE_CUENTAN)),
    ),
  ]
  if (f.vehiculoId) condiciones.push(eq(jornadas.vehiculoId, f.vehiculoId))
  if (f.jornadaId) condiciones.push(eq(jornadas.id, f.jornadaId))
  if (!f.retiros && !f.jornadaId) condiciones.push(eq(vehiculos.esRetiro, false))

  const filas = await db
    .select({ j: jornadas, fecha: planes.fecha, v: vehiculos, t: { id: transportistas.id, nombre: transportistas.nombre } })
    .from(jornadas)
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(and(...condiciones))
  const enAreas = filas.filter((x) => !f.areas?.length || f.areas.includes(x.j.odoo?.area ?? 'pg'))
  if (!enAreas.length) return []

  // A quién se le paga: en las citaciones de Odoo es la empresa de la citación (puede no ser la del vehículo: un camión
  // de BRILOG que facturó BR es de BR). Es el criterio de toda la app: el ranking, el filtro por transportista y Flota.
  const empresas = [...new Set(enAreas.map((x) => x.j.odoo?.empresaOdooId).filter((x): x is number => x != null))]
  const empresa = new Map(
    (empresas.length ? await db.select({ id: transportistas.id, odooId: transportistas.odooId, nombre: transportistas.nombre }).from(transportistas).where(inArray(transportistas.odooId, empresas)) : []).map((t) => [
      t.odooId!,
      { id: t.id, nombre: t.nombre },
    ]),
  )
  const quienCobra = (x: (typeof enAreas)[number]) => (x.j.odoo?.empresaOdooId != null ? empresa.get(x.j.odoo.empresaOdooId) : undefined) ?? (x.t?.id != null ? { id: x.t.id, nombre: x.t.nombre } : null)
  const conArea = f.transportistaId ? enAreas.filter((x) => quienCobra(x)?.id === f.transportistaId) : enAreas
  if (!conArea.length) return []

  const ids = conArea.map((x) => x.j.id)
  const volumen = new Map<number, Volumen>(ids.map((id) => [id, volumenVacio()]))

  // ── Jornadas de Odoo: lo que dicen los renglones de sus hojas de ruta.
  const idsOdoo = conArea.filter((x) => x.j.origen === 'odoo').map((x) => x.j.id)
  if (idsOdoo.length) {
    const lineas = await db
      .select({ jornadaId: odooHojasRuta.jornadaId, l: odooHojasRutaLineas, importe: pedidos.importe })
      .from(odooHojasRutaLineas)
      .innerJoin(odooHojasRuta, eq(odooHojasRuta.id, odooHojasRutaLineas.hojaRutaId))
      .leftJoin(pedidos, eq(pedidos.odooId, odooHojasRutaLineas.remitoOdooId))
      .where(and(inArray(odooHojasRuta.jornadaId, idsOdoo), eq(odooHojasRutaLineas.cancelada, false)))
    const destinos = new Map<number, Set<string>>()
    const vueltas = new Map<number, Set<number>>()
    for (const { jornadaId, l, importe } of lineas) {
      const v = volumen.get(jornadaId!)!
      ;(destinos.get(jornadaId!) ?? destinos.set(jornadaId!, new Set()).get(jornadaId!)!).add(`${l.vuelta}|${claveDireccion(l.direccion) || `p${l.partnerOdooId}`}`)
      ;(vueltas.get(jornadaId!) ?? vueltas.set(jornadaId!, new Set()).get(jornadaId!)!).add(l.vuelta)
      if (l.tipo === 'pickup') continue
      v.bultos += l.bultosPickeados
      v.bultosDemandados += l.bultosDemandados
      v.remitos++
      if (importe != null && importe > 0) {
        v.importe = (v.importe ?? 0) + importe
        v.remitosConImporte++
      }
    }
    for (const [id, s] of destinos) volumen.get(id)!.paradas = s.size
    for (const [id, s] of vueltas) volumen.get(id)!.vueltas = s.size
  }

  // ── Jornadas del TMS: sus paradas y los remitos de cada una. Los remitos que Odoo anuló después de
  // planificar no cuentan (tampoco van en la hoja de carga), ni la parada a la que no le queda ninguno. Lo que
  // el chofer no entregó tampoco: como en las jornadas de Odoo, que no cuentan los renglones cancelados (que es
  // lo que el TMS escribe al no entregar). Así el costo por bulto es por lo entregado, y la fila no cambia
  // cuando ese remito se vuelve a planificar otro día (cambia de parada).
  // Las paradas que se cerraron solas sin ninguna marca del chofer (no usó la app, o se quedó sin batería) son otra
  // cosa: el camión salió con eso y no se sabe qué entregó (a Odoo no se le dijo "devuelto"). Se cuentan como
  // planificadas, con un aviso, hasta que esos remitos se vuelvan a planificar (o Odoo diga que se entregaron).
  const idsTms = conArea.filter((x) => x.j.origen === 'tms').map((x) => x.j.id)
  const sinMarcarDe = new Map<number, { paradas: number; remitos: number }>()
  if (idsTms.length) {
    const sinMarcar = sql`${paradas.motivo} = ${MOTIVO_SIN_MARCAR}`
    const ps = await db
      .select({
        jornadaId: paradas.jornadaId,
        paradas: sql<number>`count(distinct ${paradas.id}) filter (where ${pedidos.id} is not null)::int`,
        vueltas: sql<number>`count(distinct ${paradas.vuelta}) filter (where ${pedidos.id} is not null)::int`,
        remitos: sql<number>`count(${pedidos.id})::int`,
        bultos: sql<number>`coalesce(sum(${pedidos.bultos}), 0)::float8`,
        importe: sql<number | null>`sum(${pedidos.importe})::float8`,
        conImporte: sql<number>`count(${pedidos.importe}) filter (where ${pedidos.importe} > 0)::int`,
        paradasSinMarcar: sql<number>`count(distinct ${paradas.id}) filter (where ${pedidos.estado} = 'no_entregado')::int`,
        remitosSinMarcar: sql<number>`count(${pedidos.id}) filter (where ${pedidos.estado} = 'no_entregado')::int`,
      })
      .from(paradas)
      .leftJoin(
        pedidos,
        and(eq(pedidos.paradaId, paradas.id), ne(pedidos.estado, 'anulado'), or(ne(pedidos.estado, 'no_entregado'), sql`coalesce(${sinMarcar}, false)`)),
      )
      .where(inArray(paradas.jornadaId, idsTms))
      .groupBy(paradas.jornadaId)
    for (const p of ps) {
      if (p.paradasSinMarcar > 0) sinMarcarDe.set(p.jornadaId, { paradas: p.paradasSinMarcar, remitos: p.remitosSinMarcar })
      volumen.set(p.jornadaId, {
        bultos: Number(p.bultos),
        bultosDemandados: Number(p.bultos),
        paradas: p.paradas,
        remitos: p.remitos,
        vueltas: p.vueltas,
        importe: p.importe != null && Number(p.importe) > 0 ? Number(p.importe) : null,
        remitosConImporte: p.conImporte,
      })
    }
  }

  // ── Gastos cargados (por el analista o el chofer).
  const gs = await db
    .select({ jornadaId: gastos.jornadaId, tipo: gastos.tipo, importe: sql<number>`sum(${gastos.importe})::float8`, n: sql<number>`count(*)::int` })
    .from(gastos)
    .where(inArray(gastos.jornadaId, ids))
    .groupBy(gastos.jornadaId, gastos.tipo)
  const gastosDe = new Map<number, EntradaFila['gastos']>()
  for (const g of gs) {
    const x = gastosDe.get(g.jornadaId) ?? { peaje: 0, uber: 0, combustible: 0, otros: 0, cantidad: 0 }
    const imp = Number(g.importe)
    if (g.tipo === 'peaje') x.peaje += imp
    else if (g.tipo === 'uber') x.uber += imp
    else if (g.tipo === 'combustible') x.combustible += imp
    else x.otros += imp
    x.cantidad += g.n
    gastosDe.set(g.jornadaId, x)
  }

  const conAvisoSinMarcar = (fila: FilaCosto): FilaCosto => {
    const s = sinMarcarDe.get(fila.id)
    if (!s) return fila
    const paradasTxt = s.paradas === 1 ? '1 parada se cerró sola' : `${s.paradas} paradas se cerraron solas`
    fila.avisos.push({
      nivel: 'estimado',
      codigo: 'paradas_sin_marcar',
      texto: `${paradasTxt} sin ninguna marca del chofer (${s.remitos} ${s.remitos === 1 ? 'remito' : 'remitos'}): no se sabe qué se entregó, se cuentan como planificados.`,
    })
    return fila
  }

  return conArea
    .map(({ j, fecha, v, t }) =>
      conAvisoSinMarcar(filaCosto({
        id: j.id,
        fecha,
        origen: j.origen,
        estado: j.estado,
        citacion: j.odoo?.nombre ?? null,
        area: j.odoo?.area ?? 'pg',
        vehiculo: { id: v.id, nombre: v.nombre, patente: v.patente, esRetiro: v.esRetiro },
        transportista: quienCobra({ j, fecha, v, t }),
        color: j.color,
        inicioMin: j.inicioMin,
        pagasMin: j.pagasMin,
        finModo: j.finModo,
        costoServicio: j.costoServicio,
        costoHoraExtra: j.costoHoraExtra,
        redondeo: j.redondeo,
        costoRegresoOperario: j.costoRegresoOperario,
        costoRealServicio: j.costoRealServicio,
        costoRealExtra: j.costoRealExtra,
        peajes: j.peajes,
        finRealMin: j.finReal ? Math.round((j.finReal.getTime() - instanteBA(fecha, 0).getTime()) / 60_000) : null,
        plan: j.plan,
        odoo: j.odoo,
        volumen: volumen.get(j.id) ?? volumenVacio(),
        gastos: gastosDe.get(j.id) ?? { peaje: 0, uber: 0, combustible: 0, otros: 0, cantidad: 0 },
        manuales: j.manuales,
      })),
    )
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.inicioMin - b.inicioMin || a.vehiculo.localeCompare(b.vehiculo))
}
