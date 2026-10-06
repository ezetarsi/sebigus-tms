/**
 * Los escenarios del modo demo (los botones del panel "Demo"), hechos con las mismas funciones que usa la pantalla:
 *  - Pedidos nuevos: remitos de mentira para entregar hoy (el Odoo de la demo los "recibe" y se sincronizan).
 *  - Armar el día: el plan de hoy con 3–4 camiones de la flota de la demo, sugerido por el optimizador y confirmado
 *    (los códigos de chofer empiezan con 9).
 *  - Camiones en viaje: el reloj de la demo a media mañana y los camiones confirmados en la calle (el simulador).
 *  - Día completo: los tres de una, desde una demo vacía.
 */
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { guardarBytesDeFoto } from '../chofer/fotos'
import { procesarOperacion, type OpServidor } from '../chofer/servicio'
import type { Contexto, UsuarioSesion } from '../contexto'
import { depositos, destinos, fotosParadas, jornadas, paradas, pedidos, planes, posiciones, rastreadorAsignaciones, rastreadores, vehiculos } from '../db/schema'
import { asignarRastreador } from '../rastreo/asignaciones'
import { armarRastreador, asegurarRastreadoresDemo, RASTREADORES_DEMO } from './rastreadores'
import { ubicarPendientes } from '../geo/ubicar'
import { sincronizarOdoo } from '../odoo/sincronizar'
import { guardarAsignacion } from '../planes/asignacion'
import type { Autor } from '../planes/comun'
import { confirmarPlan } from '../planes/confirmar'
import { cargarDia, ErrorPlan } from '../planes/dia'
import { dibujarPlan } from '../planes/geometria'
import { agregarJornada, editarJornada, quitarJornada } from '../planes/jornadas'
import { sugerir } from '../planes/sugerir'
import { guardarParametros, leerParametros } from '../parametros'
import { seEstaCerrando } from '../trabajos'
import { fechaBA, instanteBA } from '../../shared/tiempo'
import type { Ventana } from '../../shared/optimizador/tipos'
import { crearAzar, type Azar } from './azar'
import type { BaseDemo } from './base'
import { CHOFERES } from './catalogo'
import { inventarPedidos, type ResumenPedidos } from './mundo'
import { remitoFalso } from './remitoFalso'
import { armarCamion, type CamionSim, type EntradaCamion, type GuionIncidentes, type OpSim } from './simulador'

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

/**
 * El OSRM con el que se pegan las direcciones de mentira a una calle: sólo el propio (al público de demostración no se
 * le pide una ráfaga de consultas). Sin él, calles de respaldo con el punto como cayó.
 */
