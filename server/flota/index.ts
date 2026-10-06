/**
 * Flota: los transportistas que reparten y sus vehículos. Vienen de Odoo (sincronización), pero la
 * capacidad, los costos, las habilidades, el color y si está activo o es un retiro se editan acá y
 * la sincronización no los pisa (ver `manuales` en vehiculos/transportistas).
 *
 *   GET   /api/flota                       transportistas con sus vehículos y la historia resumida
 *   GET   /api/flota/habilidades           cuántos vehículos que reparten tienen cada habilidad (para Destinos)
 *   GET   /api/flota/vehiculos/:id         la historia de un vehículo (jornadas, extra, costo por bulto)
 *   PATCH /api/flota/vehiculos/:id         capacidad, costos, habilidades, color, activo, retiro
 *   PATCH /api/flota/transportistas/:id    contacto, notas, activo, reparte (teléfono y reparte no los pisa Odoo)
 */
import { asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import { z } from 'zod'
import { requiereRol, requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import { destinos, eventos, jornadas, planes, transportistas, vehiculos } from '../db/schema'
import { leerParametros } from '../parametros'
import { COLORES_JORNADA } from '../odoo/sincronizar'
import { codigoRequisito, habilidadesDeducidas, habilidadesVehiculo, nombreRequisito, requisitoSinEfecto } from '../../shared/requisitos'
import { fechaBA } from '../../shared/tiempo'
import { sumarDias, type FilaCosto } from '../../shared/costos'
import { filasDeCostos } from '../costos/consultas'
import { totalizar } from '../costos/modelo'

type FilaVehiculo = typeof vehiculos.$inferSelect

/** Un vehículo que sale a repartir (los inactivos y los retiros no se rutean). */
const reparte = (v: FilaVehiculo) => v.activo && !v.esRetiro

export type RequisitoSinEfecto = { codigo: string; nombre: string; destinos: number; motivo: 'no_excluye' | 'nadie_cumple' }

/**
 * Los requisitos de los destinos que no cambian nada con la flota de hoy: un "No …" que ningún vehículo
 * que reparte tiene (no deja afuera a nadie) o uno que ninguno cumple (esas paradas no las puede hacer
 * nadie). Flota los muestra para que se cargue lo que falta.
 */
export function requisitosSinEfecto(vs: FilaVehiculo[], requisitosDestinos: string[][]): RequisitoSinEfecto[] {
  const flota = vs.filter(reparte).map((v) => habilidadesVehiculo(v))
  const porCodigo = new Map<string, number>()
  for (const r of requisitosDestinos) for (const codigo of new Set(r)) porCodigo.set(codigo, (porCodigo.get(codigo) ?? 0) + 1)
  return [...porCodigo]
    .map(([codigo, destinos]) => ({ codigo, nombre: nombreRequisito(codigo), destinos, motivo: requisitoSinEfecto(codigo, flota) }))
    .filter((x): x is RequisitoSinEfecto => x.motivo != null)
    .sort((a, b) => b.destinos - a.destinos || a.codigo.localeCompare(b.codigo))
}

/**
 * Lo que facturó cada transportista en el período, con el mismo criterio que Costos (a quién se le paga: la empresa de
 * la citación, que puede no ser la dueña del vehículo; sin los retiros, como el ranking). Así el encabezado de Flota y
 * "Quién cuesta cuánto" dicen lo mismo, y se aclara cuando un vehículo de uno lo facturó otro.
 */
export type Facturado = {
  jornadas: number
  total: number
  /** De esas, las que hizo con vehículos de otro transportista. */
  conVehiculosDeOtros: number
  /** Jornadas de sus vehículos que facturó otro (por quién). */
  facturoOtro: { nombre: string; jornadas: number }[]
}

export function facturadoPorTransportista(filas: FilaCosto[], vs: Pick<FilaVehiculo, 'id' | 'transportistaId'>[]): Map<number, Facturado> {
  const duenoDe = new Map(vs.map((v) => [v.id, v.transportistaId]))
  const r = new Map<number, Facturado>()
  const de = (id: number) => r.get(id) ?? r.set(id, { jornadas: 0, total: 0, conVehiculosDeOtros: 0, facturoOtro: [] }).get(id)!
  for (const f of filas) {
    if (f.esRetiro) continue
    const cobra = f.transportistaId
    const dueno = duenoDe.get(f.vehiculoId) ?? null
    if (cobra != null) {
      const x = de(cobra)
      x.jornadas++
      x.total += f.total
      if (dueno != null && dueno !== cobra) x.conVehiculosDeOtros++
    }
    if (dueno != null && cobra !== dueno) {
      const lista = de(dueno).facturoOtro
      const otro = lista.find((o) => o.nombre === f.transportista)
      if (otro) otro.jornadas++
      else lista.push({ nombre: f.transportista, jornadas: 1 })
    }
  }
  return r
}

/** Habilidades que se sugieren aunque nadie las haya usado todavía. */
export const HABILIDADES_SUGERIDAS = ['entra_caba', 'once', 'semi', 'hidrogrua', 'rampa', 'autoelevador', 'refrigerado']

/** "Entra a CABA" → "entra_caba": el mismo código que los requisitos de un destino. */
export function slugHabilidad(s: string): string {
  return codigoRequisito(s)
}

export type HistoriaVehiculo = {
  jornadas: number
  ultima: string | null
  extraPromedioMin: number | null
  conExtra: number
  costoPorBulto: number | null
  bultosPromedio: number | null
  costoPromedio: number | null
  /** % de jornadas en que llegó a la citación a horario (sólo las del TMS con hora real de inicio). */
  puntualidad: number | null
  /** Lo último que se pagó de servicio según Odoo (para sugerir el costo propio). */
  ultimoServicio: { importe: number; fecha: string; citacion: string | null } | null
}

function historia(filas: FilaCosto[], puntuales: { a: number; n: number } | undefined): HistoriaVehiculo {
  const t = totalizar(filas)
  const conServicio = filas.filter((f) => f.servicioFuente === 'real' && f.servicio > 0).sort((a, b) => b.fecha.localeCompare(a.fecha))[0]
  const conFin = filas.filter((f) => f.finMin != null || f.extraMin > 0)
  return {
    jornadas: t.jornadas,
    ultima: filas.length ? filas.map((f) => f.fecha).sort().at(-1)! : null,
    extraPromedioMin: conFin.length ? conFin.reduce((s, f) => s + f.extraMin, 0) / conFin.length : null,
    conExtra: t.jornadasConExtra,
    costoPorBulto: t.costoPorBulto,
    bultosPromedio: t.jornadas ? t.bultos / t.jornadas : null,
    costoPromedio: t.jornadas ? t.total / t.jornadas : null,
    puntualidad: puntuales && puntuales.n ? puntuales.a / puntuales.n : null,
    ultimoServicio: conServicio ? { importe: conServicio.servicio, fecha: conServicio.fecha, citacion: conServicio.citacion } : null,
  }
}

/** Llegó a la citación (inicio real ≤ citación + 10 min), por vehículo. Sólo jornadas del TMS. */
async function puntualidad(ctx: Contexto, desde: string): Promise<Map<number, { a: number; n: number }>> {
  const filas = await ctx.database.db
    .select({
      vehiculoId: jornadas.vehiculoId,
      a: sql<number>`count(*) filter (where ${jornadas.inicioReal} <= (${planes.fecha}::timestamp + make_interval(mins => ${jornadas.inicioMin} + 10)) at time zone 'America/Argentina/Buenos_Aires')::int`,
      n: sql<number>`count(*)::int`,
    })
    .from(jornadas)
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .where(sql`${jornadas.origen} = 'tms' and ${jornadas.inicioReal} is not null and ${planes.fecha} >= ${desde}`)
    .groupBy(jornadas.vehiculoId)
  return new Map(filas.map((f) => [f.vehiculoId, { a: f.a, n: f.n }]))
}

const esquemaVehiculo = z
  .object({
    nombre: z.string().trim().min(1).max(120),
    tipo: z.string().trim().max(60).nullable(),
    capacidadBultos: z.number().int().min(1).max(10_000).nullable(),
    capacidadKg: z.number().int().min(1).max(100_000).nullable(),
    costoServicio: z.number().min(0).max(1e9).nullable(),
    pctHoraExtra: z.number().min(0).max(100).nullable(),
    habilidades: z.array(z.string().max(60)).max(20),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
    activo: z.boolean(),
    esRetiro: z.boolean(),
  })
  .partial()

const esquemaTransportista = z
  .object({
    telefono: z.string().trim().max(60).nullable(),
    email: z.string().trim().max(120).nullable(),
    notas: z.string().max(2000).nullable(),
    activo: z.boolean(),
    reparte: z.boolean(),
  })
  .partial()

export function registrarFlota(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.get('/api/flota', requiereUsuario, async (c) => {
    const todos = c.req.query('todos') === '1'
    const hoy = fechaBA()
    const desde = sumarDias(hoy, -365)
    const vs = await db.select().from(vehiculos).orderBy(asc(vehiculos.nombre))
    const conVehiculos = [...new Set(vs.map((v) => v.transportistaId).filter((x): x is number => x != null))]
    const ts = await db
      .select()
      .from(transportistas)
      .where(todos ? undefined : or(eq(transportistas.reparte, true), conVehiculos.length ? inArray(transportistas.id, conVehiculos) : sql`false`))
      .orderBy(asc(transportistas.nombre))
    const filas = await filasDeCostos(db, { desde, hasta: hoy, retiros: true })
    const porVehiculo = new Map<number, FilaCosto[]>()
    for (const f of filas) porVehiculo.set(f.vehiculoId, [...(porVehiculo.get(f.vehiculoId) ?? []), f])
    const punt = await puntualidad(ctx, desde)
    const p = await leerParametros(db)
    const facturado = facturadoPorTransportista(filas, vs)
    const conHistoria = vs.map((v, i) => ({
      ...v,
      // Las que se deducen del tipo o del nombre ("Semi"): cuentan aunque no estén cargadas (no se guardan).
      habilidadesDeducidas: habilidadesDeducidas(v).filter((h) => !v.habilidades.includes(h)),
      colorSugerido: v.color ?? COLORES_JORNADA[v.id % COLORES_JORNADA.length] ?? COLORES_JORNADA[i % COLORES_JORNADA.length],
      historia: historia(porVehiculo.get(v.id) ?? [], punt.get(v.id)),
    }))
    const deDestinos = await db.select({ r: destinos.requiere }).from(destinos).where(isNotNull(destinos.requiere))
    // Lo que piden los destinos, como habilidad del vehículo ("No entra semi" → semi).
    const habilidades = [...new Set([...HABILIDADES_SUGERIDAS, ...vs.flatMap((v) => v.habilidades), ...deDestinos.flatMap((d) => d.r.map((r) => r.replace(/^no_/, '')))])].sort()
    return c.json({
      transportistas: ts.map((t) => ({ ...t, vehiculos: conHistoria.filter((v) => v.transportistaId === t.id), facturado: facturado.get(t.id) ?? null })),
      sinTransportista: conHistoria.filter((v) => v.transportistaId == null),
      generales: { costoServicio: p.costoServicio, pctHoraExtra: p.pctHoraExtra, capacidadBultos: p.capacidadBultos },
      habilidades,
      requisitosSinEfecto: requisitosSinEfecto(vs, deDestinos.map((d) => d.r)),
      colores: COLORES_JORNADA,
    })
  })

  app.get('/api/flota/habilidades', requiereUsuario, async (c) => {
    const vs = await db.select().from(vehiculos)
    const cuantos: Record<string, number> = {}
    for (const h of vs.filter(reparte).flatMap((v) => habilidadesVehiculo(v))) cuantos[h] = (cuantos[h] ?? 0) + 1
    return c.json({ vehiculos: vs.filter(reparte).length, habilidades: cuantos })
  })

  app.get('/api/flota/vehiculos/:id', requiereUsuario, async (c) => {
    const id = Number(c.req.param('id'))
    const [v] = await db.select().from(vehiculos).where(eq(vehiculos.id, id))
    if (!v) return c.json({ error: 'No existe ese vehículo' }, 404)
    const hoy = fechaBA()
    const desde = c.req.query('desde') ?? sumarDias(hoy, -365)
    const filas = await filasDeCostos(db, { desde, hasta: hoy, retiros: true, vehiculoId: id })
    const punt = await puntualidad(ctx, desde)
    return c.json({ vehiculo: v, historia: historia(filas, punt.get(id)), totales: totalizar(filas), jornadas: filas.reverse() })
  })

  app.patch('/api/flota/vehiculos/:id', requiereRol('analista'), async (c) => {
    const id = Number(c.req.param('id'))
    const body = esquemaVehiculo.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Datos inválidos', detalle: body.error.issues }, 400)
    const [v] = await db.select().from(vehiculos).where(eq(vehiculos.id, id))
    if (!v) return c.json({ error: 'No existe ese vehículo' }, 404)
    const cambios: Partial<typeof vehiculos.$inferInsert> = { ...body.data }
    if (body.data.habilidades) cambios.habilidades = [...new Set(body.data.habilidades.map(slugHabilidad).filter(Boolean))]
    // Lo que viene de Odoo y se cambió a mano: que la sincronización no lo pise. Volver a guardar lo
    // mismo (la pantalla manda el tipo siempre) no lo marca.
    const manuales = new Set(v.manuales)
    for (const k of ['nombre', 'tipo', 'activo', 'esRetiro'] as const) if (body.data[k] !== undefined && (body.data[k] ?? null) !== (v[k] ?? null)) manuales.add(k)
    cambios.manuales = [...manuales]
    const [nuevo] = await db.update(vehiculos).set(cambios).where(eq(vehiculos.id, id)).returning()
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'vehiculo.editado', entidad: 'vehiculo', entidadId: String(id), datos: body.data })
    return c.json(nuevo)
  })

  app.patch('/api/flota/transportistas/:id', requiereRol('analista'), async (c) => {
    const id = Number(c.req.param('id'))
    const body = esquemaTransportista.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Datos inválidos', detalle: body.error.issues }, 400)
    const [t] = await db.select().from(transportistas).where(eq(transportistas.id, id))
    if (!t) return c.json({ error: 'No existe ese transportista' }, 404)
    // Lo que viene de Odoo y se cambió a mano (el teléfono, si reparte): que la sincronización no lo pise.
    const manuales = new Set(t.manuales)
    for (const k of ['telefono', 'reparte'] as const) if (body.data[k] !== undefined && (body.data[k] ?? null) !== (t[k] ?? null)) manuales.add(k)
    const [nuevo] = await db
      .update(transportistas)
      .set({ ...body.data, manuales: [...manuales] })
      .where(eq(transportistas.id, id))
      .returning()
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'transportista.editado', entidad: 'transportista', entidadId: String(id), datos: body.data })
    return c.json(nuevo)
  })
}
