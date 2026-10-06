/**
 * Costos: cuánto cuesta cada jornada, transporte, día y bulto, y cuánto se ahorra.
 *
 *   GET    /api/costos?desde&hasta&areas=pg,gc&retiros=1&por=semana   tablero (todo en una llamada)
 *   GET    /api/costos/exportar?…&formato=xlsx|csv                    la planilla
 *   GET    /api/costos/jornadas/:id                                   el detalle de una jornada
 *   PATCH  /api/costos/jornadas/:id                                   lo que se pagó de verdad (analista)
 *   POST   /api/costos/jornadas/:id/gastos  · DELETE /api/costos/gastos/:id
 *   GET    /api/costos/historia · POST /api/costos/historia/regresos
 *
 * La historia de Odoo se importa después de cada sincronización (importarHistoria, llamada desde
 * sincronizarYUbicar) y el regreso al depósito de cada jornada histórica se estima en segundo plano.
 */
import { and, asc, count, eq, inArray, max, min, sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import { z } from 'zod'
import { requiereRol, requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import { destinos, eventos, gastos, jornadas, odooHojasRuta, odooHojasRutaLineas, paradas, pedidos, planes, vehiculos } from '../db/schema'
import { leerParametros } from '../parametros'
import { ultimaLectura } from '../odoo/sincronizar'
import { enSegundoPlano, seEstaCerrando, unaPorBase } from '../trabajos'
import { deHhmm, fechaBA, hhmm, instanteBA } from '../../shared/tiempo'
import { AREAS, rangoTemporada, type Agrupacion, type Area, type FilaCosto, type Grupo, type ResumenCostos } from '../../shared/costos'
import { filasDeCostos, type FiltroCostos } from './consultas'
import { csv, libroXlsx, type Columna, type Hoja } from './excel'
import { importarHistoriaOdoo, type ResumenHistoria } from './importar'
import { cambiosManuales } from './manuales'
import { agrupar, DIAS_MAX_SERIE, serieDiaria, totalizar } from './modelo'
import { depositoPrincipal, estimarRegresos } from './regreso'

const fechaIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const AGRUPACIONES = ['dia', 'semana', 'mes', 'transportista', 'vehiculo', 'area'] as const

const esquemaFiltro = z.object({
  desde: fechaIso.optional(),
  hasta: fechaIso.optional(),
  areas: z.string().optional(),
  retiros: z.enum(['0', '1']).optional(),
  por: z.enum(AGRUPACIONES).optional(),
  vehiculo: z.coerce.number().int().positive().optional(),
  transportista: z.coerce.number().int().positive().optional(),
})

function leerFiltro(q: Record<string, string>): (FiltroCostos & { por?: Agrupacion }) | { error: string } {
  const r = esquemaFiltro.safeParse(q)
  if (!r.success) return { error: 'Rango o filtros inválidos.' }
  const [dDic, hDic] = rangoTemporada('dic', fechaBA())
  const desde = r.data.desde ?? dDic
  const hasta = r.data.hasta ?? hDic
  if (hasta < desde) return { error: 'La fecha "hasta" es anterior a "desde".' }
  // La curva tiene un punto por día: un período más largo no se recorta sin avisar, se pide achicarlo.
  if (diasEntre(desde, hasta) + 1 > DIAS_MAX_SERIE) return { error: `El período puede ser de hasta ${DIAS_MAX_SERIE} días (3 años): achicalo.` }
  const areas = (r.data.areas ?? '').split(',').filter((a): a is Area => a in AREAS)
  return { desde, hasta, areas, retiros: r.data.retiros === '1', por: r.data.por, vehiculoId: r.data.vehiculo, transportistaId: r.data.transportista }
}

function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000)
}

export async function resumenCostos(ctx: Contexto, f: FiltroCostos & { por?: Agrupacion }): Promise<ResumenCostos> {
  const db = ctx.database.db
  const p = await leerParametros(db)
  const filas = await filasDeCostos(db, f)
  const retirosExcluidos = { jornadas: 0, bultos: 0, total: 0 }
  if (!f.retiros) {
    const conRetiros = await filasDeCostos(db, { ...f, retiros: true })
    for (const r of conRetiros.filter((x) => x.esRetiro)) {
      retirosExcluidos.jornadas++
      retirosExcluidos.bultos += r.bultos
      retirosExcluidos.total += r.total
    }
  }
  return {
    desde: f.desde,
    hasta: f.hasta,
    filtros: { areas: f.areas ?? [], retiros: !!f.retiros },
    totales: totalizar(filas),
    serie: serieDiaria(filas, f.desde, f.hasta),
    porTransportista: agrupar(filas, 'transportista'),
    porVehiculo: agrupar(filas, 'vehiculo'),
    porArea: agrupar(filas, 'area'),
    grupos: f.por ? agrupar(filas, f.por) : undefined,
    jornadas: filas,
    retirosExcluidos,
    parametros: { pagasMin: p.pagasMin, pctHoraExtra: p.pctHoraExtra, costoServicio: p.costoServicio },
  }
}

