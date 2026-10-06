/**
 * Los escenarios del modo demo (los botones del panel "Demo"), hechos con las mismas funciones que usa la pantalla:
 *  - Pedidos nuevos: remitos de mentira para entregar hoy (el Odoo de la demo los "recibe" y se sincronizan).
 *  - Armar el día: el plan de hoy con 3–4 camiones de la flota de la demo, sugerido por el optimizador y confirmado
 *    (los códigos de chofer empiezan con 9).
 *  - Camiones en viaje: el reloj de la demo a media mañana y los camiones confirmados en la calle (el simulador).
 *  - Día completo: los tres de una, desde una demo vacía.
 */
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import type { Contexto, UsuarioSesion } from '../contexto'
import { depositos, destinos, jornadas, paradas, pedidos, planes, vehiculos } from '../db/schema'
import { OSRM_DEMO } from '../geo/motores'
import { ubicarPendientes } from '../geo/ubicar'
import { sincronizarOdoo } from '../odoo/sincronizar'
import { guardarAsignacion } from '../planes/asignacion'
import type { Autor } from '../planes/comun'
import { confirmarPlan } from '../planes/confirmar'
import { cargarDia, ErrorPlan } from '../planes/dia'
import { dibujarPlan } from '../planes/geometria'
import { agregarJornada, editarJornada, quitarJornada } from '../planes/jornadas'
import { sugerir } from '../planes/sugerir'
import { fechaBA, instanteBA } from '../../shared/tiempo'
import type { Ventana } from '../../shared/optimizador/tipos'
import { crearAzar, type Azar } from './azar'
import type { BaseDemo } from './base'
import { CHOFERES } from './catalogo'
import { inventarPedidos, type ResumenPedidos } from './mundo'
import { armarCamion, type CamionSim, type EntradaCamion, type GuionIncidentes } from './simulador'

/** Un error para la persona (sale por la API con su código). */
export class ErrorDemo extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422 | 503,
    message: string,
  ) {
    super(message)
  }
}

const MIN = 60_000

/** Los camiones de la demo que salen primero (el resto de la flota queda para sumarlo a mano). */
const PREFERIDOS = ['Camión FR 12', 'Camión PS 7', 'Camión DT 21', 'Camión FR 15']

/** "Media mañana": a qué hora se ve la demo después de "Día completo" (10:40–10:52). */
export const HORA_DEMO_MIN = 640

/** El OSRM con el que se pegan las direcciones de mentira a una calle (el propio; si no hay, el público en desarrollo). */
function osrmDe(ctx: Contexto): string | null {
  return ctx.config.osrm.url ?? (ctx.config.osrm.demo ? OSRM_DEMO : null)
}

/** Ventanas de recepción posibles para algunos comercios (de mañana: como suelen recibir). */
const VENTANAS: Ventana[][] = [
  [{ desde: 540, hasta: 780 }],
  [{ desde: 600, hasta: 960 }],
  [{ desde: 510, hasta: 750 }],
  [{ desde: 570, hasta: 840 }],
]

const NOTAS_DESTINO = ['Tocar timbre del depósito, al lado de la persiana', 'Estacionar sobre la avenida: la calle es angosta', 'Recibe el encargado (Jorge)', 'Carga y descarga por el pasillo lateral']

// ───────────────────────────── Pedidos nuevos ─────────────────────────────

export type ResultadoPedidos = ResumenPedidos & { destinos: number; ms: number }

export async function pedidosNuevos(base: BaseDemo, azar: Azar, o: { fecha: string; cantidad: number }): Promise<ResultadoPedidos> {
  const t0 = Date.now()
  const { ctx, odoo } = base
  const db = ctx.database.db
  const r = await inventarPedidos(odoo, azar, { fecha: o.fecha, cantidad: o.cantidad, osrmUrl: osrmDe(ctx), log: ctx.log })
  const sync = await sincronizarOdoo(db, odoo, ctx.log, 'demo')
  // Los depósitos de los expresos: el geocodificador de la demo ya sabe dónde están.
  await ubicarPendientes(ctx)
  // Algunos comercios reciben en un horario; uno que otro tiene una nota para el chofer.
  const nuevos = await db
    .select({ id: destinos.id })
    .from(destinos)
    .where(and(eq(destinos.esExpreso, false), sql`${destinos.ventanas} = '[]'::jsonb`, isNull(destinos.notas)))
    .orderBy(asc(destinos.id))
  for (const d of nuevos) {
    if (azar.chance(0.2)) await db.update(destinos).set({ ventanas: azar.elegir(VENTANAS) }).where(eq(destinos.id, d.id))
    else if (azar.chance(0.08)) await db.update(destinos).set({ notas: azar.elegir(NOTAS_DESTINO) }).where(eq(destinos.id, d.id))
  }
  ctx.log.info(`Pedidos nuevos de la demo: ${r.remitos} remitos (${r.porExpreso} por expreso), ${r.bultos} bultos.`)
  return { ...r, destinos: sync.destinosNuevos, ms: Date.now() - t0 }
}

