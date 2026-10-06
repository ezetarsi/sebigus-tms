/**
 * Zona de reparto (Configuración → Zona de reparto): el polígono adentro del cual se rutea. Por defecto el AMBA
 * (shared/zona/amba.ts); el analista lo puede cambiar (mover vértices o pegar un GeoJSON) y volver al de fábrica.
 * Cada destino guarda si su punto cae afuera (`destinos.fuera_de_zona`): se recalcula cuando cambia el punto y,
 * para todos, cuando cambia la zona o arranca el servidor.
 *
 *   GET    /api/zona      la zona, si es la de fábrica, y cuántos destinos quedan afuera (con la lista)
 *   PUT    /api/zona      { nombre?, poligonos } (MultiPolygon [lng, lat]) o { geojson }      (analista)
 *   DELETE /api/zona      vuelve al AMBA de fábrica                                           (analista)
 */
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import { z } from 'zod'
import { fueraDeZona, poligonosDeGeojson, validarPoligonos, ZONA_AMBA, type ZonaReparto } from '../../shared/alcance'
import { requiereRol, requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import type { Executor } from '../db/client'
import { config, destinos, eventos, pedidos } from '../db/schema'

const CLAVE = 'zona'

export type ZonaGuardada = ZonaReparto & { porDefecto: boolean; actualizado: string | null }

/** La zona en uso se guarda en memoria (un solo proceso): se lee en cada destino que se ubica. */
let enMemoria: { db: Executor; zona: ZonaGuardada } | null = null

export async function leerZona(db: Executor): Promise<ZonaGuardada> {
  if (enMemoria?.db === db) return enMemoria.zona
  const [fila] = await db.select().from(config).where(eq(config.clave, CLAVE))
  const v = fila?.valor as Partial<ZonaReparto> | undefined
  const ok = v?.poligonos ? validarPoligonos(v.poligonos) : null
  const zona: ZonaGuardada =
    ok?.ok && fila
      ? { nombre: v?.nombre || 'Zona de reparto', poligonos: ok.poligonos, porDefecto: false, actualizado: fila.actualizado.toISOString() }
      : { ...ZONA_AMBA, porDefecto: true, actualizado: null }
  enMemoria = { db, zona }
  return zona
}

/** Recalcula fuera_de_zona de todos los destinos con punto. Devuelve cuántos quedaron afuera. */
export async function marcarZona(db: Executor, zona?: ZonaReparto): Promise<{ fuera: number; cambiados: number }> {
  const z = zona ?? (await leerZona(db))
  const filas = await db.select({ id: destinos.id, lat: destinos.lat, lng: destinos.lng, fuera: destinos.fueraDeZona }).from(destinos)
  const pasan: number[] = []
  const vuelven: number[] = []
  let fuera = 0
  for (const d of filas) {
    const afuera = fueraDeZona(z, d.lat, d.lng)
    if (afuera) fuera++
    if (afuera && !d.fuera) pasan.push(d.id)
    if (!afuera && d.fuera) vuelven.push(d.id)
  }
  if (pasan.length) await db.update(destinos).set({ fueraDeZona: true }).where(inArray(destinos.id, pasan))
  if (vuelven.length) await db.update(destinos).set({ fueraDeZona: false }).where(inArray(destinos.id, vuelven))
  return { fuera, cambiados: pasan.length + vuelven.length }
}

/** Para el que cambia el punto de un destino: si cae afuera de la zona en uso. */
export async function fueraDeLaZona(db: Executor, lat: number | null | undefined, lng: number | null | undefined): Promise<boolean> {
  return fueraDeZona(await leerZona(db), lat, lng)
}

async function guardar(db: Executor, zona: ZonaReparto | null, usuarioId: number): Promise<ZonaGuardada> {
  if (zona) {
    const valor = { nombre: zona.nombre, poligonos: zona.poligonos }
    await db
      .insert(config)
      .values({ clave: CLAVE, valor, por: usuarioId })
      .onConflictDoUpdate({ target: config.clave, set: { valor, actualizado: new Date(), por: usuarioId } })
  } else {
    await db.delete(config).where(eq(config.clave, CLAVE))
  }
  enMemoria = null
  return leerZona(db)
}

/** Los destinos fuera de zona que tienen algo pendiente (lo que hay que revisar). */
async function fueraConPendientes(db: Executor) {
  return db
    .select({
      id: destinos.id,
      nombre: destinos.nombre,
      direccion: destinos.direccion,
      localidad: destinos.localidad,
      lat: destinos.lat,
      lng: destinos.lng,
      esExpreso: destinos.esExpreso,
      geoFuente: destinos.geoFuente,
      remitos: sql<number>`count(${pedidos.id})::int`,
      bultos: sql<number>`coalesce(sum(${pedidos.bultos}), 0)::float`,
    })
    .from(destinos)
    .innerJoin(pedidos, and(eq(pedidos.destinoId, destinos.id), inArray(pedidos.estado, ['pendiente', 'planificado', 'no_entregado'])))
    .where(and(eq(destinos.fueraDeZona, true), isNotNull(destinos.lat)))
    .groupBy(destinos.id)
    .orderBy(asc(destinos.nombre))
}

const esquema = z.union([
  z.object({ nombre: z.string().trim().max(80).optional(), poligonos: z.array(z.any()).min(1).max(50) }),
  z.object({ nombre: z.string().trim().max(80).optional(), geojson: z.any() }),
])

export function registrarZona(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.get('/api/zona', requiereUsuario, async (c) => {
    const zona = await leerZona(db)
    const [{ total, fuera }] = await db
      .select({ total: sql<number>`count(*) filter (where ${destinos.lat} is not null)::int`, fuera: sql<number>`count(*) filter (where ${destinos.fueraDeZona})::int` })
      .from(destinos)
    return c.json({ zona, destinos: { conPunto: total, fuera }, fueraConPendientes: await fueraConPendientes(db) })
  })

  app.put('/api/zona', requiereRol('analista'), async (c) => {
    const body = esquema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Mandá los polígonos de la zona o un GeoJSON.' }, 400)
    const crudos = 'poligonos' in body.data ? body.data.poligonos : poligonosDeGeojson(body.data.geojson)
    if (!crudos) return c.json({ error: 'El GeoJSON no tiene ningún polígono (Polygon o MultiPolygon).' }, 400)
    const v = validarPoligonos(crudos)
    if (!v.ok) return c.json({ error: v.motivo }, 400)
    const antes = await leerZona(db)
    const zona = await guardar(db, { nombre: body.data.nombre || (antes.porDefecto ? 'Zona de reparto' : antes.nombre), poligonos: v.poligonos }, c.get('usuario')!.id)
    const r = await marcarZona(db, zona)
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'zona.editada', entidad: 'zona', entidadId: CLAVE, datos: { nombre: zona.nombre, vertices: v.poligonos.flat(2).length, fuera: r.fuera } })
    ctx.bus.publicar({ canal: 'pedidos', tipo: 'zona-cambiada', datos: { fuera: r.fuera } })
    ctx.log.info(`Zona de reparto cambiada por ${c.get('usuario')!.usuario}: ${r.fuera} destinos fuera (${r.cambiados} cambiaron).`)
    return c.json({ zona, fuera: r.fuera, cambiados: r.cambiados })
  })

  app.delete('/api/zona', requiereRol('analista'), async (c) => {
    const zona = await guardar(db, null, c.get('usuario')!.id)
    const r = await marcarZona(db, zona)
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'zona.restablecida', entidad: 'zona', entidadId: CLAVE, datos: { fuera: r.fuera } })
    ctx.bus.publicar({ canal: 'pedidos', tipo: 'zona-cambiada', datos: { fuera: r.fuera } })
    return c.json({ zona, fuera: r.fuera, cambiados: r.cambiados })
  })
}