// ───────────────────────────── Historia de Odoo ─────────────────────────────

/** Una importación a la vez por base (la real y la de la demo, cada una la suya). */
const importando = new WeakMap<object, Promise<ResumenHistoria | null>>()

/**
 * Después de cada sincronización: importa las citaciones despachadas de la última lectura de Odoo y
 * estima en segundo plano el regreso al depósito de las nuevas.
 */
export function importarHistoria(ctx: Contexto): Promise<ResumenHistoria | null> {
  return unaPorBase(importando, ctx.database, async () => {
    const lectura = ultimaLectura.get(ctx.odoo) ?? (ctx.odoo.modo === 'apagado' ? null : await ctx.odoo.leer())
    if (!lectura || !lectura.citaciones.length) return null
    const r = await importarHistoriaOdoo(ctx.database.db, lectura, await leerParametros(ctx.database.db))
    if (r.nuevas || r.quitadas) ctx.log.info(`Costos: ${r.nuevas} citación(es) nueva(s) de Odoo, ${r.actualizadas} actualizada(s), ${r.conDudas} con datos dudosos (${r.ms} ms)`)
    ctx.bus.publicar({ canal: 'costos', tipo: 'historia-importada', datos: r })
    enSegundoPlano(
      ctx,
      'Costos: estimando regresos',
      estimarRegresos(ctx).then((n) => n && ctx.bus.publicar({ canal: 'costos', tipo: 'regresos-estimados', datos: { jornadas: n } })),
    )
    return r
  })
}

// ───────────────────────────── Planilla ─────────────────────────────

const h = (min: number | null | undefined) => (min == null ? null : Math.round((min / 60) * 100) / 100)