// ───────────────────────────── Armar el día ─────────────────────────────

export type ResultadoArmar = { jornadas: { id: number; codigo: string; vehiculo: string; inicioMin: number }[]; paradas: number; sinAsignar: number; ms: number }

export async function armarDia(base: BaseDemo, usuario: UsuarioSesion, o: { fecha: string; camiones?: number; citacionTarde?: number }): Promise<ResultadoArmar> {
  const t0 = Date.now()
  const { ctx } = base
  const db = ctx.database.db
  await base.espejar(usuario)
  const autor: Autor = { usuario }
  let dia = await cargarDia(db, o.fecha, usuario.id)
  if (dia.plan.estado !== 'borrador') throw new ErrorDemo(409, 'El plan de hoy ya está confirmado: para armar otro, reiniciá la demo.')
  const pendientes = dia.dto.destinos.filter((d) => d.lat != null && d.remitos > 0 && !dia.dto.paradas.some((p) => p.destinoId === d.id))
  if (!pendientes.length && !dia.dto.paradas.length) throw new ErrorDemo(409, 'No hay pedidos para repartir: tocá "Pedidos nuevos" primero.')

  // Cuántos camiones: por los bultos (entran ~200 por vuelta), entre 3 y 4.
  const bultos = dia.dto.destinos.reduce((s, d) => s + (d.lat != null ? d.bultos : 0), 0)
  const cuantos = o.camiones ?? (bultos > 900 ? 4 : 3)
  const flota = await db
    .select({ id: vehiculos.id, nombre: vehiculos.nombre })
    .from(vehiculos)
    .where(and(eq(vehiculos.activo, true), eq(vehiculos.esRetiro, false)))
    .orderBy(asc(vehiculos.id))
  const orden = [...PREFERIDOS.map((n) => flota.find((v) => v.nombre === n)).filter((v) => !!v), ...flota.filter((v) => !PREFERIDOS.includes(v.nombre))]
  for (const v of orden) {
    if (dia.jornadas.length >= cuantos) break
    if (dia.jornadas.some((j) => j.vehiculoId === v.id)) continue
    await agregarJornada(ctx, o.fecha, v.id, autor)
    dia = await cargarDia(db, o.fecha, usuario.id)
  }
  let propuesta = await sugerir(ctx, o.fecha, { modo: 'completar' }, autor)
  dia = await cargarDia(db, o.fecha, usuario.id)
  await guardarAsignacion(ctx, o.fecha, dia.plan.version, propuesta.asignacion, autor)
  // Si no entra todo, como haría el analista: un camión más, en el turno de la tarde (sale con la demo andando).
  const extra = orden.find((v) => !dia.jornadas.some((j) => j.vehiculoId === v.id))
  if (propuesta.sinAsignar.length && o.citacionTarde != null && extra && dia.jornadas.length < 4) {
    await agregarJornada(ctx, o.fecha, extra.id, autor)
    dia = await cargarDia(db, o.fecha, usuario.id)
    const nueva = dia.jornadas.find((j) => j.vehiculoId === extra.id)!
    await editarJornada(ctx, o.fecha, nueva.id, { inicioMin: o.citacionTarde }, autor)
    propuesta = await sugerir(ctx, o.fecha, { modo: 'completar' }, autor)
    dia = await cargarDia(db, o.fecha, usuario.id)
    await guardarAsignacion(ctx, o.fecha, dia.plan.version, propuesta.asignacion, autor)
  }
  // Un camión que se quedó sin paradas no se confirma (no hay nada que mandarle): afuera.
  dia = await cargarDia(db, o.fecha, usuario.id)
  for (const j of dia.jornadas) if (!dia.dto.paradas.some((p) => p.jornadaId === j.id)) await quitarJornada(ctx, o.fecha, j.id, autor)
  dia = await cargarDia(db, o.fecha, usuario.id)
  if (!dia.jornadas.length) throw new ErrorDemo(422, 'El optimizador no pudo asignar ningún pedido a los camiones de la demo.')
  let conf
  try {
    conf = await confirmarPlan(ctx, o.fecha, dia.plan.version, autor)
  } catch (err) {
    if (err instanceof ErrorPlan) throw new ErrorDemo(422, `No se pudo confirmar el plan de la demo: ${err.message}`)
    throw err
  }
  // El dibujo por calle de cada vuelta (lo usa el seguimiento para ver los desvíos): antes de que salgan.
  await dibujarPlan(ctx, dia.plan.id)
  ctx.log.info(`Día armado en la demo: ${conf.jornadas.length} camiones, ${dia.dto.paradas.length} paradas, ${propuesta.sinAsignar.length} sin asignar.`)
  return {
    jornadas: conf.jornadas.map((x) => {
      const j = dia.jornadas.find((y) => y.id === x.id)!
      return { id: x.id, codigo: x.codigo, vehiculo: dia.dto.jornadas.find((y) => y.id === x.id)?.vehiculo.nombre ?? '', inicioMin: j.inicioMin }
    }),
    paradas: dia.dto.paradas.length,
    sinAsignar: propuesta.sinAsignar.length,
    ms: Date.now() - t0,
  }
}

