/**
 * En vivo (monitor): cómo va cada jornada de un día contra su plan. Última posición, avance,
 * atraso, fin proyectado, horas pagas consumidas, extra que se viene y alertas.
 */
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm'
import type { Executor } from '../db/client'
import { depositos, destinos, gastos, jornadas, paradas, pedidos, planes, posiciones, transportistas, vehiculos } from '../db/schema'
import { calcularAlertas, estaCerrada, proyectar, type EstadoVivo, type JornadaVivo, type ParadaProyeccion, type UltimaPosicion } from '../../shared/chofer'
import { recorridoReal, ultimoContacto } from '../chofer/servicio'

const VIVAS = ['confirmada', 'en_curso', 'terminada'] as const

export async function estadoVivo(db: Executor, fecha: string, ahora = new Date()): Promise<EstadoVivo> {
  const [plan] = await db.select().from(planes).where(eq(planes.fecha, fecha))
  const deps = await db.select().from(depositos)
  const dep = deps.find((d) => d.id === plan?.depositoId) ?? deps.find((d) => d.principal) ?? deps[0] ?? null
  const deposito = dep ? { lat: dep.lat, lng: dep.lng, nombre: dep.nombre } : null
  if (!plan) return { fecha, ahora: ahora.toISOString(), deposito, jornadas: [] }

  const js = await db
    .select({ j: jornadas, vehiculo: vehiculos.nombre, patente: vehiculos.patente, transportista: transportistas.nombre })
    .from(jornadas)
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(and(eq(jornadas.planId, plan.id), inArray(jornadas.estado, [...VIVAS])))
    .orderBy(asc(jornadas.id))
  const ids = js.map((x) => x.j.id)
  if (!ids.length) return { fecha, ahora: ahora.toISOString(), deposito, jornadas: [] }

  const ps = await db
    .select({
      p: paradas,
      nombre: destinos.nombre,
      lat: destinos.lat,
      lng: destinos.lng,
      bultos: sql<number>`coalesce((select sum(${pedidos.bultos}) from ${pedidos} where ${pedidos.paradaId} = ${paradas.id}), 0)::float8`,
    })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(inArray(paradas.jornadaId, ids))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))

  const ultimas = await db
    .selectDistinctOn([posiciones.jornadaId])
    .from(posiciones)
    .where(inArray(posiciones.jornadaId, ids))
    .orderBy(posiciones.jornadaId, desc(posiciones.ts))
  const recientes = await db
    .select({ jornadaId: posiciones.jornadaId, ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng })
    .from(posiciones)
    .where(and(inArray(posiciones.jornadaId, ids), gte(posiciones.ts, new Date(ahora.getTime() - 60 * 60_000))))
    .orderBy(asc(posiciones.ts))
  const contactos = await ultimoContacto(db, ids)

  const salida: JornadaVivo[] = js.map(({ j, vehiculo, patente, transportista }) => {
    const mias = ps.filter((x) => x.p.jornadaId === j.id)
    const pp: ParadaProyeccion[] = mias.map((x) => ({
      id: x.p.id,
      nombre: x.nombre,
      vuelta: x.p.vuelta,
      orden: x.p.orden,
      estado: x.p.estado,
      etaLlegada: x.p.etaLlegada,
      etaSalida: x.p.etaSalida,
      llegadaReal: x.p.llegadaReal,
      salidaReal: x.p.salidaReal,
      lat: x.lat,
      lng: x.lng,
    }))
    const datos = {
      fecha,
      estado: j.estado,
      inicioMin: j.inicioMin,
      pagasMin: j.pagasMin,
      redondeo: j.redondeo,
      costoHoraExtra: j.costoHoraExtra,
      inicioReal: j.inicioReal,
      finReal: j.finReal,
      planFin: j.plan?.fin ?? null,
      paradas: pp,
    }
    const proy = proyectar(datos, ahora)
    const u = ultimas.find((x) => x.jornadaId === j.id)
    const ultimaPosicion: UltimaPosicion | null = u
      ? { lat: u.lat, lng: u.lng, ts: u.ts.toISOString(), velocidad: u.velocidad, rumbo: u.rumbo, precision: u.precision, bateria: u.bateria }
      : null
    const alertas = calcularAlertas(
      {
        ...datos,
        jornadaId: j.id,
        proyeccion: proy,
        posiciones: recientes.filter((x) => x.jornadaId === j.id).map((x) => ({ ts: x.ts.getTime(), lat: x.lat, lng: x.lng })),
        ultimoContacto: contactos.get(j.id) ?? null,
        deposito,
      },
      ahora,
    )
    const cerradas = mias.filter((x) => estaCerrada(x.p.estado))
    const cuenta = (e: string) => mias.filter((x) => x.p.estado === e).length
    return {
      id: j.id,
      color: j.color,
      codigo: j.codigo,
      estado: j.estado,
      vehiculo,
      patente,
      transportista,
      chofer: j.choferNombre,
      telefono: j.choferTelefono,
      finModo: j.finModo,
      inicioMin: j.inicioMin,
      pagasMin: j.pagasMin,
      inicioReal: j.inicioReal?.toISOString() ?? null,
      finReal: j.finReal?.toISOString() ?? null,
      paradas: { total: mias.length, cerradas: cerradas.length, entregadas: cuenta('entregada'), parciales: cuenta('parcial'), noEntregadas: cuenta('no_entregada'), enDestino: cuenta('en_destino') },
      bultos: { plan: mias.reduce((s, x) => s + Number(x.bultos), 0), entregados: mias.reduce((s, x) => s + (x.p.bultosEntregados ?? 0), 0) },
      avance: mias.length ? cerradas.length / mias.length : 0,
      proxima: proy.proxima ? { id: proy.proxima.id, nombre: proy.proxima.nombre, etaLlegada: proy.proxima.etaLlegada, estado: proy.proxima.estado } : null,
      ultimaPosicion,
      atrasoMin: proy.atrasoMin,
      finPlan: j.plan?.fin ?? null,
      finProyectado: proy.finProyectado,
      pagoConsumidoMin: proy.pagoConsumidoMin,
      extraProyectadaMin: proy.extraProyectadaMin,
      extraPagaProyectadaMin: proy.extraPagaProyectadaMin,
      costoExtraProyectado: proy.costoExtraProyectado,
      costoHoraExtra: j.costoHoraExtra,
      alertas,
    }
  })
  return { fecha, ahora: ahora.toISOString(), deposito, jornadas: salida }
}

