/**
 * En vivo (monitor): cómo va cada jornada de un día contra su plan. Última posición, avance,
 * atraso, fin proyectado, horas pagas consumidas, extra que se viene, alertas y, con el seguimiento
 * por GPS, el estado actual (manejando, en cliente, detenido, sin señal…), la ETA en vivo de lo que
 * falta y la ruta por las calles hasta las próximas paradas.
 */
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm'
import type { Executor } from '../db/client'
import { depositos, destinos, gastos, hitos, jornadas, paradas, pedidos, planes, posiciones, transportistas, vehiculos } from '../db/schema'
import {
  calcularAlertas,
  estaCerrada,
  metrosEntre,
  proyectar,
  type DetalleJornada,
  type EntregaParada,
  type EstadoVivo,
  type JornadaVivo,
  type ParadaProyeccion,
  type ProximaVivo,
  type ResumenLiviano,
  type UltimaPosicion,
} from '../../shared/chofer'
import { cargasPorVuelta, trazaUnica, type ResumenSeguimiento } from '../../shared/seguimiento'
import { fuenteDe } from '../../shared/rastreo'
import { filasDeFotos, fotosParaLogistica, urlFotoVivo } from '../chofer/fotos'
import { recorridoReal, ultimoContacto } from '../chofer/servicio'
import { rastreadoresDeJornadas } from '../rastreo/asignaciones'
import type { Seguimiento } from './seguimiento'

const VIVAS = ['confirmada', 'en_curso', 'terminada'] as const

const liviano = (r: ResumenSeguimiento | null): ResumenLiviano | null => {
  if (!r) return null
  const { segmentos: _, ...resto } = r
  return resto
}

/** La más repetida (zona o localidad de las paradas). */
function masComun(xs: (string | null)[]): string | null {
  const n = new Map<string, number>()
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1)
  let mejor: string | null = null
  for (const [k, v] of n) if (!mejor || v > n.get(mejor)!) mejor = k
  return mejor
}

/**
 * `rutas`: incluir la ruta viva de cada camión (cientos de vértices por camión: con 30 camiones, el
 * 90 % de la respuesta). La pantalla la pide una vez (/api/vivo/rutas) y después la mantiene el
 * evento 'ruta-viva'; el estado que se vuelve a pedir cada 20 s no la trae.
 */
