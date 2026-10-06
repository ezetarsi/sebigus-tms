/**
 * El dibujo por calle de cada vuelta (ctx.motor.geometria), en segundo plano y cacheado: mientras no
 * está, la web dibuja líneas rectas punteadas. Cuando termina un lote se guarda en
 * jornadas.geometria (si la jornada no cambió en el medio) y se avisa por el bus (`plan-geometria`).
 */
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import { claveVuelta, vuelveAlDeposito } from '../../shared/planes/armar'
import type { GeometriaVuelta, PedidoGeometria } from '../../shared/planes/tipos'
import type { Contexto } from '../contexto'
import { depositos, destinos, jornadas, paradas, planes } from '../db/schema'
import { esEstimada } from '../geo/motores'
import type { LatLng } from '../geo/tipos'
import { enSegundoPlano, seEstaCerrando } from '../trabajos'

type Coords = [number, number][]

const clavePuntos = (ps: LatLng[]) => ps.map((p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`).join(';')

/** La línea recta que pasa justo por los puntos (lo que da el respaldo sin OSRM), no un recorrido por calle. */
const esRecta = (coords: Coords, ps: LatLng[]) => coords.length === ps.length && coords.every((c, i) => c[0] === ps[i].lng && c[1] === ps[i].lat)

/** Una vuelta para dibujar: su clave para la web y los puntos por los que pasa. */
export type VueltaADibujar = { clave: string; puntos: LatLng[] }

class Dibujante {
  private cache = new Map<string, Coords>()
  private pendientes = new Set<string>()
  private cola: Promise<unknown> = Promise.resolve()

  constructor(private ctx: Contexto) {}

  tiene(puntos: LatLng[]): Coords | undefined {
    return this.cache.get(clavePuntos(puntos))
  }

  /** Encola lo que falta. Devuelve una promesa que termina cuando está todo. */
  pedir(vueltas: LatLng[][]): Promise<void> {
    const faltan = vueltas.filter((ps) => {
      const k = clavePuntos(ps)
      return !this.cache.has(k) && !this.pendientes.has(k)
    })
    if (!faltan.length) return this.cola.then(() => undefined)
    for (const ps of faltan) this.pendientes.add(clavePuntos(ps))
    const tarea = this.cola.then(async () => {
      for (const ps of faltan) {
        const k = clavePuntos(ps)
        try {
          // Al apagarse el servidor no pide más: lo que falte se dibuja la próxima vez que se abra el plan.
          if (!seEstaCerrando(this.ctx)) {
            const g = await this.ctx.motor.geometria(ps)
            // La recta de cuando OSRM no responde no es el dibujo por calle: no se guarda (se vuelve a pedir).
            if (!esEstimada(g)) this.cache.set(k, g)
          }
        } catch (err) {
          this.ctx.log.warn('No pude dibujar una vuelta por calle', (err as Error)?.message ?? err)
        } finally {
          this.pendientes.delete(k)
        }
      }
      // La caché no crece sin fin: se queda con lo último.
      if (this.cache.size > 4000) {
        const sobran = this.cache.size - 3000
        let i = 0
        for (const k of this.cache.keys()) {
          if (i++ >= sobran) break
          this.cache.delete(k)
        }
      }
    })
    this.cola = tarea.catch(() => {})
    return tarea
  }
}

const dibujantes = new WeakMap<Contexto, Dibujante>()
function dibujante(ctx: Contexto): Dibujante {
  let d = dibujantes.get(ctx)
  if (!d) {
    d = new Dibujante(ctx)
    dibujantes.set(ctx, d)
  }
  return d
}

type VueltasJornada = { jornadaId: number; finModo: 'ultima_entrega' | 'deposito'; vueltas: VueltaADibujar[] }

/** Las vueltas guardadas de las jornadas de un plan, con sus puntos (depósito → paradas → depósito si vuelve). */
async function vueltasGuardadas(ctx: Contexto, planId: number): Promise<{ deposito: LatLng | null; jornadas: VueltasJornada[] }> {
  const db = ctx.database.db
  const [plan] = await db.select().from(planes).where(eq(planes.id, planId))
  if (!plan) return { deposito: null, jornadas: [] }
  const [dep] = plan.depositoId ? await db.select().from(depositos).where(eq(depositos.id, plan.depositoId)) : await db.select().from(depositos).limit(1)
  if (!dep) return { deposito: null, jornadas: [] }
  const js = await db
    .select({ id: jornadas.id, finModo: jornadas.finModo })
    .from(jornadas)
    .where(and(eq(jornadas.planId, planId), eq(jornadas.origen, 'tms'), ne(jornadas.estado, 'cancelada')))
    .orderBy(asc(jornadas.id))
  if (!js.length) return { deposito: dep, jornadas: [] }
  const ps = await db
    .select({ jornadaId: paradas.jornadaId, vuelta: paradas.vuelta, destinoId: paradas.destinoId, lat: destinos.lat, lng: destinos.lng })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(
      inArray(
        paradas.jornadaId,
        js.map((j) => j.id),
      ),
    )
    .orderBy(asc(paradas.jornadaId), asc(paradas.vuelta), asc(paradas.orden))
  return {
    deposito: dep,
    jornadas: js.map((j) => {
      const porVuelta = new Map<number, typeof ps>()
      for (const p of ps.filter((x) => x.jornadaId === j.id && x.lat != null && x.lng != null)) {
        const l = porVuelta.get(p.vuelta) ?? []
        l.push(p)
        porVuelta.set(p.vuelta, l)
      }
      const listas = [...porVuelta.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l)
      return {
        jornadaId: j.id,
        finModo: j.finModo,
        vueltas: listas.map((l, i) => {
          const vuelve = vuelveAlDeposito(j, i, listas.length)
          const puntos: LatLng[] = [dep, ...l.map((p) => ({ lat: p.lat!, lng: p.lng! }))]
          if (vuelve) puntos.push(dep)
          return { clave: claveVuelta(l.map((p) => p.destinoId), vuelve), puntos }
        }),
      }
    }),
  }
}

/**
 * Lo que hay dibujado de las vueltas guardadas de un plan (lo que falta se encola). Lo de la caché en
 * memoria manda; si el servidor se reinició, sirve lo guardado en jornadas.geometria.
 */
export async function geometriaDelPlan(ctx: Contexto, planId: number): Promise<GeometriaVuelta[]> {
  const d = dibujante(ctx)
  const { jornadas: js } = await vueltasGuardadas(ctx, planId)
  const guardadas = js.length
    ? await ctx.database.db
        .select({ id: jornadas.id, geometria: jornadas.geometria })
        .from(jornadas)
        .where(
          inArray(
            jornadas.id,
            js.map((j) => j.jornadaId),
          ),
        )
    : []
  const salida: GeometriaVuelta[] = []
  const faltan: LatLng[][] = []
  for (const j of js) {
    const g = guardadas.find((x) => x.id === j.jornadaId)?.geometria
    j.vueltas.forEach((v, i) => {
      // Una recta guardada de cuando OSRM no respondía no es el dibujo por calle: se vuelve a pedir.
      const coords = d.tiene(v.puntos) ?? (g && g.length === j.vueltas.length && !esRecta(g[i], v.puntos) ? g[i] : undefined)
      if (coords?.length) salida.push({ clave: v.clave, coords })
      else faltan.push(v.puntos)
    })
  }
  if (faltan.length) enSegundoPlano(ctx, 'Dibujando las vueltas', dibujarPlan(ctx, planId))
  return salida
}

/**
 * Dibuja por calle lo que falte de un plan y, al terminar, lo guarda en cada jornada que siga igual
 * y avisa por el bus.
 */
export async function dibujarPlan(ctx: Contexto, planId: number): Promise<void> {
  const d = dibujante(ctx)
  const { jornadas: js } = await vueltasGuardadas(ctx, planId)
  const faltan = js.flatMap((j) => j.vueltas.filter((v) => !d.tiene(v.puntos)).map((v) => v.puntos))
  if (!faltan.length) return
  await d.pedir(faltan)
  // No se pudo dibujar nada (OSRM no responde): no hay nada que guardar ni avisar.
  if (!faltan.some((ps) => d.tiene(ps))) return
  // Lo que está ahora guardado (puede haber cambiado mientras se dibujaba).
  const ahora = await vueltasGuardadas(ctx, planId)
  for (const j of ahora.jornadas) {
    const coords = j.vueltas.map((v) => d.tiene(v.puntos))
    if (coords.every((c) => !!c)) {
      await ctx.database.db
        .update(jornadas)
        .set({ geometria: coords as Coords[] })
        .where(eq(jornadas.id, j.jornadaId))
    }
  }
  const [plan] = await ctx.database.db.select({ fecha: planes.fecha, version: planes.version }).from(planes).where(eq(planes.id, planId))
  if (plan) ctx.bus.publicar({ canal: `plan:${plan.fecha}`, tipo: 'plan-geometria', datos: { planId, fecha: plan.fecha, version: plan.version } })
}

/** Al guardar: la geometría guardada de cada jornada sólo vale si sus vueltas no cambiaron. */
export function geometriaVigente(ctx: Contexto, vueltas: LatLng[][]): Coords[] | null {
  const d = dibujante(ctx)
  const coords = vueltas.map((ps) => d.tiene(ps))
  return coords.every((c) => !!c) ? (coords as Coords[]) : null
}

/**
 * El recorrido por calle de una secuencia cualquiera (la que se ve en pantalla aunque todavía no se
 * haya guardado, o la de una propuesta). Espera el dibujo; null si algún destino no tiene punto.
 */
export async function dibujarSecuencia(ctx: Contexto, fecha: string, pedido: PedidoGeometria): Promise<GeometriaVuelta | null> {
  const db = ctx.database.db
  if (!pedido.destinoIds.length) return null
  const [plan] = await db.select({ depositoId: planes.depositoId }).from(planes).where(eq(planes.fecha, fecha))
  const [dep] = plan?.depositoId ? await db.select().from(depositos).where(eq(depositos.id, plan.depositoId)) : await db.select().from(depositos).orderBy(asc(depositos.id)).limit(1)
  if (!dep) return null
  const filas = await db.select({ id: destinos.id, lat: destinos.lat, lng: destinos.lng }).from(destinos).where(inArray(destinos.id, pedido.destinoIds))
  const porId = new Map(filas.map((f) => [f.id, f]))
  const ds = pedido.destinoIds.map((id) => porId.get(id))
  if (ds.some((d) => !d || d.lat == null || d.lng == null)) return null
  const puntos: LatLng[] = [{ lat: dep.lat, lng: dep.lng }, ...ds.map((d) => ({ lat: d!.lat!, lng: d!.lng! }))]
  if (pedido.vuelve) puntos.push({ lat: dep.lat, lng: dep.lng })
  const d = dibujante(ctx)
  if (!d.tiene(puntos)) await d.pedir([puntos])
  const coords = d.tiene(puntos)
  return coords?.length ? { clave: claveVuelta(pedido.destinoIds, pedido.vuelve), coords } : null
}