// ───────────────────────────── Camiones en viaje ─────────────────────────────

/**
 * Lo que le pasa a cada camión: algo ya pasó a la mañana (se ve en la historia y deja su rastro: un atraso que se
 * arrastra, un corte de señal recuperado, un "no pude") y algo pasa en los próximos minutos, con la demo andando.
 */
export function repartirIncidentes(citaciones: number[], hora: number, azar: Azar): GuionIncidentes[] {
  const enViaje = citaciones.map((c, i) => ({ c, i })).filter((x) => x.c < hora)
  const guiones: GuionIncidentes[] = citaciones.map(() => ({}))
  const [A, B, C] = enViaje.map((x) => x.i)
  const cit = (i: number) => citaciones[i]
  if (A != null) {
    guiones[A] = {
      demora: { desde: cit(A) + 80 * MIN, extraMin: azar.entre(28, 36) },
      detenido: { desde: hora + 3 * MIN, minutos: azar.entre(17, 21) },
      noPude: { desde: hora + 35 * MIN },
    }
  }
  if (B != null) {
    guiones[B] = {
      corte: { desde: cit(B) + 110 * MIN, minutos: azar.entre(11, 14) },
      desvio: { desde: hora + 5 * MIN, metros: azar.entre(950, 1250) },
      bateriaBaja: { cruza: hora + 22 * MIN },
      peaje: true,
    }
  }
  if (C != null) {
    guiones[C] = { tarde: true, noPude: { desde: cit(C) + 140 * MIN }, corte: { desde: hora + 13 * MIN, minutos: azar.entre(12, 15) }, peaje: true }
  } else if (A != null) {
    // Con dos en la calle, el primero carga también lo del tercero que falta.
    guiones[A] = { ...guiones[A], corte: { desde: hora + 13 * MIN, minutos: azar.entre(12, 15) }, tarde: true }
  }
  // Los que salen más tarde: una demora, ya con la demo andando.
  citaciones.forEach((c, i) => {
    if (c >= hora) guiones[i] = { demora: { desde: c + 100 * MIN, extraMin: azar.entre(22, 30) }, peaje: true }
  })
  return guiones
}

export type ResultadoViaje = { camiones: number; enViaje: number; hora: number; ms: number }

/**
 * Pone en la calle los camiones confirmados de hoy que todavía no tienen simulador. Si la demo está antes de media
 * mañana, el reloj salta a media mañana: lo de la mañana se pone al día de una vez y desde ahí sigue en vivo.
 */