const COLUMNAS_JORNADA: Columna<FilaCosto>[] = [
  { titulo: 'Fecha', tipo: 'fecha', ancho: 11, valor: (f) => f.fecha },
  { titulo: 'Citación', tipo: 'texto', ancho: 11, valor: (f) => f.citacion ?? '' },
  { titulo: 'Origen', tipo: 'texto', ancho: 8, valor: (f) => (f.origen === 'odoo' ? 'Odoo' : 'TMS') },
  { titulo: 'Área', tipo: 'texto', ancho: 16, valor: (f) => AREAS[f.area] },
  { titulo: 'Transportista', tipo: 'texto', ancho: 18, valor: (f) => f.transportista },
  { titulo: 'Vehículo', tipo: 'texto', ancho: 20, valor: (f) => f.vehiculo },
  { titulo: 'Patente', tipo: 'texto', ancho: 10, valor: (f) => f.patente ?? '' },
  { titulo: 'Citado', tipo: 'hora', ancho: 8, valor: (f) => f.inicioMin },
  { titulo: 'Fin', tipo: 'hora', ancho: 8, valor: (f) => f.finMin },
  { titulo: 'Horas pagas', tipo: 'numero', ancho: 9, valor: (f) => h(f.pagasMin + f.extraPagaMin) },
  { titulo: 'Extra trabajada (h)', tipo: 'numero', ancho: 9, valor: (f) => h(f.extraMin) },
  { titulo: 'Extra pagada (h)', tipo: 'numero', ancho: 9, valor: (f) => h(f.extraPagaMin) },
  { titulo: 'Servicio', tipo: 'pesos', ancho: 13, valor: (f) => f.servicio },
  { titulo: 'Extra', tipo: 'pesos', ancho: 12, valor: (f) => f.extra },
  { titulo: 'Extra: dato', tipo: 'texto', ancho: 10, valor: (f) => f.extraFuente },
  { titulo: 'Peajes', tipo: 'pesos', ancho: 10, valor: (f) => f.peajes },
  { titulo: 'Otros gastos', tipo: 'pesos', ancho: 11, valor: (f) => f.otros },
  { titulo: 'Uber operario', tipo: 'pesos', ancho: 11, valor: (f) => f.regresoOperario },
  { titulo: 'Total', tipo: 'pesos', ancho: 13, valor: (f) => f.total },
  { titulo: 'Bultos', tipo: 'numero', ancho: 9, valor: (f) => f.bultos },
  { titulo: 'Bultos demandados', tipo: 'numero', ancho: 10, valor: (f) => f.bultosDemandados },
  { titulo: 'Destinos', tipo: 'entero', ancho: 9, valor: (f) => f.paradas },
  { titulo: 'Remitos', tipo: 'entero', ancho: 9, valor: (f) => f.remitos },
  { titulo: 'Vueltas', tipo: 'entero', ancho: 8, valor: (f) => f.vueltas },
  { titulo: '$ por bulto', tipo: 'pesos', ancho: 11, valor: (f) => (f.bultos > 0 ? f.total / f.bultos : null) },
  { titulo: '$ por destino', tipo: 'pesos', ancho: 11, valor: (f) => (f.paradas > 0 ? f.total / f.paradas : null) },
  { titulo: '$ por remito', tipo: 'pesos', ancho: 11, valor: (f) => (f.remitos > 0 ? f.total / f.remitos : null) },
  { titulo: 'Facturado', tipo: 'pesos', ancho: 13, valor: (f) => f.importe },
  { titulo: 'Remitos con facturado', tipo: 'entero', ancho: 9, valor: (f) => (f.importe ? f.remitosConImporte : null) },
  { titulo: '% logístico', tipo: 'pct', ancho: 9, valor: (f) => f.pctLogistico },
  { titulo: 'Regreso (min)', tipo: 'entero', ancho: 9, valor: (f) => f.regreso?.min ?? null },
  { titulo: 'Regreso', tipo: 'texto', ancho: 14, valor: (f) => (f.regreso ? `${f.regreso.pagado ? 'pagado' : 'no pagado'} (${f.regreso.fuente})` : (f.regresoSinDato ?? '')) },
  { titulo: 'Extra evitable/evitada', tipo: 'pesos', ancho: 12, valor: (f) => (f.regreso ? f.ahorro.extra : null) },
  { titulo: 'Plan: costo', tipo: 'pesos', ancho: 12, valor: (f) => f.plan?.costo ?? null },
  { titulo: 'Desvío costo', tipo: 'pesos', ancho: 12, valor: (f) => f.desvio?.costo ?? null },
  { titulo: 'Avisos', tipo: 'texto', ancho: 60, valor: (f) => f.avisos.map((a) => a.texto).join(' · ') },
]

/**
 * Las columnas de las hojas por grupo. La primera es el grupo: por día, la fecha (una fecha de verdad en el Excel, que
 * se ordena y se filtra como tal); por semana, el lunes; en las demás, el nombre.
 */