export async function estadoVivo(db: Executor, fecha: string, ahora = new Date(), seg?: Seguimiento, opciones: { rutas?: boolean } = {}): Promise<EstadoVivo> {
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
      zona: destinos.zona,
      localidad: destinos.localidad,
      ventanas: destinos.ventanas,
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
  // El rastreador GPS de cada jornada, con lo último que mandó (fresco de la base: el aviso de "no manda nada" depende de la hora).
  const deRastreo = await rastreadoresDeJornadas(db, ids)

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
    const s = liviano(seg?.resumen(j.id) ?? j.seguimiento ?? null)
    const eta = j.estado === 'terminada' ? null : (s?.eta ?? null)
    // La última posición del celular que sigue el seguimiento (si mandan dos, no la del que quedó en el depósito).
    const u = ultimas.find((x) => x.jornadaId === j.id)
    const sp = s?.ultimaPosicion
    const ultimaPosicion: UltimaPosicion | null =
      sp && (!u || (u.dispositivo || '') !== (sp.dispositivo || ''))
        ? { lat: sp.lat, lng: sp.lng, ts: new Date(sp.ts).toISOString(), velocidad: sp.velocidad ?? null, rumbo: sp.rumbo ?? null, precision: sp.precision ?? null, bateria: sp.bateria ?? null, fuente: fuenteDe(sp.dispositivo) }
        : u
          ? { lat: u.lat, lng: u.lng, ts: u.ts.toISOString(), velocidad: u.velocidad, rumbo: u.rumbo, precision: u.precision, bateria: u.bateria, fuente: fuenteDe(u.dispositivo) }
          : null
    const rastreador = deRastreo.get(j.id) ?? null
    const calculadas = calcularAlertas(
      {
        ...datos,
        jornadaId: j.id,
        proyeccion: proy,
        posiciones: recientes.filter((x) => x.jornadaId === j.id).map((x) => ({ ts: x.ts.getTime(), lat: x.lat, lng: x.lng })),
        ultimoContacto: contactos.get(j.id) ?? null,
        deposito,
        // Confirmada (nadie tocó "Iniciar"): sólo para lo del rastreador (si salió, si quedó en el depósito).
        seguimiento: j.estado === 'en_curso' || j.estado === 'confirmada' ? s : null,
        ajustes: seg?.ajustesActuales(),
        cargaMin: j.cargaMin,
        cargasPlan: cargasPorVuelta(j.cargaMin, j.cargaMinPorBulto, mias.map((x) => ({ vuelta: x.p.vuelta, bultos: Number(x.bultos) }))),
        rastreador,
      },
      ahora,
    )
    // Las que no saben desde cuándo pasan (un atraso), desde la primera vez que se avisaron.
    const alertas = seg ? seg.conDesde(calculadas) : calculadas
    const cerradas = mias.filter((x) => estaCerrada(x.p.estado))
    const cuenta = (e: string) => mias.filter((x) => x.p.estado === e).length
    // La parada donde está (GPS o botón) y la próxima con su ETA en vivo.
    const enLugar = mias.find((x) => x.p.id === s?.paradaActualId && !estaCerrada(x.p.estado)) ?? mias.find((x) => x.p.estado === 'en_destino')
    const etaProx = eta?.paradas.find((x) => x.id !== enLugar?.p.id) ?? null
    const prox = etaProx ? mias.find((x) => x.p.id === etaProx.id) : proy.proxima && proy.proxima.id !== enLugar?.p.id ? mias.find((x) => x.p.id === proy.proxima!.id) : mias.find((x) => !estaCerrada(x.p.estado) && x.p.id !== enLugar?.p.id)
    const proximaVivo: ProximaVivo | null = prox
      ? {
          id: prox.p.id,
          nombre: prox.nombre,
          lat: prox.lat,
          lng: prox.lng,
          etaPlan: prox.p.etaLlegada,
          etaVivo: etaProx?.llegada ?? null,
          atrasoMin: etaProx?.atrasoMin ?? null,
          fueraDeVentana: etaProx?.fueraDeVentana ?? false,
        }
      : null
    const atrasoVivo = eta ? (eta.paradas[0]?.atrasoMin ?? (j.plan?.fin != null ? eta.finMin - j.plan.fin : null)) : null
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
      bultos: { plan: mias.reduce((acc, x) => acc + Number(x.bultos), 0), entregados: mias.reduce((acc, x) => acc + (x.p.bultosEntregados ?? 0), 0) },
      avance: mias.length ? cerradas.length / mias.length : 0,
      proxima: proy.proxima ? { id: proy.proxima.id, nombre: proy.proxima.nombre, etaLlegada: proy.proxima.etaLlegada, estado: proy.proxima.estado } : null,
      ultimaPosicion,
      atrasoMin: atrasoVivo ?? proy.atrasoMin,
      finPlan: j.plan?.fin ?? null,
      finProyectado: eta?.finMin ?? proy.finProyectado,
      pagoConsumidoMin: proy.pagoConsumidoMin,
      extraProyectadaMin: eta?.extraMin ?? proy.extraProyectadaMin,
      extraPagaProyectadaMin: eta?.extraPagaMin ?? proy.extraPagaProyectadaMin,
      costoExtraProyectado: eta?.costoExtra ?? proy.costoExtraProyectado,
      costoHoraExtra: j.costoHoraExtra,
      alertas,
      seguimiento: s,
      rutaViva: opciones.rutas && j.estado !== 'terminada' ? (seg?.rutaViva(j.id)?.geometria ?? null) : null,
      zona: masComun(mias.map((x) => x.zona)) ?? masComun(mias.map((x) => x.localidad)),
      actual: enLugar ? { id: enLugar.p.id, nombre: enLugar.nombre } : null,
      proximaVivo,
      rastreador,
    }
  })
  return { fecha, ahora: ahora.toISOString(), deposito, jornadas: salida }
}

const urlFoto = urlFotoVivo
const minDif = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / 60_000)

