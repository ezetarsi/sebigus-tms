/**
 * El dibujo por calle de cada vuelta (ctx.motor.geometria), en segundo plano y cacheado: mientras no
 * está, la web dibuja líneas rectas punteadas. Cuando termina un lote se guarda en
 * jornadas.geometria, junto con los puntos con los que se dibujó cada vuelta (geometriaPuntos), y se
 * avisa por el bus (`plan-geometria`).
 *
 * Todo dibujo vale para sus PUNTOS (depósito y paradas, con sus coordenadas), no para los destinos:
 * si se corrige el pin de un destino o se mueve el depósito, el dibujo viejo deja de servir y se
 * rehace. La línea recta que el motor devuelve cuando OSRM no responde tampoco se guarda, y mientras
 * OSRM está en pausa (no respondió hace poco, ver SaludMotor) no se lo espera: queda sin dibujar y se
 * vuelve a pedir.
 */
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import { claveVuelta, vuelveAlDeposito } from '../../shared/planes/armar'
import type { GeometriaVuelta, PedidoGeometria } from '../../shared/planes/tipos'
import type { Contexto } from '../contexto'
import { depositos, destinos, jornadas, paradas, planes } from '../db/schema'
import { esEstimado } from '../geo/motores'
import type { LatLng } from '../geo/tipos'
import { enSegundoPlano, seEstaCerrando } from '../trabajos'
import { saludDe } from './matriz'

type Coords = [number, number][]