export const COLUMNAS_GRUPO = (titulo: string, porFecha = false): Columna<Grupo>[] => [
  porFecha ? { titulo, tipo: 'fecha', ancho: 12, valor: (g) => g.desde ?? g.clave } : { titulo, tipo: 'texto', ancho: 26, valor: (g) => g.nombre },
  { titulo: 'Jornadas', tipo: 'entero', ancho: 9, valor: (g) => g.jornadas },
  { titulo: 'Servicio', tipo: 'pesos', ancho: 13, valor: (g) => g.servicio },
  { titulo: 'Extra', tipo: 'pesos', ancho: 12, valor: (g) => g.extra },
  { titulo: 'Extra estimada', tipo: 'pesos', ancho: 12, valor: (g) => g.extraEstimada },
  { titulo: 'Peajes', tipo: 'pesos', ancho: 10, valor: (g) => g.peajes },
  { titulo: 'Otros', tipo: 'pesos', ancho: 10, valor: (g) => g.otros + g.regresoOperario },
  { titulo: 'Total', tipo: 'pesos', ancho: 14, valor: (g) => g.total },
  { titulo: 'Horas pagas', tipo: 'numero', ancho: 9, valor: (g) => h(g.horasPagasMin) },
  { titulo: 'Extra pagada (h)', tipo: 'numero', ancho: 9, valor: (g) => h(g.extraPagaMin) },
  { titulo: 'Jornadas con extra', tipo: 'entero', ancho: 9, valor: (g) => g.jornadasConExtra },
  { titulo: 'Bultos', tipo: 'numero', ancho: 10, valor: (g) => g.bultos },
  { titulo: 'Destinos', tipo: 'entero', ancho: 9, valor: (g) => g.paradas },
  { titulo: 'Remitos', tipo: 'entero', ancho: 9, valor: (g) => g.remitos },
  { titulo: '$ por bulto', tipo: 'pesos', ancho: 11, valor: (g) => g.costoPorBulto },
  { titulo: '$ por destino', tipo: 'pesos', ancho: 11, valor: (g) => g.costoPorParada },
  { titulo: '$ por remito', tipo: 'pesos', ancho: 11, valor: (g) => g.costoPorRemito },
  { titulo: '% logístico', tipo: 'pct', ancho: 9, valor: (g) => g.pctLogistico },
  { titulo: 'Bultos por hora paga', tipo: 'numero', ancho: 9, valor: (g) => g.bultosPorHora },
  { titulo: 'Regreso pagado (h)', tipo: 'numero', ancho: 9, valor: (g) => h(g.regreso.pagadoMin) },
  { titulo: 'Extra evitable', tipo: 'pesos', ancho: 12, valor: (g) => g.regreso.extraEvitable },
  { titulo: 'Regreso ahorrado (h)', tipo: 'numero', ancho: 9, valor: (g) => h(g.regreso.ahorradoMin) },
  { titulo: 'Extra evitada', tipo: 'pesos', ancho: 12, valor: (g) => g.regreso.extraEvitada },
]

// ───────────────────────────── Rutas ─────────────────────────────