export async function detalleJornada(db: Executor, id: number, seg?: Seguimiento): Promise<DetalleJornada | null> {
  const [f] = await db.select({ j: jornadas, fecha: planes.fecha, depositoId: planes.depositoId }).from(jornadas).innerJoin(planes, eq(planes.id, jornadas.planId)).where(eq(jornadas.id, id))
  if (!f) return null
  const { j } = f
  const deps = await db.select().from(depositos)
  const dep = deps.find((d) => d.id === f.depositoId) ?? deps.find((d) => d.principal) ?? deps[0] ?? null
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
  const fotosDe = await filasDeFotos(db, filas.map((x) => x.p.id))
  // Una sola traza aunque hayan mandado dos celulares (sin picos hacia el que quedó en el depósito).
  const pos = trazaUnica(
    (await recorridoReal(db, id, j.finReal ? new Date(j.finReal.getTime() + 5 * 60_000) : null)).map((p) => ({ ...p, ts: p.ts.getTime() })),
    [],
    { deposito: dep, radioDepositoM: seg?.ajustesActuales().radioDepositoM },
  ).puntos
  // Hasta ~3000 puntos para el mapa y para repetir el día.
  const paso = Math.max(1, Math.ceil(pos.length / 3000))
  const recorrido = pos.filter((_, i) => i % paso === 0 || i === pos.length - 1).map((p) => [p.lng, p.lat, p.ts] as [number, number, number])
  const gs = await db.select().from(gastos).where(eq(gastos.jornadaId, id)).orderBy(asc(gastos.creado))
  const hs = await db.select().from(hitos).where(eq(hitos.jornadaId, id)).orderBy(asc(hitos.ts))
  const resumen = seg?.resumen(id) ?? j.seguimiento ?? null
  const conGps = pos.length > 0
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
      // ¿Lo que marcó con los botones coincide con el GPS?
      const dis: string[] = []
      if (p.llegadaReal && p.llegadaAuto && Math.abs(minDif(p.llegadaReal, p.llegadaAuto)) > 5) {
        const m = minDif(p.llegadaReal, p.llegadaAuto)
        dis.push(`Marcó la llegada ${Math.abs(m)} min ${m > 0 ? 'después' : 'antes'} de lo que dice el GPS`)
      }
      if (p.salidaReal && p.salidaAuto && Math.abs(minDif(p.salidaReal, p.salidaAuto)) > 5) {
        const m = minDif(p.salidaReal, p.salidaAuto)
        dis.push(`Cerró la parada ${Math.abs(m)} min ${m > 0 ? 'después de irse' : 'antes de irse'}`)
      }
      if (conGps && estaCerrada(p.estado) && p.estado !== 'no_entregada' && !p.llegadaAuto) dis.push('El GPS no lo vio quedarse en el cliente')
      if (p.latReal != null && p.lngReal != null && d.lat != null && d.lng != null) {
        const m = metrosEntre({ lat: p.latReal, lng: p.lngReal }, { lat: d.lat, lng: d.lng })
        if (m > 300) dis.push(`Tocó el botón a ${m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(m)} m`} del cliente`)
      }
      const fotos = fotosParaLogistica(p, fotosDe.get(p.id) ?? [])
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
        bultos: r.reduce((acc, x) => acc + x.bultos, 0),
        bultosEntregados: p.bultosEntregados,
        remitos: r.map((x) => ({ id: x.id, nombre: x.nombre, bultos: x.bultos, estado: x.estado })),
        foto: fotos.find((f) => f.tipo === 'entrega')?.url ?? fotos[0]?.url ?? null,
        fotos,
        fotosEsperadas: p.fotosEsperadas,
        sinFoto: p.sinFoto ?? null,
        llegadaAuto: p.llegadaAuto?.toISOString() ?? null,
        salidaAuto: p.salidaAuto?.toISOString() ?? null,
        discrepancias: dis,
      }
    }),
    geometria: j.geometria,
    recorrido,
    gastos: gs.map((g) => ({ id: g.id, tipo: g.tipo, importe: g.importe, nota: g.nota, ts: g.creado.toISOString(), foto: urlFoto(g.comprobante) })),
    hitos: hs.map((h) => ({
      clave: h.clave,
      tipo: h.tipo as DetalleJornada['hitos'][number]['tipo'],
      ts: h.ts.toISOString(),
      hasta: h.hasta?.toISOString() ?? null,
      paradaId: h.paradaId,
      vuelta: h.vuelta,
      lat: h.lat,
      lng: h.lng,
      datos: (h.datos ?? {}) as Record<string, unknown>,
      origen: h.origen,
    })),
    segmentos: resumen?.segmentos ?? [],
    seguimiento: resumen,
  }
}

/**
 * Cómo quedó cada parada de una jornada (lo que marcó el operario y sus fotos), liviano: lo que muestra Planificar en el
 * detalle de la parada de una ruta que ya salió (sin el recorrido ni los hitos del detalle de En vivo).
 */
export async function entregasDeJornada(db: Executor, id: number): Promise<EntregaParada[] | null> {
  const [j] = await db.select({ id: jornadas.id }).from(jornadas).where(eq(jornadas.id, id))
  if (!j) return null
  const filas = await db
    .select({ p: paradas, d: destinos })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(eq(paradas.jornadaId, id))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))
  const ids = filas.map((x) => x.p.id)
  const rem = ids.length
    ? await db
        .select({ id: pedidos.id, nombre: pedidos.nombre, bultos: pedidos.bultos, estado: pedidos.estado, paradaId: pedidos.paradaId })
        .from(pedidos)
        .where(inArray(pedidos.paradaId, ids))
    : []
  const fotosDe = await filasDeFotos(db, ids)
  return filas.map(({ p, d }) => {
    const r = rem.filter((x) => x.paradaId === p.id)
    return {
      id: p.id,
      destinoId: d.id,
      estado: p.estado,
      nombre: d.nombre,
      direccion: d.direccion,
      llegadaReal: p.llegadaReal?.toISOString() ?? null,
      salidaReal: p.salidaReal?.toISOString() ?? null,
      receptor: p.receptor,
      motivo: p.motivo,
      nota: p.nota,
      bultos: r.filter((x) => x.estado !== 'anulado').reduce((acc, x) => acc + x.bultos, 0),
      bultosEntregados: p.bultosEntregados,
      remitos: r.map((x) => ({ id: x.id, nombre: x.nombre, bultos: x.bultos, estado: x.estado })),
      fotos: fotosParaLogistica(p, fotosDe.get(p.id) ?? []),
      fotosEsperadas: p.fotosEsperadas,
      sinFoto: p.sinFoto ?? null,
    }
  })
}