function osrmDe(ctx: Contexto): string | null {
  return ctx.config.osrm.url ?? null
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
 * Lo que le pasa a cada camión. Los tres primeros (por hora de citación) tienen su guion: algo pasa temprano (si la
 * demo arranca a media mañana, ya pasó: se ve en la historia y deja su rastro, como un atraso que se arrastra, un corte
 * de señal recuperado o un "no pude") y algo pasa en los próximos minutos con la demo andando (detenido, desvío, corte
 * de señal, batería baja). Si salen antes de la citación (los pasos sueltos a primera hora), lo de "ahora" pasa en
 * cuanto están en la calle. Los demás (el de la tarde): una demora.
 */
export function repartirIncidentes(citaciones: number[], hora: number, azar: Azar): GuionIncidentes[] {
  const orden = citaciones.map((c, i) => ({ c, i })).sort((x, y) => x.c - y.c || x.i - y.i)
  if (!orden.length) return []
  const primeros = orden.filter((x) => x.c <= orden[0].c + 60 * MIN).slice(0, 3)
  const guiones: GuionIncidentes[] = citaciones.map((c) => ({ demora: { desde: c + 100 * MIN, extraMin: azar.entre(22, 30) }, peaje: true }))
  const [A, B, C] = primeros.map((x) => x.i)
  const cit = (i: number) => citaciones[i]
  /** "Ahora" para un camión: lo que diga `minutos` desde la hora de la demo, pero ya en la calle (pasada su salida). */
  const enVivo = (i: number, minutos: number, enCalle: number) => Math.max(hora + minutos * MIN, cit(i) + enCalle * MIN)
  if (A != null) {
    guiones[A] = {
      demora: { desde: cit(A) + 80 * MIN, extraMin: azar.entre(28, 36) },
      detenido: { desde: enVivo(A, 3, 75), minutos: azar.entre(17, 21) },
      noPude: { desde: enVivo(A, 35, 150) },
    }
  }
  if (B != null) {
    guiones[B] = {
      corte: { desde: cit(B) + 110 * MIN, minutos: azar.entre(11, 14) },
      desvio: { desde: enVivo(B, 5, 70), metros: azar.entre(950, 1250) },
      bateriaBaja: { cruza: enVivo(B, 22, 95) },
      // Una entrega sin la foto del remito (no se lo firmaron): el aviso llega a En vivo con la demo andando.
      sinFoto: { desde: enVivo(B, 30, 110) },
      peaje: true,
    }
  }
  if (C != null) {
    guiones[C] = { tarde: true, noPude: { desde: cit(C) + 140 * MIN }, corte: { desde: enVivo(C, 13, 80), minutos: azar.entre(12, 15) }, peaje: true }
  } else if (A != null) {
    // Con dos en la calle, el primero carga también lo del tercero que falta.
    guiones[A] = { ...guiones[A], corte: { desde: enVivo(A, 13, 90), minutos: azar.entre(12, 15) }, tarde: true }
  }
  return guiones
}

export type ResultadoViaje = { camiones: number; enViaje: number; hora: number; ms: number }

/** Lo que necesita el simulador de cada jornada confirmada de un plan: su plan, sus paradas en orden y sus remitos. */
async function entradasDelPlan(ctx: Contexto, plan: typeof planes.$inferSelect, filas: { j: typeof jornadas.$inferSelect; vehiculo: string }[]): Promise<EntradaCamion[]> {
  const db = ctx.database.db
  const [dep] = await db.select().from(depositos).where(eq(depositos.id, plan.depositoId ?? -1))
  const deposito = dep ?? (await db.select().from(depositos).orderBy(asc(depositos.id)).limit(1))[0]
  const ids = filas.map((f) => f.j.id)
  const ps = ids.length
    ? await db
        .select({ p: paradas, d: destinos })
        .from(paradas)
        .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
        .where(inArray(paradas.jornadaId, ids))
        .orderBy(asc(paradas.vuelta), asc(paradas.orden))
    : []
  const rem = ps.length
    ? await db
        .select({ id: pedidos.id, paradaId: pedidos.paradaId, bultos: pedidos.bultos, nombre: pedidos.nombre, cliente: pedidos.clienteNombre })
        .from(pedidos)
        .where(and(inArray(pedidos.paradaId, ps.map((x) => x.p.id)), ne(pedidos.estado, 'anulado')))
        .orderBy(asc(pedidos.nombre))
    : []
  return filas.map((f) => ({
    jornadaId: f.j.id,
    codigo: f.j.codigo ?? '',
    vehiculo: f.vehiculo,
    fecha: plan.fecha,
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
          remitosDetalle: suyos.map((r) => ({ id: r.id, nombre: r.nombre, bultos: r.bultos })),
          cliente: suyos[0]?.cliente || x.d.nombre,
          direccion: x.d.direccion,
        }
      }),
  }))
}

/** Las jornadas confirmadas de un plan (con el nombre del vehículo), por hora de citación. */
function confirmadasDe(ctx: Contexto, planId: number) {
  return ctx.database.db
    .select({ j: jornadas, vehiculo: vehiculos.nombre })
    .from(jornadas)
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .where(and(eq(jornadas.planId, planId), eq(jornadas.origen, 'tms'), eq(jornadas.estado, 'confirmada')))
    .orderBy(asc(jornadas.inicioMin), asc(jornadas.id))
}

/**
 * Pone en la calle los camiones confirmados de hoy que todavía no tienen simulador. Si todavía no salió ninguno, el
 * reloj de la demo va a media mañana: lo de la mañana se pone al día de una vez y desde ahí sigue en vivo.
 */