export async function camionesEnViaje(base: BaseDemo, semilla: number, o: { fecha: string; hora?: number }): Promise<ResultadoViaje> {
  const t0 = Date.now()
  const { ctx, reloj, simulador } = base
  const db = ctx.database.db
  const azar = crearAzar(semilla)
  const [plan] = await db.select().from(planes).where(eq(planes.fecha, o.fecha))
  if (!plan) throw new ErrorDemo(409, 'No hay un plan de hoy en la demo: tocá "Armar el día" primero.')
  const ya = new Set(simulador.camiones.map((c) => c.jornadaId))
  const filas = await db
    .select({ j: jornadas, vehiculo: vehiculos.nombre })
    .from(jornadas)
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .where(and(eq(jornadas.planId, plan.id), eq(jornadas.origen, 'tms'), eq(jornadas.estado, 'confirmada')))
    .orderBy(asc(jornadas.inicioMin), asc(jornadas.id))
  const nuevas = filas.filter((f) => !ya.has(f.j.id) && f.j.codigo)
  if (!nuevas.length) throw new ErrorDemo(409, 'No hay camiones confirmados esperando para salir: armá el día primero.')
  await dibujarPlan(ctx, plan.id)

  // La hora de la demo: si todavía no arrancó nadie, media mañana (los primeros ya hicieron un par de entregas).
  const hora = Math.max(reloj.ahoraMs(), o.hora ?? instanteBA(o.fecha, HORA_DEMO_MIN + azar.entre(0, 12)).getTime())
  const seguia = !reloj.pausado
  reloj.pausar()
  reloj.fijar(hora)
  reloj.tope = instanteBA(o.fecha, 23 * 60 + 55).getTime()

  const [dep] = await db.select().from(depositos).where(eq(depositos.id, plan.depositoId ?? -1))
  const deposito = dep ?? (await db.select().from(depositos).orderBy(asc(depositos.id)).limit(1))[0]
  const ids = nuevas.map((f) => f.j.id)
  const ps = await db
    .select({ p: paradas, d: destinos })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(inArray(paradas.jornadaId, ids))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))
  const rem = ps.length
    ? await db
        .select({ id: pedidos.id, paradaId: pedidos.paradaId, bultos: pedidos.bultos })
        .from(pedidos)
        .where(and(inArray(pedidos.paradaId, ps.map((x) => x.p.id)), ne(pedidos.estado, 'anulado')))
    : []

  const guiones = repartirIncidentes(
    nuevas.map((f) => instanteBA(o.fecha, f.j.inicioMin).getTime()),
    hora,
    azar,
  )
  const choferes = azar.mezclar([...CHOFERES])
  const camiones: CamionSim[] = []
  for (const [i, f] of nuevas.entries()) {
    const entrada: EntradaCamion = {
      jornadaId: f.j.id,
      codigo: f.j.codigo!,
      vehiculo: f.vehiculo,
      fecha: o.fecha,
      inicioMin: f.j.inicioMin,
      cargaMin: f.j.cargaMin,
      cargaMinPorBulto: f.j.cargaMinPorBulto,
      finModo: f.j.finModo,
      plan: f.j.plan,
      deposito: { lat: deposito.lat, lng: deposito.lng },
      paradas: ps
        .filter((x) => x.p.jornadaId === f.j.id && x.d.lat != null && x.d.lng != null)
        .map((x) => {
          const suyos = rem.filter((r) => r.paradaId === x.p.id)
          return {
            id: x.p.id,
            destinoId: x.d.id,
            nombre: x.d.nombre,
            vuelta: x.p.vuelta,
            orden: x.p.orden,
            lat: x.d.lat!,
            lng: x.d.lng!,
            bultos: suyos.reduce((s, r) => s + r.bultos, 0),
            ventanas: x.d.ventanas,
            remitos: suyos.map((r) => r.id),
            esExpreso: x.d.esExpreso,
          }
        }),
    }
    if (!entrada.paradas.length) continue
    camiones.push(await armarCamion(entrada, guiones[i], ctx.motor, crearAzar(semilla * 31 + f.j.id), choferes[i % choferes.length]))
  }
  await simulador.agregar(camiones)
  await simulador.ponerAlDia(hora)
  if (seguia) reloj.reanudar()
  const enViaje = camiones.filter((c) => c.inicio <= hora).length
  ctx.log.info(`Camiones en viaje en la demo: ${camiones.length} (${enViaje} ya en la calle), reloj a las ${new Date(hora).toISOString()}.`)
  return { camiones: camiones.length, enViaje, hora, ms: Date.now() - t0 }
}

// ───────────────────────────── Día completo ─────────────────────────────

export type ResultadoDia = { pedidos: ResultadoPedidos; dia: ResultadoArmar; viaje: ResultadoViaje; ms: number }

/** Todo de una, sobre una demo vacía (quien llama la reinicia antes): pedidos, plan confirmado y camiones en la calle. */
export async function diaCompleto(base: BaseDemo, usuario: UsuarioSesion, semilla: number): Promise<ResultadoDia> {
  const t0 = Date.now()
  const { reloj } = base
  const azar = crearAzar(semilla)
  const fecha = fechaBA(reloj.ahora())
  const hora = instanteBA(fecha, HORA_DEMO_MIN + azar.entre(0, 12)).getTime()
  reloj.pausar()
  reloj.fijar(hora)
  reloj.tope = instanteBA(fecha, 23 * 60 + 55).getTime()
  const p = await pedidosNuevos(base, azar, { fecha, cantidad: azar.entre(30, 38) })
  const dia = await armarDia(base, usuario, { fecha, citacionTarde: 11 * 60 })
  const viaje = await camionesEnViaje(base, semilla + 1, { fecha, hora })
  // Para mirarlo: x5 (en un minuto pasan cinco) y andando.
  reloj.velocidad = 5
  reloj.pausaManual = false
  reloj.reanudar()
  await base.guardarReloj()
  return { pedidos: p, dia, viaje, ms: Date.now() - t0 }
}