export type ParadaDetalle = {
  id: number
  vuelta: number
  orden: number
  estado: string
  nombre: string
  direccion: string
  lat: number | null
  lng: number | null
  etaLlegada: number | null
  etaSalida: number | null
  llegadaReal: string | null
  salidaReal: string | null
  receptor: string | null
  motivo: string | null
  nota: string | null
  bultos: number
  bultosEntregados: number | null
  remitos: { id: number; nombre: string; bultos: number; estado: string }[]
  /** URL de la foto (para usuarios logueados). */
  foto: string | null
}

export type DetalleJornada = {
  id: number
  fecha: string
  color: string
  estado: string
  inicioMin: number
  pagasMin: number
  cargaMin: number
  finModo: string
  inicioReal: string | null
  finReal: string | null
  plan: { fin: number; extraPagaMin: number; pagoMin: number; regresoNoPagoMin: number; vueltas: { numero: number; salida: number; regreso: number | null }[] } | null
  real: unknown
  paradas: ParadaDetalle[]
  /** Recorrido planificado por vuelta ([[lng, lat], …]). */
  geometria: [number, number][][] | null
  /** Recorrido real del GPS ([lng, lat, ms]). */
  recorrido: [number, number, number][]
  gastos: { id: number; tipo: string; importe: number; nota: string | null; ts: string; foto: string | null }[]
}

const urlFoto = (rel: string | null) => (rel ? `/api/vivo/${rel}` : null)

export async function detalleJornada(db: Executor, id: number): Promise<DetalleJornada | null> {
  const [f] = await db.select({ j: jornadas, fecha: planes.fecha }).from(jornadas).innerJoin(planes, eq(planes.id, jornadas.planId)).where(eq(jornadas.id, id))
  if (!f) return null
  const { j } = f
  const filas = await db
    .select({ p: paradas, d: destinos })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(eq(paradas.jornadaId, id))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))
  const rem = filas.length
    ? await db
        .select({ id: pedidos.id, nombre: pedidos.nombre, bultos: pedidos.bultos, estado: pedidos.estado, paradaId: pedidos.paradaId })
        .from(pedidos)
        .where(inArray(pedidos.paradaId, filas.map((x) => x.p.id)))
    : []
  const pos = await recorridoReal(db, id, j.finReal ? new Date(j.finReal.getTime() + 5 * 60_000) : null)
  // Hasta ~1500 puntos para el mapa.
  const paso = Math.max(1, Math.ceil(pos.length / 1500))
  const recorrido = pos.filter((_, i) => i % paso === 0 || i === pos.length - 1).map((p) => [p.lng, p.lat, p.ts.getTime()] as [number, number, number])
  const gs = await db.select().from(gastos).where(eq(gastos.jornadaId, id)).orderBy(asc(gastos.creado))
  return {
    id: j.id,
    fecha: f.fecha,
    color: j.color,
    estado: j.estado,
    inicioMin: j.inicioMin,
    pagasMin: j.pagasMin,
    cargaMin: j.cargaMin,
    finModo: j.finModo,
    inicioReal: j.inicioReal?.toISOString() ?? null,
    finReal: j.finReal?.toISOString() ?? null,
    plan: j.plan
      ? {
          fin: j.plan.fin,
          extraPagaMin: j.plan.extraPagaMin,
          pagoMin: j.plan.pagoMin,
          regresoNoPagoMin: j.plan.regresoNoPagoMin,
          vueltas: j.plan.vueltas.map((v) => ({ numero: v.numero, salida: v.salida, regreso: v.regreso })),
        }
      : null,
    real: j.real,
    paradas: filas.map(({ p, d }) => {
      const r = rem.filter((x) => x.paradaId === p.id)
      return {
        id: p.id,
        vuelta: p.vuelta,
        orden: p.orden,
        estado: p.estado,
        nombre: d.nombre,
        direccion: d.direccion,
        lat: d.lat,
        lng: d.lng,
        etaLlegada: p.etaLlegada,
        etaSalida: p.etaSalida,
        llegadaReal: p.llegadaReal?.toISOString() ?? null,
        salidaReal: p.salidaReal?.toISOString() ?? null,
        receptor: p.receptor,
        motivo: p.motivo,
        nota: p.nota,
        bultos: r.reduce((s, x) => s + x.bultos, 0),
        bultosEntregados: p.bultosEntregados,
        remitos: r.map((x) => ({ id: x.id, nombre: x.nombre, bultos: x.bultos, estado: x.estado })),
        foto: urlFoto(p.foto),
      }
    }),
    geometria: j.geometria,
    recorrido,
    gastos: gs.map((g) => ({ id: g.id, tipo: g.tipo, importe: g.importe, nota: g.nota, ts: g.creado.toISOString(), foto: urlFoto(g.comprobante) })),
  }
}