export async function camionesEnViaje(base: BaseDemo, semilla: number, o: { fecha: string; hora?: number }): Promise<ResultadoViaje> {
  const t0 = Date.now()
  const { ctx, reloj, simulador } = base
  const db = ctx.database.db
  const azar = crearAzar(semilla)
  const [plan] = await db.select().from(planes).where(eq(planes.fecha, o.fecha))
  if (!plan) throw new ErrorDemo(409, 'No hay un plan de hoy en la demo: tocá "Armar el día" primero.')
  const ya = new Set(simulador.camiones.map((c) => c.jornadaId))
  const nuevas = (await confirmadasDe(ctx, plan.id)).filter((f) => !ya.has(f.j.id) && f.j.codigo)
  if (!nuevas.length) throw new ErrorDemo(409, 'No hay camiones confirmados esperando para salir: armá el día primero.')
  await dibujarPlan(ctx, plan.id)

  // La hora de la demo: si todavía no salió nadie, media mañana (los primeros ya hicieron un par de entregas). Con
  // camiones andando (del simulador, o uno que arrancó alguien desde la app del chofer), la de ahora: no se vuelve
  // atrás, y tampoco se adelanta (lo que marcó el teléfono quedaría en el pasado de golpe).
  const [andando] = await db.select({ id: jornadas.id }).from(jornadas).where(and(eq(jornadas.planId, plan.id), eq(jornadas.estado, 'en_curso'))).limit(1)
  const mediaManana = instanteBA(o.fecha, HORA_DEMO_MIN + azar.entre(0, 12)).getTime()
  const hora = o.hora ?? (ya.size || andando ? reloj.ahoraMs() : mediaManana)
  const seguia = !reloj.pausado
  reloj.pausar()
  reloj.fijar(hora)
  reloj.tope = instanteBA(o.fecha, 23 * 60 + 55).getTime()

  const guiones = repartirIncidentes(
    nuevas.map((f) => instanteBA(o.fecha, f.j.inicioMin).getTime()),
    hora,
    azar,
  )
  const choferes = azar.mezclar([...CHOFERES])
  const camiones: CamionSim[] = []
  for (const [i, e] of (await entradasDelPlan(ctx, plan, nuevas)).entries()) {
    if (!e.paradas.length) continue
    camiones.push(await armarCamion(e, guiones[i], ctx.motor, crearAzar(semilla * 31 + e.jornadaId), choferes[i % choferes.length]))
  }
  // Los rastreadores GPS (la demo muestra las dos fuentes), antes de guardar los camiones: van en su itinerario.
  await ponerRastreadores(ctx, camiones, hora, crearAzar(semilla * 17))
  await simulador.agregar(camiones)
  await simulador.ponerAlDia(hora)
  if (seguia) reloj.reanudar()
  // En la calle: los citados antes de esta hora (el de la tarde todavía no).
  const enViaje = nuevas.filter((f) => camiones.some((c) => c.jornadaId === f.j.id) && instanteBA(o.fecha, f.j.inicioMin).getTime() <= hora).length
  ctx.log.info(`Camiones en viaje en la demo: ${camiones.length} (${enViaje} ya en la calle), reloj a las ${new Date(hora).toISOString()}.`)
  return { camiones: camiones.length, enViaje, hora, ms: Date.now() - t0 }
}

/**
 * Los rastreadores de la demo en los camiones que salen: el primero en salir lleva uno por OsmAnd que se queda sin
 * batería con la demo andando (el teléfono cubre y En vivo avisa "no manda nada"); el que va a quedarse sin señal en el
 * teléfono, uno por Traccar (sigue a la vista: la posición sale del rastreador). Se los dan al cargar en el depósito
 * (unos minutos después de llegar). El que sobra queda en el depósito, para asignarlo a mano.
 */