/** Los puntos por los que pasa una vuelta, en orden: lo que identifica a su dibujo. */
export const clavePuntos = (ps: LatLng[]) => ps.map((p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`).join(';')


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

  /** Lo que estaba guardado en la base para estos mismos puntos (después de reiniciar el servidor). */
  recordar(puntos: LatLng[], coords: Coords): void {
    const k = clavePuntos(puntos)
    if (!this.cache.has(k)) this.cache.set(k, coords)
  }

  /** Encola lo que falta. Devuelve una promesa que termina cuando está todo. */
  pedir(vueltas: LatLng[][]): Promise<void> {
    const faltan = vueltas.filter((ps) => {
      const k = clavePuntos(ps)
      return !this.cache.has(k) && !this.pendientes.has(k)
    })
    if (!faltan.length) return this.cola.then(() => undefined)
    for (const ps of faltan) this.pendientes.add(clavePuntos(ps))
    const salud = saludDe(this.ctx.motor)
    const tarea = this.cola.then(async () => {
      for (const ps of faltan) {
        const k = clavePuntos(ps)
        try {
          // Al apagarse el servidor no pide más: lo que falte se dibuja la próxima vez que se abra el plan.
          if (seEstaCerrando(this.ctx)) continue
          // OSRM no respondió hace poco: no se lo espera (la web lo vuelve a pedir en un rato).
          if (!(await salud.disponible(ps))) continue
          const coords = await this.ctx.motor.geometria(ps)
          // La línea recta del respaldo (OSRM no respondió) no se guarda: se vuelve a pedir.
          if (esEstimado(coords)) salud.fallo()
          else this.cache.set(k, coords)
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
  const deposito = { lat: dep.lat, lng: dep.lng }
  return {
    deposito,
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
          const puntos: LatLng[] = [deposito, ...l.map((p) => ({ lat: p.lat!, lng: p.lng! }))]
          if (vuelve) puntos.push(deposito)
          return { clave: claveVuelta(l.map((p) => p.destinoId), vuelve), puntos }
        }),
      }
    }),
  }
}

/** Lo guardado de cada jornada: el dibujo y con qué puntos se hizo. */
async function dibujosGuardados(ctx: Contexto, jornadaIds: number[]): Promise<Map<number, { geometria: Coords[] | null; puntos: string[] | null }>> {
  if (!jornadaIds.length) return new Map()
  const filas = await ctx.database.db
    .select({ id: jornadas.id, geometria: jornadas.geometria, puntos: jornadas.geometriaPuntos })
    .from(jornadas)
    .where(inArray(jornadas.id, jornadaIds))
  return new Map(filas.map((f) => [f.id, { geometria: f.geometria, puntos: f.puntos }]))
}

/**
 * Lo que hay dibujado de las vueltas guardadas de un plan (lo que falta se encola). Lo de la caché en
 * memoria manda; si el servidor se reinició, sirve lo guardado en jornadas.geometria, pero sólo si se
 * dibujó con estos mismos puntos (si se movió un pin o el depósito, se rehace).
 */
export async function geometriaDelPlan(ctx: Contexto, planId: number): Promise<GeometriaVuelta[]> {
  const d = dibujante(ctx)
  const { jornadas: js } = await vueltasGuardadas(ctx, planId)
  const guardados = await dibujosGuardados(
    ctx,
    js.map((j) => j.jornadaId),
  )
  const salida: GeometriaVuelta[] = []
  let faltan = false
  for (const j of js) {
    const g = guardados.get(j.jornadaId)
    j.vueltas.forEach((v, i) => {
      let coords = d.tiene(v.puntos)
      if (!coords && g?.geometria?.[i]?.length && g.puntos?.[i] === clavePuntos(v.puntos)) {
        coords = g.geometria[i]
        d.recordar(v.puntos, coords)
      }
      if (coords?.length) salida.push({ clave: v.clave, coords })
      else faltan = true
    })
  }
  if (faltan) enSegundoPlano(ctx, 'Dibujando las vueltas', dibujarPlan(ctx, planId))
  return salida
}

/**
 * Dibuja por calle lo que falte de un plan y guarda, en cada jornada que lo tenga todo dibujado, el
 * dibujo con los puntos con los que se hizo (si no estaba ya así). Avisa por el bus si dibujó algo.
 */
export async function dibujarPlan(ctx: Contexto, planId: number): Promise<void> {
  const d = dibujante(ctx)
  const { jornadas: js } = await vueltasGuardadas(ctx, planId)
  const faltan = js.flatMap((j) => j.vueltas.filter((v) => !d.tiene(v.puntos)).map((v) => v.puntos))
  if (faltan.length) await d.pedir(faltan)
  // Lo que está ahora guardado (puede haber cambiado mientras se dibujaba).
  const ahora = faltan.length ? (await vueltasGuardadas(ctx, planId)).jornadas : js
  const guardados = await dibujosGuardados(
    ctx,
    ahora.map((j) => j.jornadaId),
  )
  for (const j of ahora) {
    const coords = j.vueltas.map((v) => d.tiene(v.puntos))
    if (!coords.every((c) => !!c)) continue
    const puntos = j.vueltas.map((v) => clavePuntos(v.puntos))
    const g = guardados.get(j.jornadaId)
    const yaEsta = g?.geometria?.length === coords.length && g.puntos?.length === puntos.length && puntos.every((k, i) => g.puntos![i] === k)
    if (yaEsta) continue
    // Si la jornada cambió entre que se leyó y se escribe, los puntos guardados no coinciden con los
    // de sus paradas y la próxima lectura lo rehace: nunca se sirve un dibujo de otros puntos.
    await ctx.database.db
      .update(jornadas)
      .set({ geometria: coords as Coords[], geometriaPuntos: puntos })
      .where(eq(jornadas.id, j.jornadaId))
  }
  // Sólo hace falta avisar si hay dibujos nuevos (si no, la web ya los tiene). Si OSRM no respondió no
  // se dibujó nada: no se avisa, así la web no vuelve a pedir en vano.
  if (!faltan.some((ps) => d.tiene(ps))) return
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
 * haya guardado, o la de una propuesta). Espera el dibujo; null si algún destino no tiene punto o si
 * no se pudo dibujar por calle (la web lo vuelve a pedir más tarde).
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