export function registrarCostos(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.get('/api/costos', requiereUsuario, async (c) => {
    const f = leerFiltro(c.req.query())
    if ('error' in f) return c.json({ error: f.error }, 400)
    return c.json(await resumenCostos(ctx, f))
  })

  app.get('/api/costos/exportar', requiereUsuario, async (c) => {
    const f = leerFiltro(c.req.query())
    if ('error' in f) return c.json({ error: f.error }, 400)
    const r = await resumenCostos(ctx, f)
    const nombre = `costos-${f.desde}-a-${f.hasta}`
    if (c.req.query('formato') === 'csv') {
      return c.body(csv({ nombre: 'Jornadas', columnas: COLUMNAS_JORNADA, filas: r.jornadas }), 200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${nombre}.csv"`,
      })
    }
    const hojas: Hoja<any>[] = [
      { nombre: 'Jornadas', columnas: COLUMNAS_JORNADA, filas: r.jornadas },
      { nombre: 'Por día', columnas: COLUMNAS_GRUPO('Día', true), filas: agrupar(r.jornadas, 'dia') },
      { nombre: 'Por semana', columnas: COLUMNAS_GRUPO('Semana (lunes)', true), filas: agrupar(r.jornadas, 'semana') },
      { nombre: 'Por transportista', columnas: COLUMNAS_GRUPO('Transportista'), filas: r.porTransportista },
      { nombre: 'Por vehículo', columnas: COLUMNAS_GRUPO('Vehículo'), filas: r.porVehiculo },
      { nombre: 'Por área', columnas: COLUMNAS_GRUPO('Área'), filas: r.porArea },
    ]
    return c.body(new Uint8Array(libroXlsx(hojas)), 200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${nombre}.xlsx"`,
    })
  })

  app.get('/api/costos/jornadas/:id', requiereUsuario, async (c) => {
    const id = Number(c.req.param('id'))
    const [j] = await db.select({ j: jornadas, fecha: planes.fecha }).from(jornadas).innerJoin(planes, eq(planes.id, jornadas.planId)).where(eq(jornadas.id, id))
    if (!j) return c.json({ error: 'No existe esa jornada' }, 404)
    const [fila] = await filasDeCostos(db, { desde: j.fecha, hasta: j.fecha, retiros: true, jornadaId: id })
    const hojas = await db.select().from(odooHojasRuta).where(eq(odooHojasRuta.jornadaId, id)).orderBy(asc(odooHojasRuta.id))
    const lineas = hojas.length
      ? await db
          .select({ l: odooHojasRutaLineas, remito: pedidos.nombre, cliente: pedidos.clienteNombre, importe: pedidos.importe })
          .from(odooHojasRutaLineas)
          .leftJoin(pedidos, eq(pedidos.odooId, odooHojasRutaLineas.remitoOdooId))
          .where(inArray(odooHojasRutaLineas.hojaRutaId, hojas.map((x) => x.id)))
          .orderBy(asc(odooHojasRutaLineas.vuelta), asc(odooHojasRutaLineas.id))
      : []
    const ps = await db
      .select({ p: paradas, destino: { nombre: destinos.nombre, direccion: destinos.direccion, lat: destinos.lat, lng: destinos.lng } })
      .from(paradas)
      .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
      .where(eq(paradas.jornadaId, id))
      .orderBy(asc(paradas.vuelta), asc(paradas.orden))
    const remitos = ps.length
      ? await db
          .select({ paradaId: pedidos.paradaId, nombre: pedidos.nombre, bultos: pedidos.bultos, importe: pedidos.importe, cliente: pedidos.clienteNombre })
          .from(pedidos)
          .where(inArray(pedidos.paradaId, ps.map((x) => x.p.id)))
      : []
    const gs = await db.select().from(gastos).where(eq(gastos.jornadaId, id)).orderBy(asc(gastos.creado))
    const deposito = await depositoPrincipal(db)
    const { finReal, manuales } = j.j
    // El fin viene de Odoo si es el de la citación: en las de Odoo, salvo que lo haya cargado el analista;
    // en las del TMS, mientras sea el que puso la importación (no el del chofer).
    const finDeOdoo =
      finReal != null &&
      !manuales.includes('fin') &&
      (j.j.origen === 'odoo' || (j.j.odoo?.finImportado != null && Date.parse(j.j.odoo.finImportado) === finReal.getTime()))
    return c.json({
      fila: fila ?? null,
      odoo: j.j.odoo,
      notas: j.j.notas,
      manuales,
      // Lo que está guardado (de Odoo o del analista), no lo calculado: es con lo que arranca "Lo que se
      // pagó de verdad", así no se manda como cargado a mano algo que la pantalla sólo mostraba.
      cargado: {
        servicio: j.j.costoRealServicio,
        extra: j.j.costoRealExtra,
        fin: finReal ? hhmm(Math.round((finReal.getTime() - instanteBA(j.fecha, 0).getTime()) / 60_000)) : null,
        finDeOdoo,
      },
      finModo: j.j.finModo,
      hojas: hojas.map((hj) => ({ ...hj, lineas: lineas.filter((x) => x.l.hojaRutaId === hj.id).map((x) => ({ ...x.l, remito: x.remito, cliente: x.cliente, importe: x.importe })) })),
      paradas: ps.map(({ p, destino }) => ({ ...p, destino, remitos: remitos.filter((r) => r.paradaId === p.id) })),
      gastos: gs,
      deposito: deposito ? { nombre: deposito.nombre, lat: deposito.lat, lng: deposito.lng } : null,
    })
  })

  /** Lo que se pagó de verdad (el analista cierra la jornada con la factura del transportista). */
  app.patch('/api/costos/jornadas/:id', requiereRol('analista'), async (c) => {
    const id = Number(c.req.param('id'))
    const body = z
      .object({
        costoRealServicio: z.number().min(0).max(1e9).nullable().optional(),
        costoRealExtra: z.number().min(0).max(1e9).nullable().optional(),
        peajes: z.number().min(0).max(1e8).optional(),
        /** "17:45" (hora real en que se liberó) o null para borrarla. */
        fin: z.string().nullable().optional(),
        notas: z.string().max(2000).nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Datos inválidos', detalle: body.error.issues }, 400)
    const [j] = await db.select({ j: jornadas, fecha: planes.fecha }).from(jornadas).innerJoin(planes, eq(planes.id, jornadas.planId)).where(eq(jornadas.id, id))
    if (!j) return c.json({ error: 'No existe esa jornada' }, 404)
    const { fin, ...resto } = body.data
    const cambios: Partial<typeof jornadas.$inferInsert> = { ...resto }
    if (fin !== undefined) {
      if (fin === null) cambios.finReal = null
      else {
        const m = deHhmm(fin)
        if (m == null) return c.json({ error: 'La hora de fin tiene que ser HH:MM.' }, 400)
        cambios.finReal = instanteBA(j.fecha, m)
      }
    }
    // Lo que el analista cambia queda como suyo: la importación de Odoo ya no lo pisa. Vaciarlo (null)
    // se lo devuelve a Odoo. Volver a mandar lo mismo que había no lo marca.
    const { agregar, quitar } = cambiosManuales(j.j, { ...resto, ...(fin !== undefined ? { fin: cambios.finReal ?? null } : {}) })
    const manuales =
      agregar.length || quitar.length
        ? { manuales: sql`(select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from jsonb_array_elements_text((${jornadas.manuales} - array(select jsonb_array_elements_text(${JSON.stringify(quitar)}::jsonb))) || ${JSON.stringify(agregar)}::jsonb) as x)` }
        : {}
    await db.update(jornadas).set({ ...cambios, ...manuales }).where(eq(jornadas.id, id))
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, jornadaId: id, tipo: 'jornada.costo_real', entidad: 'jornada', entidadId: String(id), datos: body.data })
    ctx.bus.publicar({ canal: 'costos', tipo: 'jornada-actualizada', datos: { id } })
    return c.json({ ok: true })
  })

  app.post('/api/costos/jornadas/:id/gastos', requiereRol('analista'), async (c) => {
    const id = Number(c.req.param('id'))
    const body = z
      .object({ tipo: z.enum(['peaje', 'combustible', 'uber', 'estacionamiento', 'otro']), importe: z.number().positive().max(1e8), nota: z.string().max(500).optional() })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Completá el tipo y el importe.', detalle: body.error.issues }, 400)
    const [j] = await db.select({ id: jornadas.id }).from(jornadas).where(eq(jornadas.id, id))
    if (!j) return c.json({ error: 'No existe esa jornada' }, 404)
    const [g] = await db.insert(gastos).values({ jornadaId: id, ...body.data, porUsuario: c.get('usuario')!.id }).returning()
    ctx.bus.publicar({ canal: 'costos', tipo: 'jornada-actualizada', datos: { id } })
    return c.json(g, 201)
  })

  app.delete('/api/costos/gastos/:id', requiereRol('analista'), async (c) => {
    const [g] = await db.delete(gastos).where(eq(gastos.id, Number(c.req.param('id')))).returning()
    if (!g) return c.json({ error: 'No existe ese gasto' }, 404)
    ctx.bus.publicar({ canal: 'costos', tipo: 'jornada-actualizada', datos: { id: g.jornadaId } })
    return c.json({ ok: true })
  })

  /** Cómo está la historia importada de Odoo (para Configuración). */
  app.get('/api/costos/historia', requiereUsuario, async (c) => {
    const [h] = await db
      .select({
        jornadas: count(),
        desde: min(planes.fecha),
        hasta: max(planes.fecha),
        conRegreso: sql<number>`count(*) filter (where ${jornadas.odoo} -> 'regreso' ? 'medioMin')::int`,
        sinDato: sql<number>`count(*) filter (where ${jornadas.odoo} -> 'regreso' ? 'sinDato')::int`,
        dudosas: sql<number>`count(*) filter (where jsonb_path_exists(${jornadas.odoo}, '$.avisos[*] ? (@.nivel == "dudoso")'))::int`,
      })
      .from(jornadas)
      .innerJoin(planes, eq(planes.id, jornadas.planId))
      .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
      .where(and(eq(jornadas.origen, 'odoo'), eq(jornadas.estado, 'terminada'), eq(vehiculos.esRetiro, false)))
    return c.json({ ...h, importando: importando != null })
  })

  app.post('/api/costos/historia/regresos', requiereRol('analista'), async (c) => {
    const n = await estimarRegresos(ctx)
    if (n) ctx.bus.publicar({ canal: 'costos', tipo: 'regresos-estimados', datos: { jornadas: n } })
    return c.json({ jornadas: n })
  })

  // Si la base ya tenía datos de antes (no hay primera sincronización), la historia se importa sola al arrancar.
  if (ctx.odoo.modo !== 'apagado') {
    setTimeout(() => {
      if (seEstaCerrando(ctx)) return
      enSegundoPlano(
        ctx,
        'Costos: historia al arrancar',
        (async () => {
          const [{ n }] = await db.select({ n: count() }).from(jornadas).where(eq(jornadas.origen, 'odoo'))
          const [{ p }] = await db.select({ p: count() }).from(pedidos)
          if (n === 0 && p > 0) await importarHistoria(ctx)
          else if (n > 0) await estimarRegresos(ctx, { geocodificar: true })
        })(),
      )
    }, 2_000).unref()
  }
}