async function ponerRastreadores(ctx: Contexto, camiones: CamionSim[], hora: number, azar: Azar): Promise<void> {
  await asegurarRastreadoresDemo(ctx)
  const db = ctx.database.db
  const ocupados = new Set((await db.select({ id: rastreadorAsignaciones.rastreadorId }).from(rastreadorAsignaciones).where(isNull(rastreadorAsignaciones.hasta))).map((x) => x.id))
  const libres = (await db.select().from(rastreadores).where(eq(rastreadores.activo, true)).orderBy(asc(rastreadores.id))).filter((r) => !ocupados.has(r.id))
  const deCatalogo = (r: (typeof libres)[number]) => RASTREADORES_DEMO.find((x) => x.identificador === r.identificador)
  const porOsmand = libres.find((r) => deCatalogo(r)?.via === 'osmand')
  const porTraccar = libres.find((r) => deCatalogo(r)?.via === 'traccar')
  const enOrden = [...camiones].sort((a, b) => a.inicio - b.inicio)
  const primero = enOrden[0]
  // El del corte de señal del teléfono con la demo andando (si no, el segundo en salir).
  const sinSenal = enOrden.find((c) => c !== primero && c.incidentes.some((i) => i.tipo === 'corte' && i.ts > hora)) ?? enOrden[1]
  const elegidos: [CamionSim | undefined, typeof porOsmand, boolean][] = [
    [primero, porOsmand, true],
    [sinSenal, porTraccar, false],
  ]
  for (const [c, r, seApaga] of elegidos) {
    if (!c || !r) continue
    const cat = deCatalogo(r)
    const desde = c.inicio + azar.entre(2, 5) * MIN
    // Se queda sin batería unos minutos después de que arranca la demo, si el camión todavía anda por ahí.
    const apagaEn = seApaga ? Math.max(hora + azar.entre(8, 11) * MIN, desde + 60 * MIN) : null
    const apaga = apagaEn != null && apagaEn < c.fin - 30 * MIN ? apagaEn : null
    c.rastreador = { id: r.id, nombre: r.nombre, identificador: r.identificador, via: cat?.via ?? 'traccar', protocolo: cat?.protocolo ?? null, desde, puntos: armarRastreador(c, { desde, apagaEn: apaga }, azar) }
    if (apaga != null) {
      c.incidentes.push({ tipo: 'rastreador', ts: Math.round(apaga), texto: `Al rastreador ${r.nombre} del ${c.vehiculo} se le acaba la batería (sigue el teléfono)` })
      c.incidentes.sort((x, y) => x.ts - y.ts)
    }
    await asignarRastreador(ctx, { jornadaId: c.jornadaId, rastreadorId: r.id, quien: { usuarioId: null, nombre: 'Demo' }, desde: new Date(desde) })
  }
}

// ───────────────────────────── La historia (para Costos) ─────────────────────────────

/** Los `n` días hábiles anteriores a `fecha`, del más viejo al más nuevo. */
export function diasHabilesAntes(fecha: string, n: number): string[] {
  const dias: string[] = []
  const d = new Date(`${fecha}T12:00:00Z`)
  while (dias.length < n) {
    d.setUTCDate(d.getUTCDate() - 1)
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dias.unshift(d.toISOString().slice(0, 10))
  }
  return dias
}

/** Una marca del itinerario, como la recibe el servidor de la app del chofer (procesarOperacion). */
export function opDelChofer(o: OpSim): OpServidor | null {
  const m = /^\/api\/chofer\/(?:paradas\/(\d+)\/)?([a-z-]+)$/.exec(o.ruta)
  // Las fotos sueltas no son marcas (van por guardarFotoDeParada).
  if (!m || m[2] === 'fotos') return null
  const tipo = m[2] === 'no-entregada' ? 'no_entregada' : m[2] === 'gastos' ? 'gasto' : m[2]
  return { ...o.cuerpo, tipo, ...(m[1] ? { paradaId: Number(m[1]) } : {}) } as unknown as OpServidor
}

/** Lo que le pasa a un camión en un día de la historia (al azar: una demora, un "no pude", un peaje…). */
function guionDeHistoria(azar: Azar, citacion: number): GuionIncidentes {
  const g: GuionIncidentes = {}
  if (azar.chance(0.35)) g.demora = { desde: citacion + azar.entre(80, 260) * MIN, extraMin: azar.entre(25, 50) }
  if (azar.chance(0.2)) g.noPude = { desde: citacion + azar.entre(80, 320) * MIN }
  if (azar.chance(0.45)) g.peaje = true
  if (azar.chance(0.1)) g.tarde = true
  if (azar.chance(0.12)) g.detenido = { desde: citacion + azar.entre(120, 300) * MIN, minutos: azar.entre(16, 25) }
  if (azar.chance(0.1)) g.sinFoto = { desde: citacion + azar.entre(90, 300) * MIN }
  return g
}

export type ResultadoHistoria = { dias: number; jornadas: number; ms: number }

