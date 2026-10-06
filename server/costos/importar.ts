/**
 * Historia de Odoo → jornadas para medir costos.
 *
 * Cada citación DESPACHADA de Odoo (tms.citation, state = completed) es una jornada `origen: 'odoo'`
 * (estado `terminada`) en el plan de su fecha, con sus hojas de ruta y renglones copiados en
 * odoo_hojas_ruta(_lineas): qué remitos y cuántos bultos llevó, a cuántos destinos y en qué vuelta.
 *
 * Idempotente: se puede correr después de cada sincronización. Cada citación cuenta una sola vez: lo
 * que el TMS ya planificó y salió a la calle (una jornada `tms` con esa citación, o la del mismo camión
 * ese día si salió sin citación) no se duplica: se le completa lo que se pagó. Un camión que se sacó del
 * plan pero cuya citación igual se despachó en Odoo pasa a ser la jornada de Odoo de ese día.
 *
 * Los datos raros no se esconden: quedan como avisos en la jornada (`odoo.avisos`) y se muestran.
 */
import { and, eq, inArray, isNull, ne, notInArray, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { Db, Executor } from '../db/client'
import { eventos, gastos, jornadas, odooHojasRuta, odooHojasRutaLineas, planes, vehiculos, type EstadoJornada } from '../db/schema'
import type { CitacionOdoo, HojaRutaOdoo, LecturaOdoo, LineaHojaRutaOdoo } from '../odoo/tipos'
import { COLORES_JORNADA } from '../odoo/sincronizar'
import type { Parametros } from '../parametros'
import { bultosEnteros } from '../../shared/bultos'
import { redondearExtra } from '../../shared/optimizador/evaluar'
import { hhmm, instanteBA } from '../../shared/tiempo'
import type { Area, AvisoDato, DatosCitacionOdoo } from '../../shared/costos'
import { extraDeCitacion, LLEGADA_POR_DEFECTO_ODOO } from './modelo'
import type { CampoManual } from './manuales'

/** Las jornadas del TMS que salieron a la calle: las únicas que cuentan en Costos (y dueñas de su citación). */
export const ESTADOS_TMS_QUE_CUENTAN: EstadoJornada[] = ['confirmada', 'en_curso', 'terminada']

export type ResumenHistoria = {
  citaciones: number
  nuevas: number
  actualizadas: number
  /** Citaciones que ya son jornadas del TMS (sólo se completó lo pagado). */
  delTms: number
  /** Jornadas de Odoo que pasaron a ser la jornada del TMS que salió con esa citación. */
  absorbidas: number
  /** Jornadas de Odoo que salen de Costos (quedan canceladas) porque la citación dejó de estar despachada. */
  quitadas: number
  hojas: number
  lineas: number
  conDudas: number
  ms: number
}

const AREAS_VALIDAS: Area[] = ['pg', 'gc', 'millan', 'other']
const pesos = (n: number) => `$ ${Math.round(n).toLocaleString('es-AR')}`
const horas = (min: number) => `${(Math.round((min / 60) * 100) / 100).toLocaleString('es-AR')} h`
/** 9.5 → "9,5 %" (con coma, como en la pantalla). */
const porciento = (n: number) => `${n.toLocaleString('es-AR')}\u00a0%`

export type ContextoCitacion = {
  pagasMin: number
  redondeo: Parametros['redondeoExtra']
  pctHoraExtra: number
  esRetiro: boolean
  /** Otras citaciones del mismo vehículo el mismo día (nombres). */
  mismoDia: string[]
  hojas: number
  /** Bultos que llevó para entregar (pickeados, sin retiros ni cancelados). */
  bultos: number
  lineas: number
}

/** Lo que dice Odoo de la citación + los avisos de lo raro que tiene. Pura: se testea sola. */
export function analizarCitacion(c: CitacionOdoo, x: ContextoCitacion): DatosCitacionOdoo {
  const area = (AREAS_VALIDAS as string[]).includes(c.area ?? '') ? (c.area as Area) : 'other'
  const llegadaPorDefecto = c.hour_arrival === LLEGADA_POR_DEFECTO_ODOO && !(c.extra_hours && c.extra_hours > 0) && !(c.amount_extra_hours && c.amount_extra_hours > 0)
  const datos: DatosCitacionOdoo = {
    nombre: c.name,
    estado: c.state,
    area,
    servicioOdooId: c.service_id,
    empresaOdooId: c.empresa_id,
    horaCitacion: c.hour_citation,
    horaLlegada: c.hour_arrival,
    horasExtra: c.extra_hours,
    importeServicio: c.amount_service,
    importeExtra: c.amount_extra_hours,
    importePeajes: c.tolls_amount,
    importeTotal: c.amount_total,
    peajesCantidad: c.tolls_quantity,
    observaciones: c.observations,
    llegadaPorDefecto,
    avisos: [],
  }
  const avisos: AvisoDato[] = []
  const ex = extraDeCitacion(datos, x.pagasMin)
  const extraPagaMin = redondearExtra(ex.extraMin, x.redondeo)
  const costoHoraExtra = ((c.amount_service ?? 0) * x.pctHoraExtra) / 100
  const regla = (extraPagaMin / 60) * costoHoraExtra

  if (ex.absurda) {
    avisos.push({
      nivel: 'dudoso',
      codigo: 'extra_imposible',
      texto: `Odoo dice ${horas((c.extra_hours ?? 0) * 60)} de extra, pero llegó a las ${hhmm(ex.finMin ?? 0)} (${horas(ex.extraLlegadaMin ?? 0)}). Se toma la de la hora de llegada.`,
    })
  } else if (c.extra_hours != null && c.extra_hours > 0 && ex.extraLlegadaMin != null && Math.abs(c.extra_hours * 60 - ex.extraLlegadaMin) > 30) {
    avisos.push({
      nivel: 'info',
      codigo: 'extra_no_coincide',
      texto: `La extra cargada (${horas(c.extra_hours * 60)}) no coincide con la hora de llegada (${horas(ex.extraLlegadaMin)}).`,
    })
  }
  if (c.hour_arrival != null && c.hour_citation != null && c.hour_arrival <= c.hour_citation) {
    avisos.push({ nivel: 'dudoso', codigo: 'llegada_antes', texto: `La hora de llegada (${hhmm((c.hour_arrival ?? 0) * 60)}) es anterior a la citación.` })
  }
  if (llegadaPorDefecto && !x.esRetiro) {
    avisos.push({ nivel: 'info', codigo: 'llegada_por_defecto', texto: 'Llegada a las 14:00: es la que Odoo pone por defecto, puede que no se haya cargado la real.' })
  }
  if (c.amount_service == null && !x.esRetiro) {
    avisos.push({ nivel: 'dudoso', codigo: 'sin_servicio', texto: 'Odoo no tiene el importe del servicio: el costo de esta jornada está incompleto.' })
  }
  if (extraPagaMin > 0 && c.amount_extra_hours == null) {
    avisos.push({
      nivel: 'estimado',
      codigo: 'extra_estimada',
      texto: `Odoo no tiene el importe de la extra: se estima con la regla (${horas(extraPagaMin)} × ${porciento(x.pctHoraExtra)} del servicio = ${pesos(regla)}).`,
    })
  } else if (c.amount_extra_hours != null && c.amount_extra_hours > 0) {
    if (extraPagaMin === 0 && ex.extraMin > 0) {
      const tol = x.redondeo.tipo === 'exacto' ? 0 : x.redondeo.toleranciaMin
      avisos.push({
        nivel: 'info',
        codigo: 'extra_tolerancia',
        texto: `Se pagó extra (${pesos(c.amount_extra_hours)}) por ${Math.round(ex.extraMin)} min: con la tolerancia configurada (${tol} min) no se pagaría. ¿Está bien la tolerancia?`,
      })
    } else if (extraPagaMin === 0) {
      avisos.push({ nivel: 'dudoso', codigo: 'extra_sin_horas', texto: `Se pagó extra (${pesos(c.amount_extra_hours)}) pero no figuran horas extra ni una llegada después de las ${hhmm((c.hour_citation ?? 7) * 60 + x.pagasMin)}.` })
    } else if (Math.abs(c.amount_extra_hours - regla) > 2) {
      const dif = Math.abs(c.amount_extra_hours - regla) / Math.max(1, regla)
      avisos.push({
        nivel: dif > 0.05 ? 'dudoso' : 'info',
        codigo: 'extra_importe_distinto',
        texto: `El importe de la extra (${pesos(c.amount_extra_hours)}) no da con la regla (${horas(extraPagaMin)} × ${porciento(x.pctHoraExtra)} = ${pesos(regla)}).`,
      })
    }
  }
  if (x.mismoDia.length) {
    avisos.push({ nivel: 'dudoso', codigo: 'doble_citacion', texto: `El mismo vehículo tiene otra citación ese día (${x.mismoDia.join(', ')}): se pagan las dos.` })
  }
  if (!x.hojas) avisos.push({ nivel: 'info', codigo: 'sin_hoja', texto: 'La citación no tiene hoja de ruta: no sabemos qué llevó.' })
  else if (x.bultos <= 0 && !x.esRetiro) avisos.push({ nivel: 'info', codigo: 'sin_bultos', texto: 'No llevó bultos para entregar (sólo retiros o muestras).' })
  datos.avisos = avisos
  return datos
}

const vuelta = (v: string | null | undefined) => Math.max(1, Number.parseInt(v ?? '1', 10) || 1)

const cargado = (v: number | null | undefined): number | null => (v != null && Number.isFinite(v) && v !== 0 ? v : null)

/**
 * Lo que se carga a mano al despachar la citación (llegada, horas extra, importes, peajes): 0 es "no
 * se cargó". Por JSON-RPC Odoo no distingue un campo vacío de un 0 (los dos llegan 0.0), así que la
 * foto (SQL) y Producción (JSON-RPC) se leen igual: lo que no está es null ("sin dato"), nunca $0 real.
 */
export function citacionCargada(c: CitacionOdoo): CitacionOdoo {
  return {
    ...c,
    hour_arrival: cargado(c.hour_arrival),
    extra_hours: cargado(c.extra_hours),
    tolls_quantity: cargado(c.tolls_quantity),
    amount_service: cargado(c.amount_service),
    amount_extra_hours: cargado(c.amount_extra_hours),
    tolls_amount: cargado(c.tolls_amount),
    amount_total: cargado(c.amount_total),
  }
}

export async function importarHistoriaOdoo(db: Db, l: LecturaOdoo, p: Parametros): Promise<ResumenHistoria> {
  const t0 = Date.now()
  const resumen: ResumenHistoria = { citaciones: 0, nuevas: 0, actualizadas: 0, delTms: 0, absorbidas: 0, quitadas: 0, hojas: 0, lineas: 0, conDudas: 0, ms: 0 }
  const citaciones = l.citaciones.map(citacionCargada)
  const despachadas = citaciones.filter((c) => c.state === 'completed' && c.transport_id && c.date)
  const noDespachadas = citaciones.filter((c) => c.state !== 'completed').map((c) => c.id)
  const hojas = (l.hojasRuta ?? []).filter((h) => h.citation_id)
  const lineas = l.lineasHojaRuta ?? []

  await db.transaction(async (tx) => {
    // Las que dejaron de estar despachadas (canceladas o vueltas a borrador para corregirlas) ya no
    // cuentan, pero no se borran: quedan canceladas con sus gastos y lo cargado a mano, y si la
    // citación se vuelve a despachar, vuelve la misma jornada.
    if (noDespachadas.length) {
      const q = await tx
        .update(jornadas)
        .set({ estado: 'cancelada' })
        .where(and(eq(jornadas.origen, 'odoo'), inArray(jornadas.odooCitacionId, noDespachadas), ne(jornadas.estado, 'cancelada')))
        .returning({ id: jornadas.id })
      resumen.quitadas = q.length
    }
    if (!despachadas.length) return

    // ── Vehículos (la sincronización ya los trajo; si falta alguno, uno mínimo).
    const idsVehiculo = [...new Set(despachadas.map((c) => c.transport_id!))]
    const nombreVehiculo = new Map(l.vehiculos.map((v) => [v.id, v.name]))
    await tx
      .insert(vehiculos)
      .values(idsVehiculo.map((id) => ({ odooId: id, nombre: nombreVehiculo.get(id)?.trim() || `Vehículo ${id} de Odoo` })))
      .onConflictDoNothing({ target: vehiculos.odooId })
    const filasVehiculo = await tx.select().from(vehiculos).where(inArray(vehiculos.odooId, idsVehiculo))
    const vehiculo = new Map(filasVehiculo.map((v) => [v.odooId!, v]))

    // ── Un plan por fecha (cerrado: es historia).
    const fechas = [...new Set(despachadas.map((c) => c.date.slice(0, 10)))]
    await tx
      .insert(planes)
      .values(fechas.map((fecha) => ({ fecha, estado: 'cerrado' as const })))
      .onConflictDoNothing({ target: planes.fecha })
    const filasPlan = await tx.select({ id: planes.id, fecha: planes.fecha }).from(planes).where(inArray(planes.fecha, fechas))
    const planDe = new Map(filasPlan.map((f) => [f.fecha, f.id]))

    const existentes = await tx
      .select({
        id: jornadas.id,
        origen: jornadas.origen,
        estado: jornadas.estado,
        odooCitacionId: jornadas.odooCitacionId,
        odoo: jornadas.odoo,
        costoServicio: jornadas.costoServicio,
        costoHoraExtra: jornadas.costoHoraExtra,
      })
      .from(jornadas)
      .where(inArray(jornadas.odooCitacionId, despachadas.map((c) => c.id)))
    // Las jornadas del TMS que salieron sin citación (con la escritura en Odoo apagada): la citación
    // que Odoo despache para ese camión ese día es la suya, no otra jornada.
    const sinCitacion = await tx
      .select({ id: jornadas.id, planId: jornadas.planId, vehiculoId: jornadas.vehiculoId, origen: jornadas.origen, odoo: jornadas.odoo, costoServicio: jornadas.costoServicio, costoHoraExtra: jornadas.costoHoraExtra })
      .from(jornadas)
      .where(and(eq(jornadas.origen, 'tms'), isNull(jornadas.odooCitacionId), inArray(jornadas.estado, ESTADOS_TMS_QUE_CUENTAN), inArray(jornadas.planId, [...planDe.values()])))
    const libres = new Map(sinCitacion.map((j) => [`${j.planId}|${j.vehiculoId}`, j.id]))
    const sinCitacionPorId = new Map(sinCitacion.map((j) => [j.id, j]))

    const hojasDe = new Map<number, HojaRutaOdoo[]>()
    for (const h of hojas) hojasDe.set(h.citation_id!, [...(hojasDe.get(h.citation_id!) ?? []), h])
    const lineasDe = new Map<number, LineaHojaRutaOdoo[]>()
    for (const li of lineas) lineasDe.set(li.roadmap_id, [...(lineasDe.get(li.roadmap_id) ?? []), li])
    const mismoDia = new Map<string, CitacionOdoo[]>()
    for (const c of despachadas) {
      const k = `${c.date.slice(0, 10)}|${c.transport_id}`
      mismoDia.set(k, [...(mismoDia.get(k) ?? []), c])
    }

    for (const c of [...despachadas].sort((a, b) => a.id - b.id)) {
      resumen.citaciones++
      const v = vehiculo.get(c.transport_id!)!
      const fecha = c.date.slice(0, 10)
      const hs = hojasDe.get(c.id) ?? []
      const ls = hs.flatMap((h) => lineasDe.get(h.id) ?? []).filter((x) => !x.is_canceled)
      const entregas = ls.filter((x) => x.type_roadmap !== 'pickup')
      const planId = planDe.get(fecha)!
      const propia = existentes.find((j) => j.origen === 'tms' && j.odooCitacionId === c.id && ESTADOS_TMS_QUE_CUENTAN.includes(j.estado))
      const libre = propia ? undefined : libres.get(`${planId}|${v.id}`)
      const deEsta = [...existentes.filter((j) => j.odooCitacionId === c.id), ...(libre != null ? [sinCitacionPorId.get(libre)!] : [])]
      // La tarifa de la extra con que se importó por primera vez (o la de la jornada del TMS, que se fijó al sumar el
      // camión): cambiar el % en Flota rige para lo que viene, no reescribe los costos pasados ni vuelve dudosas las
      // citaciones que se pagaron con la de antes.
      const pct = tarifaCongelada(deEsta) ?? v.pctHoraExtra ?? p.pctHoraExtra
      const datos = analizarCitacion(c, {
        pagasMin: p.pagasMin,
        redondeo: p.redondeoExtra,
        pctHoraExtra: pct,
        esRetiro: v.esRetiro,
        mismoDia: (mismoDia.get(`${fecha}|${c.transport_id}`) ?? []).filter((o) => o.id !== c.id).map((o) => o.name),
        hojas: hs.length,
        bultos: entregas.reduce((s, x) => s + bultosEnteros(x.bulk_picking), 0),
        lineas: ls.length,
      })
      datos.pctHoraExtra = pct
      if (datos.avisos.some((a) => a.nivel === 'dudoso')) resumen.conDudas++

      // Cada citación despachada cuenta una sola vez: es de la jornada del TMS que salió con ella
      // (confirmada, en curso o terminada) o, si no hay, de una jornada 'odoo'. Una del TMS en borrador
      // o cancelada no sale a la calle: la citación pagada se ve igual, como jornada de Odoo.
      const finOdoo = extraDeCitacion(datos, p.pagasMin).finMin
      const llegada = finOdoo != null ? instanteBA(fecha, finOdoo) : null
      if (libre) libres.delete(`${planId}|${v.id}`)
      const delTms = propia?.id ?? libre
      // Un camión que el analista sacó del plan (jornada del TMS cancelada, que guarda su citación para
      // cancelarla al confirmar) pero cuya citación igual se despachó en Odoo: salió y se pagó. Esa misma
      // jornada pasa a ser la de Odoo del día: cuenta una sola vez y ya no queda una citación por cancelar.
      const sacada = delTms == null ? existentes.find((j) => j.origen === 'tms' && j.estado === 'cancelada' && j.odooCitacionId === c.id) : undefined
      const previa = existentes.find((j) => j.origen === 'odoo' && j.odooCitacionId === c.id) ?? sacada
      let jornadaId: number
      if (delTms != null) {
        // Ya la planificó el TMS: lo que se pagó sale de la citación (y se actualiza si Odoo lo
        // corrige), salvo lo que cargó el analista a mano. Se decide sobre la fila actual, en SQL: un
        // PATCH que entra mientras corre la importación no se pierde.
        // El fin: el del chofer o el que cargó el analista mandan. Si no hay, el de la citación (la hora
        // en que se liberó), que se sigue corrigiendo con Odoo mientras sea el que puso la importación
        // (queda anotado en odoo.finImportado; si el chofer o el analista lo cambian, deja de serlo).
        const finSigueOdoo = sql`(not ${jornadas.manuales} ? 'fin' and (${jornadas.finReal} is null or ${jornadas.finReal} = (${jornadas.odoo} ->> 'finImportado')::timestamptz))`
        const finDeOdoo = sql`${llegada?.toISOString() ?? null}::timestamptz`
        // Los peajes de la citación que escribió el mismo TMS al cerrarla (la suma de los gastos de peaje) no son un
        // dato de Odoo: si vuelven a jornadas.peajes, el analista borra el gasto en Costos y el peaje sigue contando.
        // Sólo se toman si en Odoo dicen otra cosa (alguien los corrigió allá).
        const peajesDelTms =
          c.tolls_amount != null &&
          (
            await tx
              .select({ importe: sql<number | null>`(${eventos.datos} -> 'peajes' ->> 'importe')::float8` })
              .from(eventos)
              .where(and(eq(eventos.jornadaId, delTms), eq(eventos.tipo, 'odoo.citacion_cerrada')))
          ).some((x) => x.importe != null && Math.abs(Number(x.importe) - c.tolls_amount!) < 0.01)
        await tx
          .update(jornadas)
          .set({
            odooCitacionId: c.id,
            costoRealServicio: segunOdoo(jornadas.costoRealServicio, 'costoRealServicio', sql`${c.amount_service}::float8`),
            costoRealExtra: segunOdoo(jornadas.costoRealExtra, 'costoRealExtra', sql`${c.amount_extra_hours}::float8`),
            // Los peajes de la citación, salvo los que puso el TMS (ver peajesDelTms) o el analista a mano.
            peajes: peajesDelTms ? jornadas.peajes : segunOdoo(jornadas.peajes, 'peajes', sql`coalesce(${c.tolls_amount}::float8, ${jornadas.peajes})`),
            finReal: sql`case when ${finSigueOdoo} then ${finDeOdoo} else ${jornadas.finReal} end`,
            odoo: sql`${JSON.stringify(datos)}::jsonb || jsonb_build_object('finImportado', case when ${finSigueOdoo} then ${finDeOdoo} end)`,
          })
          .where(eq(jornadas.id, delTms))
        jornadaId = delTms
        resumen.delTms++
        // Si ya se había importado como jornada de Odoo, pasa a ser la del TMS (con sus gastos y lo cargado a mano).
        if (previa) {
          await absorber(tx, previa.id, delTms)
          resumen.absorbidas++
        }
      } else {
        const servicio = c.amount_service ?? 0
        const inicioMin = Math.round((c.hour_citation ?? p.inicioMin / 60) * 60)
        const valores = {
          planId,
          vehiculoId: v.id,
          odooCitacionId: c.id,
          color: v.color ?? COLORES_JORNADA[v.id % COLORES_JORNADA.length],
          inicioMin,
          pagasMin: p.pagasMin,
          finModo: 'deposito' as const,
          capacidadBultos: v.capacidadBultos,
          capacidadKg: v.capacidadKg,
          costoServicio: servicio,
          costoHoraExtra: (servicio * pct) / 100,
          redondeo: p.redondeoExtra,
          costoRegresoOperario: p.costoRegresoOperario,
          habilidades: v.habilidades,
          estado: 'terminada' as const,
          inicioReal: instanteBA(fecha, inicioMin),
          finReal: datos.llegadaPorDefecto || c.hour_arrival == null ? null : instanteBA(fecha, Math.round(c.hour_arrival * 60)),
          costoRealServicio: c.amount_service,
          costoRealExtra: c.amount_extra_hours,
          peajes: c.tolls_amount ?? 0,
          notas: c.observations,
          origen: 'odoo' as const,
        }
        if (previa) {
          // Lo que dice Odoo manda (si lo corrigen, se actualiza), salvo lo que el analista cargó a mano.
          // Se conserva también el regreso ya estimado (lo recalcula estimarRegresos si cambió algo).
          await tx
            .update(jornadas)
            .set({
              ...valores,
              costoRealServicio: segunOdoo(jornadas.costoRealServicio, 'costoRealServicio', sql`${c.amount_service}::float8`),
              costoRealExtra: segunOdoo(jornadas.costoRealExtra, 'costoRealExtra', sql`${c.amount_extra_hours}::float8`),
              peajes: segunOdoo(jornadas.peajes, 'peajes', sql`${c.tolls_amount ?? 0}::float8`),
              finReal: segunOdoo(jornadas.finReal, 'fin', sql`${valores.finReal?.toISOString() ?? null}::timestamptz`),
              notas: segunOdoo(jornadas.notas, 'notas', sql`${valores.notas}::text`),
              odoo: sql`${JSON.stringify(datos)}::jsonb || case when ${jornadas.odoo} ? 'regreso' then jsonb_build_object('regreso', ${jornadas.odoo} -> 'regreso') else '{}'::jsonb end`,
            })
            .where(eq(jornadas.id, previa.id))
          jornadaId = previa.id
          resumen.actualizadas++
        } else {
          const [nueva] = await tx.insert(jornadas).values({ ...valores, odoo: datos }).returning({ id: jornadas.id })
          jornadaId = nueva.id
          resumen.nuevas++
        }
      }

      // ── Hojas de ruta y renglones. Las que ya no son de esta citación (borradas en Odoo o pasadas a
      // otra) dejan de contar sus bultos y remitos.
      const vigentes = hs.map((h) => h.id)
      await tx
        .delete(odooHojasRuta)
        .where(vigentes.length ? and(eq(odooHojasRuta.jornadaId, jornadaId), notInArray(odooHojasRuta.odooId, vigentes)) : eq(odooHojasRuta.jornadaId, jornadaId))
      for (const h of hs) {
        const valoresHoja = {
          jornadaId,
          odooCitacionId: c.id,
          nombre: h.name,
          fecha: h.date?.slice(0, 10) ?? fecha,
          area: h.area,
          estado: h.state,
          ayudantes: h.assistants ?? 0,
          observaciones: h.observations,
        }
        const [hoja] = await tx
          .insert(odooHojasRuta)
          .values({ odooId: h.id, ...valoresHoja })
          .onConflictDoUpdate({ target: odooHojasRuta.odooId, set: valoresHoja })
          .returning({ id: odooHojasRuta.id })
        resumen.hojas++
        const suyas = lineasDe.get(h.id) ?? []
        await borrarLineasQueYaNoEstan(tx, hoja.id, suyas.map((x) => x.id))
        if (!suyas.length) continue
        const filas = suyas.map((x) => ({
          odooId: x.id,
          hojaRutaId: hoja.id,
          vuelta: vuelta(x.in_ruta),
          remitoOdooId: x.tms_stock_picking_id,
          partnerOdooId: x.partner_id,
          direccion: x.direction?.replace(/\s+/g, ' ').trim() || null,
          tipo: x.type_roadmap ?? 'delivery',
          // Enteros, como los remitos (shared/bultos): una caja empezada es una caja.
          bultosDemandados: bultosEnteros(x.bulk_defendant),
          bultosPickeados: bultosEnteros(x.bulk_picking),
          cancelada: Boolean(x.is_canceled),
        }))
        await tx
          .insert(odooHojasRutaLineas)
          .values(filas)
          .onConflictDoUpdate({
            target: odooHojasRutaLineas.odooId,
            set: {
              hojaRutaId: sql`excluded.hoja_ruta_id`,
              vuelta: sql`excluded.vuelta`,
              remitoOdooId: sql`excluded.remito_odoo_id`,
              partnerOdooId: sql`excluded.partner_odoo_id`,
              direccion: sql`excluded.direccion`,
              tipo: sql`excluded.tipo`,
              bultosDemandados: sql`excluded.bultos_demandados`,
              bultosPickeados: sql`excluded.bultos_pickeados`,
              cancelada: sql`excluded.cancelada`,
            },
          })
        resumen.lineas += filas.length
      }
    }
  })
  resumen.ms = Date.now() - t0
  return resumen
}

/**
 * La tarifa de la extra (% del servicio) ya fijada para una citación: la que quedó al importarla la primera vez o, si se
 * importó antes de que se guardara, la que dicen el servicio y la hora extra de su jornada (la del TMS se fijó al sumar
 * el camión al plan). null = es nueva: se toma la de hoy (la del vehículo o la general) y queda ésa.
 */
export function tarifaCongelada(filas: { origen: string; odoo: DatosCitacionOdoo | null; costoServicio: number; costoHoraExtra: number }[]): number | null {
  const guardada = filas.find((j) => j.odoo?.pctHoraExtra != null)?.odoo?.pctHoraExtra
  if (guardada != null) return guardada
  const conTarifa = [...filas].sort((a, b) => (a.origen === 'tms' ? -1 : 0) - (b.origen === 'tms' ? -1 : 0)).find((j) => j.costoServicio > 0 && j.costoHoraExtra > 0)
  return conTarifa ? Math.round((conTarifa.costoHoraExtra / conTarifa.costoServicio) * 10_000) / 100 : null
}

/**
 * La jornada 'odoo' de una citación que en realidad salió con una jornada del TMS: le pasa sus gastos,
 * lo que el analista cargó a mano (si la del TMS no lo tiene) y su bitácora, y se borra.
 */
async function absorber(tx: Executor, desde: number, hacia: number) {
  await tx.update(gastos).set({ jornadaId: hacia }).where(eq(gastos.jornadaId, desde))
  await tx.update(eventos).set({ jornadaId: hacia }).where(eq(eventos.jornadaId, desde))
  const deLaOtra = (columna: string, campo: CampoManual) =>
    sql.raw(`case when d.manuales ? '${campo}' and not h.manuales ? '${campo}' then d.${columna} else h.${columna} end`)
  await tx.execute(sql`
    update ${jornadas} as h set
      costo_real_servicio = ${deLaOtra('costo_real_servicio', 'costoRealServicio')},
      costo_real_extra = ${deLaOtra('costo_real_extra', 'costoRealExtra')},
      peajes = ${deLaOtra('peajes', 'peajes')},
      fin_real = ${deLaOtra('fin_real', 'fin')},
      notas = ${deLaOtra('notas', 'notas')},
      manuales = (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from jsonb_array_elements_text(h.manuales || d.manuales) as x)
    from ${jornadas} as d
    where h.id = ${hacia} and d.id = ${desde}`)
  await tx.delete(jornadas).where(eq(jornadas.id, desde))
}

/**
 * Un campo que viene de la citación: lo que diga Odoo, salvo que el analista lo haya cargado a mano
 * (jornadas.manuales). Se resuelve sobre la fila actual, no sobre lo que se leyó antes.
 */
function segunOdoo(columna: AnyPgColumn, campo: CampoManual, deOdoo: SQL): SQL {
  return sql`case when ${jornadas.manuales} ? ${campo} then ${columna} else ${deOdoo} end`
}

async function borrarLineasQueYaNoEstan(tx: Executor, hojaId: number, vigentes: number[]) {
  await tx
    .delete(odooHojasRutaLineas)
    .where(vigentes.length ? and(eq(odooHojasRutaLineas.hojaRutaId, hojaId), notInArray(odooHojasRutaLineas.odooId, vigentes)) : eq(odooHojasRutaLineas.hojaRutaId, hojaId))
}