/**
 * Los días hábiles anteriores de la demo, como si el TMS se hubiera usado (para que Costos no esté vacío): cada día,
 * pedidos (algunos de clientes que ya compraron), el plan sugerido y confirmado con 3 o 4 camiones, y el día entero
 * hecho (las posiciones van directo a la base; las marcas, por el mismo servicio que la app del chofer). Lo que no se
 * entregó un día se vuelve a ofrecer al siguiente. Lo pendiente de hoy no se toca. Un día que ya tiene su plan se salta.
 */
export async function historia(
  base: BaseDemo,
  usuario: UsuarioSesion,
  semilla: number,
  o: { hasta: string; dias: number; alAvanzar?: (hechos: number, total: number) => void; cancelado?: () => boolean },
): Promise<ResultadoHistoria> {
  const t0 = Date.now()
  const { ctx, odoo } = base
  const db = ctx.database.db
  await base.espejar(usuario)
  const autor: Autor = { usuario }
  const fechas = diasHabilesAntes(o.hasta, o.dias)
  const azar = crearAzar(semilla)
  const choferes = azar.mezclar([...CHOFERES])
  const corta = () => o.cancelado?.() || seEstaCerrando(ctx)
  // Un optimizador cortito para la historia (después vuelve a lo que estaba).
  const antes = await leerParametros(db)
  await guardarParametros(db, { optimizarMs: 450 }, usuario.id)
  let dias = 0
  let hechas = 0
  let hojaHistoria: Buffer | null = null
  try {
    for (const [i, fecha] of fechas.entries()) {
      if (corta()) break
      const [ya] = await db.select({ id: planes.id }).from(planes).where(and(eq(planes.fecha, fecha), ne(planes.estado, 'borrador')))
      if (ya) {
        o.alAvanzar?.(i + 1, fechas.length)
        continue
      }
      // Lo pendiente de otro día (hoy) no se mezcla: sus clientes y expresos no compran este día.
      const pend = await db.select({ id: pedidos.id, cliente: pedidos.clienteNombre, expreso: pedidos.expreso }).from(pedidos).where(eq(pedidos.estado, 'pendiente'))
      const evitar = new Set(pend.flatMap((p) => [p.cliente, p.expreso ?? '']).filter(Boolean))
      const yaPendientes = new Set(pend.map((p) => p.id))
      await inventarPedidos(odoo, azar, { fecha, cantidad: azar.entre(24, 34), osrmUrl: osrmDe(ctx), reusar: 0.55, evitar, mismoDia: true, log: ctx.log })
      await sincronizarOdoo(db, odoo, ctx.log, 'demo-historia')
      await ubicarPendientes(ctx)
      // Los destinos de ese día: lo nuevo, y lo que no se pudo entregar antes (se vuelve a llevar).
      const delDia = await db
        .select({ id: pedidos.id, destinoId: pedidos.destinoId, estado: pedidos.estado, cliente: pedidos.clienteNombre, expreso: pedidos.expreso })
        .from(pedidos)
        .where(and(inArray(pedidos.estado, ['pendiente', 'no_entregado']), sql`${pedidos.destinoId} is not null`))
      const destinoIds = [...new Set(delDia.filter((p) => (p.estado === 'pendiente' ? !yaPendientes.has(p.id) : !evitar.has(p.cliente) && !evitar.has(p.expreso ?? ''))).map((p) => p.destinoId!))]
      if (!destinoIds.length) continue

      let dia = await cargarDia(db, fecha, usuario.id)
      const flota = await db.select({ id: vehiculos.id, nombre: vehiculos.nombre }).from(vehiculos).where(and(eq(vehiculos.activo, true), eq(vehiculos.esRetiro, false))).orderBy(asc(vehiculos.id))
      const orden = [...PREFERIDOS.map((n) => flota.find((v) => v.nombre === n)).filter((v) => !!v), ...flota.filter((v) => !PREFERIDOS.includes(v.nombre))]
      for (const v of orden.slice(0, 3)) await agregarJornada(ctx, fecha, v.id, autor)
      let propuesta = await sugerir(ctx, fecha, { modo: 'completar', destinoIds }, autor)
      dia = await cargarDia(db, fecha, usuario.id)
      await guardarAsignacion(ctx, fecha, dia.plan.version, propuesta.asignacion, autor)
      if (propuesta.sinAsignar.length && orden[3]) {
        await agregarJornada(ctx, fecha, orden[3].id, autor)
        propuesta = await sugerir(ctx, fecha, { modo: 'completar', destinoIds }, autor)
        dia = await cargarDia(db, fecha, usuario.id)
        await guardarAsignacion(ctx, fecha, dia.plan.version, propuesta.asignacion, autor)
      }
      dia = await cargarDia(db, fecha, usuario.id)
      for (const j of dia.jornadas) if (!dia.dto.paradas.some((p) => p.jornadaId === j.id)) await quitarJornada(ctx, fecha, j.id, autor)
      dia = await cargarDia(db, fecha, usuario.id)
      if (!dia.jornadas.length) continue
      await confirmarPlan(ctx, fecha, dia.plan.version, autor)

      // El día entero, hecho.
      const [plan] = await db.select().from(planes).where(eq(planes.fecha, fecha))
      const filas = await confirmadasDe(ctx, plan.id)
      for (const [k, e] of (await entradasDelPlan(ctx, plan, filas)).entries()) {
        if (corta()) break
        if (!e.paradas.length) continue
        const chofer = choferes[(i + k) % choferes.length]
        const c = await armarCamion(e, guionDeHistoria(azar, instanteBA(fecha, e.inicioMin).getTime()), ctx.motor, crearAzar(semilla * 7 + e.jornadaId), chofer)
        await db.update(jornadas).set({ choferNombre: chofer }).where(eq(jornadas.id, e.jornadaId))
        // Un punto cada ~24 s alcanza para el recorrido y los km de lo real.
        const puntos = c.puntos.filter((_, n) => n % 2 === 0 || n === c.puntos.length - 1)
        for (let n = 0; n < puntos.length; n += 500) {
          await db
            .insert(posiciones)
            .values(puntos.slice(n, n + 500).map(([ts, lat, lng, velocidad, rumbo, precision, bateria]) => ({ jornadaId: e.jornadaId, ts: new Date(ts), lat, lng, velocidad, rumbo, precision, bateria, recibido: new Date(ts + 1_500) })))
            .onConflictDoNothing()
        }
        // La foto del remito de las entregas de la historia: una sola hoja (hecha una vez), en un archivo por camión y día
        // que comparten sus entregas. Nadie las mira una por una en Costos, y así la demo no tarda ni ocupa de más.
        let hojaDelDia: { archivo: string; bytes: number } | null = null
        const fotosDelDia: (typeof fotosParadas.$inferInsert)[] = []
        for (const op of c.ops) {
          if (op.foto) {
            hojaHistoria ??= remitoFalso({ ...op.foto, alto: 640 })
            hojaDelDia ??= await guardarBytesDeFoto(ctx, e.jornadaId, 'remito-historia', hojaHistoria).catch(() => null)
            const d = op.cuerpo as { opId: string; orden: number; paradaId: number }
            if (hojaDelDia) fotosDelDia.push({ jornadaId: e.jornadaId, paradaId: d.paradaId, opId: d.opId, orden: d.orden, tipo: 'entrega', archivo: hojaDelDia.archivo, bytes: hojaDelDia.bytes, ts: new Date(op.ts) })
            continue
          }
          const x = opDelChofer(op)
          if (!x) continue
          await procesarOperacion(ctx, e.jornadaId, x, null, {}).catch((err) => ctx.log.warn(`Historia de la demo: ${op.ruta} (${fecha}): ${(err as Error).message}`))
        }
        // Todas las fotos del camión de una vez (las entregas ya están: las fotos van detrás).
        if (fotosDelDia.length) await db.insert(fotosParadas).values(fotosDelDia).onConflictDoNothing()
        hechas++
      }
      dias++
      o.alAvanzar?.(i + 1, fechas.length)
    }
  } finally {
    await guardarParametros(db, { optimizarMs: antes.optimizarMs }, usuario.id).catch(() => {})
  }
  ctx.log.info(`Historia de la demo: ${dias} días, ${hechas} jornadas (${Math.round((Date.now() - t0) / 1000)} s).`)
  return { dias, jornadas: hechas, ms: Date.now() - t0 }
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
