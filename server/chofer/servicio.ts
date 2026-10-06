/**
 * La app del chofer del lado del servidor: lo que ve (su jornada) y lo que hace (iniciar, llegué,
 * entregué, no pude, gastos, posiciones, terminé).
 *
 * Todo es idempotente: cada acción trae un id generado en el teléfono y la hora del teléfono (la app
 * funciona sin señal y manda la cola después). La primera vez se aplica y se guarda el resultado en
 * `operaciones_chofer`; si vuelve a llegar, se responde lo mismo sin tocar nada. Las posiciones no
 * pasan por esa tabla: el índice único (jornada, celular, hora) ya las deduplica.
 */
import { and, asc, eq, gt, gte, inArray, isNotNull, lt, lte, max, min, ne, notInArray, sql } from 'drizzle-orm'
import { revocarDispositivos } from '../auth'
import { ahoraDe, type ChoferSesion, type Contexto } from '../contexto'
import type { Db, Executor, Tx } from '../db/client'
import { depositos, destinos, dispositivos, eventos, gastos, jornadas, latidos, operacionesChofer, paradas, pedidos, planes, posiciones, transportistas, vehiculos } from '../db/schema'
import { seguimiento } from '../vivo/seguimiento'
import { trazaUnica } from '../../shared/seguimiento'
import { enSegundoPlano } from '../trabajos'
import {
  aprenderAtencion,
  calcularReal,
  CERRADAS,
  CIERRE_DEL_DIA_MIN,
  estaCerrada,
  MARGEN_TERMINE_MIN,
  metrosEntre,
  metrosRecorridos,
  minutosEntre,
  MOTIVO_SIN_MARCAR,
  textoMotivo,
  ventanaDeLaJornada,
  type EstadoParadaChofer,
  type JornadaReal,
  type MiJornada,
  type MotivoNoEntrega,
  type ParadaChofer,
  type PosicionChofer,
  type SinFotoRemito,
  type TipoGastoChofer,
} from '../../shared/chofer'
import { fechaBA, hhmm, instanteBA } from '../../shared/tiempo'
import { avisarSinFoto, ErrorChofer, filasDeFotos, fotosParaChofer, guardarFoto, guardarFotosDeMarca } from './fotos'
import { anotarEscrituras, escribirPendientesEnOdoo } from './odoo'

// ───────────────────────────── Mi jornada ─────────────────────────────

async function depositoDelPlan(db: Executor, depositoId: number | null) {
  const filas = await db.select().from(depositos)
  return filas.find((d) => d.id === depositoId) ?? filas.find((d) => d.principal) ?? filas[0] ?? null
}

export async function cargarMiJornada(db: Db, jornadaId: number): Promise<MiJornada> {
  const [fila] = await db
    .select({ j: jornadas, fecha: planes.fecha, depositoId: planes.depositoId, vehiculo: vehiculos.nombre, patente: vehiculos.patente, transportista: transportistas.nombre })
    .from(jornadas)
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(eq(jornadas.id, jornadaId))
  if (!fila) throw new ErrorChofer(404, 'No encontré tu jornada.')
  const { j } = fila
  const dep = await depositoDelPlan(db, fila.depositoId)

  const filasParadas = await db
    .select({ p: paradas, d: destinos })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(eq(paradas.jornadaId, jornadaId))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))
  const ids = filasParadas.map((f) => f.p.id)
  // Lo que Odoo anuló no se entrega: no se lista ni suma bultos (tampoco va en la hoja de carga).
  const remitos = ids.length
    ? await db
        .select()
        .from(pedidos)
        .where(and(inArray(pedidos.paradaId, ids), ne(pedidos.estado, 'anulado')))
        .orderBy(asc(pedidos.nombre))
    : []
  const fotosDe = await filasDeFotos(db, ids)

  const lista: ParadaChofer[] = filasParadas.map(({ p, d }) => {
    const r = remitos.filter((x) => x.paradaId === p.id)
    const fotos = fotosParaChofer(p, fotosDe.get(p.id) ?? [])
    return {
      id: p.id,
      vuelta: p.vuelta,
      orden: p.orden,
      estado: p.estado,
      etaLlegada: p.etaLlegada,
      etaSalida: p.etaSalida,
      ventanas: d.ventanas,
      destino: { id: d.id, nombre: d.nombre, direccion: d.direccion, localidad: d.localidad, lat: d.lat, lng: d.lng, telefono: d.telefono, notas: d.notas, esExpreso: d.esExpreso },
      remitos: r.map((x) => ({ id: x.id, nombre: x.nombre, bultos: x.bultos, cliente: x.clienteNombre, expreso: x.expreso, observaciones: x.observaciones, estado: x.estado })),
      bultos: r.reduce((s, x) => s + x.bultos, 0),
      llegadaReal: p.llegadaReal?.toISOString() ?? null,
      salidaReal: p.salidaReal?.toISOString() ?? null,
      receptor: p.receptor,
      motivo: p.motivo,
      nota: p.nota,
      bultosEntregados: p.bultosEntregados,
      conFoto: fotos.length > 0,
      fotos,
      fotosEsperadas: p.fotosEsperadas,
      sinFoto: p.sinFoto ?? null,
    }
  })

  const numeros = [...new Set(lista.map((p) => p.vuelta))].sort((a, b) => a - b)
  const vueltasPlan = j.plan?.vueltas ?? []
  const misGastos = await db.select().from(gastos).where(eq(gastos.jornadaId, jornadaId)).orderBy(asc(gastos.creado))

  return {
    id: j.id,
    fecha: fila.fecha,
    estado: j.estado,
    color: j.color,
    vehiculo: { nombre: fila.vehiculo, patente: fila.patente },
    transportista: fila.transportista,
    choferNombre: j.choferNombre,
    inicioMin: j.inicioMin,
    cargaMin: j.cargaMin,
    pagasMin: j.pagasMin,
    finModo: j.finModo,
    planFin: j.plan?.fin ?? null,
    regresoNoPagoMin: j.plan?.regresoNoPagoMin ?? 0,
    inicioReal: j.inicioReal?.toISOString() ?? null,
    finReal: j.finReal?.toISOString() ?? null,
    deposito: dep ? { nombre: dep.nombre, direccion: dep.direccion, lat: dep.lat, lng: dep.lng } : { nombre: 'Depósito', direccion: '', lat: -34.6383, lng: -58.3547 },
    vueltas: numeros.map((n, i) => {
      const vp = vueltasPlan.find((v) => v.numero === n) ?? vueltasPlan[i]
      return { numero: n, salida: vp?.salida ?? null, regreso: vp?.regreso ?? null, paradas: lista.filter((p) => p.vuelta === n) }
    }),
    gastos: misGastos.map((g) => ({ id: g.id, tipo: g.tipo, importe: g.importe, nota: g.nota, ts: g.creado.toISOString(), conFoto: !!g.comprobante })),
    geometria: j.geometria,
    real: j.real,
    servidor: new Date().toISOString(),
    marcas: (({ desde, hasta }) => ({ desde: desde.toISOString(), hasta: hasta.toISOString() }))(ventanaDeLaJornada(fila.fecha, j.inicioMin)),
  }
}

// ───────────────────────────── Operaciones ─────────────────────────────

type Coordenadas = { lat?: number | null; lng?: number | null; precision?: number | null }
type OpBase = Coordenadas & { id: string; ts: number }

export type OpServidor =
  | (OpBase & { tipo: 'iniciar' })
  | (OpBase & { tipo: 'llegue'; paradaId: number })
  | (OpBase & {
      tipo: 'entregada'
      paradaId: number
      bultosEntregados?: number | null
      receptor?: string | null
      nota?: string | null
      remitosNoEntregados?: number[]
      /** Cuántas fotos del remito manda aparte (la app nueva siempre lo dice; la vieja, no). */
      fotos?: number
      /** Sin fotos: por qué. */
      sinFoto?: SinFotoRemito | null
    })
  | (OpBase & { tipo: 'no_entregada'; paradaId: number; motivo: MotivoNoEntrega; nota?: string | null; fotos?: number })
  | (OpBase & { tipo: 'gasto'; gasto: TipoGastoChofer; importe: number; nota?: string | null })
  | (OpBase & { tipo: 'terminar' })

export type ResultadoOp = { ok: true; repetida: boolean; estado?: string; paradaId?: number; gastoId?: number; real?: JornadaReal | null }

/** Lo que hay que avisar cuando la transacción ya se guardó (bus en vivo, Odoo). */
type Efectos = {
  paradas: { paradaId: number; estado: string; ts: Date; nombre: string; motivo?: string | null }[]
  /** Entregas que se cerraron sin la foto del remito (aviso a logística). */
  sinFoto?: { nombre: string; sinFoto: SinFotoRemito; ts: Date }[]
  jornada?: { estado: string; ts: Date }
  odooParadas: number[]
  cerrarOdoo: boolean
  /** Se anotó algo para escribir en Odoo (server/chofer/odoo.ts). */
  odooAnotado?: boolean
}

/** Desfase del reloj del teléfono que se corrige: menos que esto es el ruido de la red. */
const DESFASE_MINIMO_MS = 2 * 60_000
/** Más que esto no es un reloj corrido (es otra fecha, otra zona): no se usa. */
const DESFASE_MAXIMO_MS = 12 * 3600_000

/**
 * Hora del dispositivo. Si se sabe cuánto atrasa o adelanta su reloj (por sus latidos), se corrige; y si igual viene
 * del futuro (reloj adelantado que todavía no se midió), manda la del servidor.
 */
export function horaDispositivo(ts: number, ahora = Date.now(), desfaseMs: number | null = null): Date {
  const d = desfaseMs ?? 0
  const corregida = Math.abs(d) >= DESFASE_MINIMO_MS && Math.abs(d) <= DESFASE_MAXIMO_MS ? ts + d : ts
  return new Date(corregida > ahora + 5 * 60_000 ? ahora : corregida)
}

type FilaJornada = typeof jornadas.$inferSelect
type FilaParada = typeof paradas.$inferSelect
type JornadaConFecha = FilaJornada & { fecha: string; depositoId: number | null }

const diaMes = (fecha: string) => `${fecha.slice(8, 10)}/${fecha.slice(5, 7)}`

async function jornadaParaEscribir(tx: Tx, jornadaId: number): Promise<JornadaConFecha> {
  // FOR UPDATE: dos teléfonos con el mismo código no se pisan.
  const [f] = await tx
    .select({ j: jornadas, fecha: planes.fecha, depositoId: planes.depositoId })
    .from(jornadas)
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .where(eq(jornadas.id, jornadaId))
    .for('update', { of: jornadas })
  if (!f) throw new ErrorChofer(404, 'No encontré tu jornada.')
  // 401 y no 409: la app guarda lo que tiene en la cola y pide el código otra vez (al reconfirmar, entra y lo manda).
  if (f.j.estado === 'borrador') throw new ErrorChofer(401, 'Logística está cambiando tu ruta. Cuando la confirme, volvé a entrar con el código: lo que marcaste quedó guardado en el teléfono.')
  if (f.j.estado === 'cancelada') throw new ErrorChofer(409, 'Esta jornada ya no está activa. Hablá con logística.')
  return { ...f.j, fecha: f.fecha, depositoId: f.depositoId }
}

async function paradaDeJornada(tx: Tx, jornadaId: number, paradaId: number): Promise<FilaParada & { nombre: string; destinoId: number; atencionAprendidaMin: number | null }> {
  const [f] = await tx
    .select({ p: paradas, nombre: destinos.nombre, atencionAprendidaMin: destinos.atencionAprendidaMin })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(and(eq(paradas.id, paradaId), eq(paradas.jornadaId, jornadaId)))
    .for('update', { of: paradas })
  if (!f) throw new ErrorChofer(404, 'Esa parada no es de tu jornada.')
  return { ...f.p, nombre: f.nombre, atencionAprendidaMin: f.atencionAprendidaMin }
}

/** El chofer se olvidó de tocar "Iniciar" y ya está entregando: la jornada arranca con la primera acción. */
async function iniciarSiHaceFalta<J extends FilaJornada>(tx: Tx, j: J, ts: Date, ef: Efectos): Promise<J> {
  if (j.estado !== 'confirmada') return j
  const [nueva] = await tx.update(jornadas).set({ estado: 'en_curso', inicioReal: j.inicioReal ?? ts }).where(eq(jornadas.id, j.id)).returning()
  const ids = (await tx.select({ id: paradas.id }).from(paradas).where(eq(paradas.jornadaId, j.id))).map((x) => x.id)
  if (ids.length) await tx.update(pedidos).set({ estado: 'en_ruta', actualizado: new Date() }).where(and(inArray(pedidos.paradaId, ids), inArray(pedidos.estado, ['pendiente', 'planificado'])))
  await tx.update(planes).set({ estado: 'en_curso' }).where(and(eq(planes.id, j.planId), eq(planes.estado, 'confirmado')))
  ef.jornada = { estado: 'en_curso', ts }
  return { ...j, ...nueva }
}

/** La próxima parada sin cerrar (en el orden del plan) queda "en camino"; las demás abiertas, pendientes. */
async function marcarProxima(tx: Tx, jornadaId: number): Promise<void> {
  const abiertas = await tx
    .select({ id: paradas.id, estado: paradas.estado })
    .from(paradas)
    .where(and(eq(paradas.jornadaId, jornadaId), notInArray(paradas.estado, [...CERRADAS])))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))
  if (abiertas.some((p) => p.estado === 'en_destino')) return
  const proxima = abiertas[0]
  const otras = abiertas.filter((p) => p.id !== proxima?.id && p.estado === 'en_camino').map((p) => p.id)
  if (otras.length) await tx.update(paradas).set({ estado: 'pendiente' }).where(inArray(paradas.id, otras))
  if (proxima && proxima.estado !== 'en_camino') await tx.update(paradas).set({ estado: 'en_camino' }).where(eq(paradas.id, proxima.id))
}

async function bitacora(tx: Executor, jornadaId: number, tipo: string, entidad: string | null, entidadId: number | null, datos: unknown) {
  await tx.insert(eventos).values({ jornadaId, tipo, entidad, entidadId: entidadId == null ? null : String(entidadId), datos })
}

function coords(op: Coordenadas) {
  return op.lat != null && op.lng != null ? { latReal: op.lat, lngReal: op.lng } : {}
}

/**
 * ¿Esa parada ya se cerró con una marca MÁS NUEVA (otra entrega o "no pude", con la hora del teléfono posterior)?
 * Pasa con dos teléfonos en la misma jornada, o con uno que se quedó sin batería con la cola llena: lo que llega
 * último no es lo último que pasó. Lo viejo no pisa lo nuevo (ni en los remitos ni en Odoo).
 */
async function hayMarcaMasNueva(tx: Tx, jornadaId: number, paradaId: number, opId: string, ts: Date): Promise<boolean> {
  const [otra] = await tx
    .select({ id: operacionesChofer.id })
    .from(operacionesChofer)
    .where(
      and(
        eq(operacionesChofer.jornadaId, jornadaId),
        eq(operacionesChofer.paradaId, paradaId),
        inArray(operacionesChofer.tipo, ['entregada', 'no_entregada']),
        ne(operacionesChofer.id, opId),
        gt(operacionesChofer.ts, ts),
        isNotNull(operacionesChofer.resultado),
      ),
    )
    .limit(1)
  return !!otra
}

/**
 * La última marca real de una jornada hasta `hasta` (el cierre de su día, o la hora de un "Terminé"): cuándo se liberó
 * el camión si el chofer no tocó "Terminé" a tiempo. Es la más nueva de las salidas y llegadas de sus paradas (si
 * entregó en A a las 10 y llegó a B a las 12 y se quedó sin batería, estuvo hasta las 12); si no marcó ninguna, la
 * última posición del GPS (o el inicio). Con fin en el depósito, si el GPS lo muestra volviendo al depósito después
 * de la última parada, la primera posición ahí.
 *
 * El GPS es el del camión aunque hayan mandado dos celulares (trazaUnica, como lo real y el seguimiento): el que quedó
 * olvidado en el depósito no hace que el camión "vuelva" apenas terminó la última parada, ni estira el fin hasta que se
 * le acabó la batería.
 */
export async function ultimaMarcaReal(db: Executor, j: Pick<JornadaConFecha, 'id' | 'inicioReal' | 'finModo' | 'depositoId'>, hasta: Date): Promise<Date | null> {
  const [{ salida }] = await db
    .select({ salida: max(paradas.salidaReal) })
    .from(paradas)
    .where(and(eq(paradas.jornadaId, j.id), lte(paradas.salidaReal, hasta)))
  const [{ llegada }] = await db
    .select({ llegada: max(paradas.llegadaReal) })
    .from(paradas)
    .where(and(eq(paradas.jornadaId, j.id), lte(paradas.llegadaReal, hasta)))
  const ultimaParada = salida && llegada ? (salida > llegada ? salida : llegada) : (salida ?? llegada ?? null)
  if (ultimaParada && j.finModo !== 'deposito') return ultimaParada
  const dep = await depositoDelPlan(db, j.depositoId)
  if (ultimaParada && !dep) return ultimaParada
  const traza = await trazaDelCamion(db, j.id, hasta, dep)
  if (ultimaParada) {
    const enElDeposito = dep ? traza.find((p) => p.ts > ultimaParada.getTime() && metrosEntre(p, dep) <= 300) : undefined
    return enElDeposito ? new Date(enElDeposito.ts) : ultimaParada
  }
  const ultima = traza.at(-1)
  if (ultima) return new Date(ultima.ts)
  return j.inicioReal && j.inicioReal <= hasta ? j.inicioReal : null
}

/** Las posiciones de la jornada hasta `hasta`, ordenadas, con una sola traza aunque hayan mandado varios celulares. */
async function trazaDelCamion(db: Executor, jornadaId: number, hasta: Date, deposito: { lat: number; lng: number } | null) {
  const filas = await db
    .select({ ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng, precision: posiciones.precision, velocidad: posiciones.velocidad, dispositivo: posiciones.dispositivo })
    .from(posiciones)
    .where(and(eq(posiciones.jornadaId, jornadaId), lte(posiciones.ts, hasta)))
    .orderBy(asc(posiciones.ts))
  return trazaUnica(
    filas.map((p) => ({ ...p, ts: p.ts.getTime() })),
    [],
    { deposito },
  ).puntos
}

/**
 * Cierra las paradas que quedaron abiertas (no se entregaron) y pasa sus remitos a "no entregado", que Planificar
 * vuelve a ofrecer. Lo que Odoo anuló o ya entregó no se toca.
 */
async function cerrarParadasAbiertas(tx: Tx, jornadaId: number, motivo: MotivoNoEntrega, nota: string, ts: Date, ef: Efectos, avisarOdoo: boolean): Promise<number> {
  const abiertas = await tx
    .select({ id: paradas.id, nombre: destinos.nombre })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(and(eq(paradas.jornadaId, jornadaId), notInArray(paradas.estado, [...CERRADAS])))
  if (!abiertas.length) return 0
  const ids = abiertas.map((a) => a.id)
  await tx
    .update(paradas)
    .set({ estado: 'no_entregada', motivo, nota: sql`coalesce(${paradas.nota}, ${nota})`, bultosEntregados: 0 })
    .where(inArray(paradas.id, ids))
  await tx
    .update(pedidos)
    .set({ estado: 'no_entregado', actualizado: new Date() })
    .where(and(inArray(pedidos.paradaId, ids), notInArray(pedidos.estado, ['anulado', 'entregado'])))
  for (const a of abiertas) {
    ef.paradas.push({ paradaId: a.id, estado: 'no_entregada', ts, nombre: a.nombre, motivo })
    if (avisarOdoo) ef.odooParadas.push(a.id)
  }
  return abiertas.length
}

/** Si ya no quedan jornadas vivas en el plan, el plan queda cerrado. */
async function cerrarPlanSiTerminaron(tx: Tx, planId: number) {
  const [{ vivas }] = await tx
    .select({ vivas: sql<number>`count(*)::int` })
    .from(jornadas)
    .where(and(eq(jornadas.planId, planId), inArray(jornadas.estado, ['confirmada', 'en_curso'])))
  if (vivas === 0) await tx.update(planes).set({ estado: 'cerrado' }).where(and(eq(planes.id, planId), inArray(planes.estado, ['confirmado', 'en_curso'])))
}

const NOTA_SIN_MARCAR_TERMINE = 'Quedó sin marcar: el chofer tocó "Terminé" sin ninguna otra marca.'
const NOTA_SIN_MARCAR_CIERRE = 'Quedó sin marcar: la jornada no se cerró desde la app y se cerró sola al terminar el día.'

/**
 * Aplica una operación del chofer una sola vez. `foto`: las fotos que vienen adentro de la marca (la app vieja manda una
 * en la entrega, el "no pude" o el gasto; la nueva manda las de las paradas aparte, ver guardarFotoDeParada). `sesion`
 * es la del teléfono que la manda (cuánto atrasa su reloj).
 *
 * La entrega necesita la foto del remito firmado: la app nueva dice cuántas manda (`fotos`) y, si no puede sacarla, por
 * qué (`sinFoto`): la entrega se cierra igual, queda marcada "sin foto" con su motivo y En vivo recibe el aviso. Sin
 * fotos ni motivo, no se cierra (422). Una app vieja que no manda la foto ni el motivo se acepta (no se pierde la
 * entrega) y queda "sin foto: la app no la mandó". Si la parada ya tenía fotos del remito (se corrige la entrega), no
 * hace falta otra.
 *
 * La hora del teléfono se valida contra el día del plan: nada antes de 3 h de la citación (una jornada de mañana no
 * se puede empezar hoy) ni después de que cerró su día (las 4 de la mañana siguiente). Un "Terminé" tocado otro día,
 * o más de 2 h después de su última marca real y del fin del plan (se olvidó y lo tocó a la noche), cierra con la
 * última marca real, no con la hora en que se tocó. Con la jornada ya terminada entra lo que estaba en la cola de un
 * teléfono sin señal, si se hizo antes del "Terminé" del chofer (o, si se cerró sola, en su día): no importa si ese
 * teléfono quedó desconectado antes (al volver a borrador), lo que hizo el chofer no se pierde.
 */
export async function procesarOperacion(
  ctx: Contexto,
  jornadaId: number,
  op: OpServidor,
  foto?: File | File[] | null,
  sesion: Pick<ChoferSesion, 'desfaseMs'> = {},
): Promise<ResultadoOp> {
  const db = ctx.database.db
  const ts = horaDispositivo(op.ts, ahoraDe(ctx).getTime(), sesion.desfaseMs ?? null)
  const paradaId = 'paradaId' in op ? op.paradaId : null
  const ef: Efectos = { paradas: [], odooParadas: [], cerrarOdoo: false }
  const adjuntas = !foto ? [] : Array.isArray(foto) ? foto : [foto]

  const salida = await db.transaction(async (tx) => {
    const insertada = await tx
      .insert(operacionesChofer)
      .values({ id: op.id, jornadaId, tipo: op.tipo, paradaId, ts, datos: { ...op, conFoto: adjuntas.length > 0 } })
      .onConflictDoNothing()
      .returning({ id: operacionesChofer.id })
    if (!insertada.length) {
      const [ya] = await tx.select().from(operacionesChofer).where(eq(operacionesChofer.id, op.id))
      if (!ya || ya.jornadaId !== jornadaId || ya.tipo !== op.tipo) throw new ErrorChofer(409, 'Esa operación ya se registró con otros datos.')
      return { ...(ya.resultado as ResultadoOp), repetida: true }
    }
    let j = await jornadaParaEscribir(tx, jornadaId)
    const { desde, hasta } = ventanaDeLaJornada(j.fecha, j.inicioMin)
    if (ts < desde) {
      throw new ErrorChofer(409, `Tu jornada es del ${diaMes(j.fecha)} con citación a las ${hhmm(j.inicioMin)}: todavía no se puede marcar nada.`)
    }
    const fueraDelDia = ts > hasta
    if (fueraDelDia && op.tipo !== 'terminar') {
      throw new ErrorChofer(409, `Tu jornada es del ${diaMes(j.fecha)} y ese día ya cerró: esto no se registró. Avisale a logística.`)
    }
    // Jornada terminada: entra lo que se hizo antes de que el chofer tocara "Terminé" (la cola de un teléfono sin
    // señal, aunque ese teléfono haya quedado desconectado antes, al volver a borrador). Si se cerró sola, todo lo de
    // su día (ya filtrado arriba).
    const termino = j.estado === 'terminada' ? await terminoDelChofer(tx, jornadaId, op.id) : null
    if (op.tipo !== 'terminar' && termino && ts.getTime() > termino.getTime() + 60_000) {
      throw new ErrorChofer(409, 'Tu jornada ya terminó: esto no se registró. Si falta algo, avisale a logística.')
    }
    let resultado: ResultadoOp
    switch (op.tipo) {
      case 'iniciar': {
        j = await iniciarSiHaceFalta(tx, j, ts, ef)
        await marcarProxima(tx, jornadaId)
        await bitacora(tx, jornadaId, 'chofer.iniciar', 'jornada', jornadaId, { ts, ...coords(op) })
        resultado = { ok: true, repetida: false, estado: j.estado }
        break
      }
      case 'llegue': {
        j = await iniciarSiHaceFalta(tx, j, ts, ef)
        const p = await paradaDeJornada(tx, jornadaId, op.paradaId)
        if (!estaCerrada(p.estado)) {
          await tx
            .update(paradas)
            // Dos teléfonos: vale la llegada más temprana, llegue en el orden que llegue.
            .set({ estado: 'en_destino', llegadaReal: p.llegadaReal && p.llegadaReal <= ts ? p.llegadaReal : ts, ...coords(op) })
            .where(eq(paradas.id, p.id))
          // Si había otra "en camino", ya no.
          await tx.update(paradas).set({ estado: 'pendiente' }).where(and(eq(paradas.jornadaId, jornadaId), eq(paradas.estado, 'en_camino'), ne(paradas.id, p.id)))
          ef.paradas.push({ paradaId: p.id, estado: 'en_destino', ts, nombre: p.nombre })
        }
        await bitacora(tx, jornadaId, 'chofer.llegue', 'parada', p.id, { ts, ...coords(op) })
        resultado = { ok: true, repetida: false, estado: estaCerrada(p.estado) ? p.estado : 'en_destino', paradaId: p.id }
        break
      }
      case 'entregada': {
        j = await iniciarSiHaceFalta(tx, j, ts, ef)
        const p = await paradaDeJornada(tx, jornadaId, op.paradaId)
        // Las fotos del remito de esta marca: las que vienen adentro (app vieja) o las que anuncia (llegan aparte).
        const anunciadas = Math.max(op.fotos ?? 0, adjuntas.length)
        const marcaFotos = { jornadaId, paradaId: p.id, opId: op.id, tipo: 'entrega' as const, ts }
        if (await hayMarcaMasNueva(tx, jornadaId, p.id, op.id, ts)) {
          // No cambia nada, pero las fotos (la firma del remito) se guardan igual y quedan en la bitácora.
          const archivos = await guardarFotosDeMarca(ctx, tx, marcaFotos, adjuntas)
          if (anunciadas) await tx.update(paradas).set({ fotosEsperadas: p.fotosEsperadas + anunciadas }).where(eq(paradas.id, p.id))
          await bitacora(tx, jornadaId, 'chofer.marca_vieja', 'parada', p.id, { ts, tipo: op.tipo, receptor: op.receptor ?? null, quedo: p.estado, fotos: anunciadas, archivos })
          resultado = { ok: true, repetida: false, estado: p.estado, paradaId: p.id }
          break
        }
        // La foto del remito: la de esta marca, o la que ya tenía la parada (una corrección de la entrega).
        const conFotos = anunciadas > 0 || p.fotosEsperadas > 0 || !!p.foto
        if (!conFotos && !op.sinFoto && op.fotos !== undefined) {
          throw new ErrorChofer(422, 'Falta la foto del remito firmado. Sacale una foto o tocá "No puedo sacar la foto" y elegí por qué.')
        }
        // La app vieja no pide la foto ni el motivo: la entrega entra igual (no se pierde), marcada.
        const sinFoto: SinFotoRemito | null = conFotos ? null : (op.sinFoto ?? { motivo: 'no_informado' })
        // Lo que Odoo anuló no se entrega ni cuenta: queda anulado.
        const remitos = await tx
          .select({ id: pedidos.id, bultos: pedidos.bultos })
          .from(pedidos)
          .where(and(eq(pedidos.paradaId, p.id), ne(pedidos.estado, 'anulado')))
        const noEntregados = new Set((op.remitosNoEntregados ?? []).filter((id) => remitos.some((r) => r.id === id)))
        if (remitos.length && noEntregados.size === remitos.length) throw new ErrorChofer(422, 'Marcaste todos los remitos como no entregados: usá "No pude entregar".')
        const total = remitos.reduce((s, r) => s + r.bultos, 0)
        const deLosEntregados = remitos.filter((r) => !noEntregados.has(r.id)).reduce((s, r) => s + r.bultos, 0)
        // Con un decimal, como los ve el chofer: la suma 28,41 + 34 + 32 + 19,6 no queda 114,00999999999999.
        const unDecimal = (n: number) => Math.round(n * 10) / 10
        const bultos = unDecimal(Math.max(0, op.bultosEntregados ?? deLosEntregados))
        const estado: EstadoParadaChofer = noEntregados.size > 0 || bultos < unDecimal(total) ? 'parcial' : 'entregada'
        const archivos = await guardarFotosDeMarca(ctx, tx, marcaFotos, adjuntas)
        const yaCerrada = estaCerrada(p.estado)
        const llegada = p.llegadaReal && p.llegadaReal <= ts ? p.llegadaReal : ts
        await tx
          .update(paradas)
          .set({
            estado,
            llegadaReal: llegada,
            salidaReal: ts,
            receptor: op.receptor?.trim() || null,
            nota: op.nota?.trim() || null,
            motivo: null,
            bultosEntregados: bultos,
            fotosEsperadas: p.fotosEsperadas + anunciadas,
            sinFoto,
            ...coords(op),
          })
          .where(eq(paradas.id, p.id))
        // Logística se entera de la entrega sin la foto del remito (una vez por motivo: corregir la entrega no repite el aviso).
        if (sinFoto && JSON.stringify(sinFoto) !== JSON.stringify(p.sinFoto)) (ef.sinFoto ??= []).push({ nombre: p.nombre, sinFoto, ts })
        const entregados = remitos.filter((r) => !noEntregados.has(r.id)).map((r) => r.id)
        if (entregados.length) await tx.update(pedidos).set({ estado: 'entregado', actualizado: new Date() }).where(inArray(pedidos.id, entregados))
        if (noEntregados.size) await tx.update(pedidos).set({ estado: 'no_entregado', actualizado: new Date() }).where(inArray(pedidos.id, [...noEntregados]))
        // Aprende cuánto se tarda en este destino (sólo con llegada marcada aparte y la primera vez que se cierra).
        if (!yaCerrada && p.llegadaReal && p.llegadaReal < ts) {
          const nuevo = aprenderAtencion(p.atencionAprendidaMin, minutosEntre(p.llegadaReal, ts))
          if (nuevo !== p.atencionAprendidaMin) await tx.update(destinos).set({ atencionAprendidaMin: nuevo, actualizado: new Date() }).where(eq(destinos.id, p.destinoId))
        }
        await marcarProxima(tx, jornadaId)
        await bitacora(tx, jornadaId, 'chofer.entregada', 'parada', p.id, { ts, estado, bultos, receptor: op.receptor, noEntregados: [...noEntregados], fotos: anunciadas, archivos, sinFoto })
        ef.paradas.push({ paradaId: p.id, estado, ts, nombre: p.nombre })
        ef.odooParadas.push(p.id)
        resultado = { ok: true, repetida: false, estado, paradaId: p.id }
        break
      }
      case 'no_entregada': {
        j = await iniciarSiHaceFalta(tx, j, ts, ef)
        const p = await paradaDeJornada(tx, jornadaId, op.paradaId)
        // La foto del lugar (opcional): adentro de la marca (app vieja) o aparte, detrás de ella.
        const marcaFotos = { jornadaId, paradaId: p.id, opId: op.id, tipo: 'no_entrega' as const, ts }
        if (await hayMarcaMasNueva(tx, jornadaId, p.id, op.id, ts)) {
          const archivos = await guardarFotosDeMarca(ctx, tx, marcaFotos, adjuntas)
          await bitacora(tx, jornadaId, 'chofer.marca_vieja', 'parada', p.id, { ts, tipo: op.tipo, motivo: op.motivo, quedo: p.estado, archivos })
          resultado = { ok: true, repetida: false, estado: p.estado, paradaId: p.id }
          break
        }
        const archivos = await guardarFotosDeMarca(ctx, tx, marcaFotos, adjuntas)
        await tx
          .update(paradas)
          .set({
            estado: 'no_entregada',
            llegadaReal: p.llegadaReal && p.llegadaReal <= ts ? p.llegadaReal : ts,
            salidaReal: ts,
            motivo: op.motivo,
            nota: op.nota?.trim() || null,
            receptor: null,
            bultosEntregados: 0,
            // No se entregó: no hay remito firmado que esperar.
            sinFoto: null,
            ...coords(op),
          })
          .where(eq(paradas.id, p.id))
        await tx
          .update(pedidos)
          .set({ estado: 'no_entregado', actualizado: new Date() })
          .where(and(eq(pedidos.paradaId, p.id), ne(pedidos.estado, 'anulado')))
        await marcarProxima(tx, jornadaId)
        await bitacora(tx, jornadaId, 'chofer.no_entregada', 'parada', p.id, { ts, motivo: op.motivo, nota: op.nota, fotos: op.fotos ?? adjuntas.length, archivos })
        ef.paradas.push({ paradaId: p.id, estado: 'no_entregada', ts, nombre: p.nombre, motivo: op.motivo })
        ef.odooParadas.push(p.id)
        resultado = { ok: true, repetida: false, estado: 'no_entregada', paradaId: p.id }
        break
      }
      case 'gasto': {
        // El peaje vive sólo en `gastos` (lo que leen Costos, lo real y el cierre en Odoo): `jornadas.peajes` es el
        // de la citación de Odoo o el que carga el analista. Sumarlo a los dos lo contaba dos veces.
        const archivo = adjuntas[0] ? await guardarFoto(ctx, jornadaId, `gasto-${op.id}`, adjuntas[0]) : null
        const [g] = await tx
          .insert(gastos)
          .values({ jornadaId, tipo: op.gasto, importe: op.importe, nota: op.nota?.trim() || null, comprobante: archivo, creado: ts, porChofer: true })
          .returning({ id: gastos.id })
        await bitacora(tx, jornadaId, 'chofer.gasto', 'gasto', g.id, { ts, tipo: op.gasto, importe: op.importe })
        resultado = { ok: true, repetida: false, gastoId: g.id }
        break
      }
      case 'terminar': {
        // Hasta dónde trabajó de verdad sin contar este "Terminé": la última marca real (de su día, si lo tocó otro día).
        const ultima = await ultimaMarcaReal(tx, j, fueraDelDia ? hasta : ts)
        const finPlan = instanteBA(j.fecha, j.plan?.fin ?? j.inicioMin + j.pagasMin)
        const referencia = Math.max(ultima?.getTime() ?? 0, finPlan.getTime())
        // Lo tocó otro día, o a la noche, mucho después de lo último que hizo y del fin del plan: se olvidó. No se paga
        // hasta esa hora (sería casi todo extra): termina con la última marca real, como si se hubiera cerrado sola.
        const tardio = fueraDelDia || ts.getTime() > referencia + MARGEN_TERMINE_MIN * 60_000
        const arranco = j.estado === 'en_curso' || j.inicioReal != null
        const fin = !tardio ? ts : arranco ? ultima : null
        if (j.estado !== 'terminada') {
          if (!tardio) j = await iniciarSiHaceFalta(tx, j, ts, ef)
          // Sin ninguna marca (nunca arrancó y lo tocó tarde): como el cierre automático, no se sabe qué pasó. A Odoo no
          // se le dice "devuelto" ni se le cierra la citación con las horas del plan.
          const sinMarcas = fin == null
          // Si no, lo que quedó sin visitar no se entregó.
          const sinVisitar = sinMarcas
            ? await cerrarParadasAbiertas(tx, jornadaId, MOTIVO_SIN_MARCAR, NOTA_SIN_MARCAR_TERMINE, ts, ef, false)
            : await cerrarParadasAbiertas(tx, jornadaId, 'sin_tiempo', 'Quedó sin visitar: la jornada terminó antes.', ts, ef, true)
          await tx.update(jornadas).set({ estado: 'terminada', finReal: fin }).where(eq(jornadas.id, jornadaId))
          // ¿Terminaron todas las del día? El plan queda cerrado.
          await cerrarPlanSiTerminaron(tx, j.planId)
          // Los teléfonos de esta jornada ya no la siguen: sólo ven cómo quedó y mandan lo que tenían en la cola.
          await revocarDispositivos(tx, [jornadaId])
          ef.jornada = { estado: 'terminada', ts }
          ef.cerrarOdoo = !sinMarcas
          await bitacora(tx, jornadaId, 'chofer.terminar', 'jornada', jornadaId, { ts, fin, fueraDelDia, tardio, ...coords(op), sinVisitar })
        } else if (fin && !termino) {
          // Se había cerrado sola (el chofer no tocó "Terminé" ese día) y ahora llega su "Terminé" de la cola: su hora
          // es mejor que la última marca.
          await tx.update(jornadas).set({ finReal: fin }).where(eq(jornadas.id, jornadaId))
          ef.cerrarOdoo = true
          await bitacora(tx, jornadaId, 'chofer.terminar', 'jornada', jornadaId, { ts, fin, fueraDelDia, tardio, ...coords(op), despuesDelCierreAutomatico: true })
        }
        const real = await recalcularReal(tx, jornadaId)
        resultado = { ok: true, repetida: false, estado: 'terminada', real }
        break
      }
    }
    // Llegó tarde algo de una jornada ya terminada (estaba sin señal): lo real se rehace. Si su fin salió de las marcas
    // (se cerró sola, o con un "Terminé" tardío), su inicio y su fin se recalculan con las que llegan ahora: sin inicio
    // no se paga el servicio, y sin fin lo real pagaría hasta "ahora". Si cambia el fin, se vuelve a cerrar en Odoo.
    if (op.tipo !== 'terminar' && j.estado === 'terminada') {
      const [actual] = await tx.select({ inicioReal: jornadas.inicioReal, finReal: jornadas.finReal }).from(jornadas).where(eq(jornadas.id, jornadaId))
      const finDeMarcas = !termino || !actual.finReal || actual.finReal.getTime() < termino.getTime() - 60_000
      if (finDeMarcas) {
        const inicioReal = actual.inicioReal ?? (op.tipo === 'gasto' ? null : ts)
        const tope = termino && termino < hasta ? termino : hasta
        const finReal = inicioReal ? await ultimaMarcaReal(tx, { ...j, inicioReal }, tope) : actual.finReal
        if (inicioReal?.getTime() !== actual.inicioReal?.getTime() || finReal?.getTime() !== actual.finReal?.getTime()) {
          await tx.update(jornadas).set({ inicioReal, finReal }).where(eq(jornadas.id, jornadaId))
          if (finReal && finReal.getTime() !== actual.finReal?.getTime()) ef.cerrarOdoo = true
        }
      }
      await recalcularReal(tx, jornadaId)
    }
    // Lo que va a Odoo se anota acá, con la marca: si la marca se guardó, la escritura queda pendiente.
    ef.odooAnotado = await anotarEscrituras(tx, ctx, jornadaId, ef.odooParadas, ef.cerrarOdoo)
    await tx.update(operacionesChofer).set({ resultado }).where(eq(operacionesChofer.id, op.id))
    return resultado
  })

  if (!salida.repetida) publicarEfectos(ctx, jornadaId, ef)
  return salida
}

/**
 * ¿Cuándo tocó "Terminé" el chofer (el primero que se aplicó, sin contar `opId`)? null = no lo tocó: la jornada sigue
 * abierta o se cerró sola. Con la hora del teléfono: lo de la cola hecho antes de eso todavía es de la jornada.
 */
async function terminoDelChofer(db: Executor, jornadaId: number, opId?: string): Promise<Date | null> {
  const [f] = await db
    .select({ ts: min(operacionesChofer.ts) })
    .from(operacionesChofer)
    .where(
      and(
        eq(operacionesChofer.jornadaId, jornadaId),
        eq(operacionesChofer.tipo, 'terminar'),
        isNotNull(operacionesChofer.resultado),
        ...(opId ? [ne(operacionesChofer.id, opId)] : []),
      ),
    )
  return f?.ts ?? null
}

function publicarEfectos(ctx: Contexto, jornadaId: number, ef: Efectos) {
  if (ef.jornada) ctx.bus.publicar({ canal: 'vivo', tipo: 'jornada', datos: { jornadaId, estado: ef.jornada.estado, ts: ef.jornada.ts.toISOString() } })
  for (const p of ef.paradas) {
    ctx.bus.publicar({ canal: 'vivo', tipo: 'parada', datos: { jornadaId, paradaId: p.paradaId, estado: p.estado, ts: p.ts.toISOString() } })
    if (p.estado === 'no_entregada') {
      ctx.bus.publicar({ canal: 'vivo', tipo: 'alerta', datos: { jornadaId, nivel: 'info', texto: `No pudo entregar en ${p.nombre}: ${textoMotivo(p.motivo)}`, ts: p.ts.toISOString() } })
    }
  }
  for (const s of ef.sinFoto ?? []) avisarSinFoto(ctx, jornadaId, s.nombre, s.sinFoto, s.ts)
  if (ef.odooAnotado) enSegundoPlano(ctx, 'Odoo: lo que marcó el chofer', escribirPendientesEnOdoo(ctx))
}

// ───────────────────────────── Cierre del día ─────────────────────────────

/**
 * Cierra solas las jornadas de días que ya terminaron (pasadas las 4 de la mañana siguiente) que quedaron
 * confirmadas o en curso: el chofer no usó la app, o no tocó "Terminé" (se quedó sin batería). Hace lo mismo que
 * "Terminé" con lo que se sabe:
 *  - el fin es la última marca real del día (la última salida de una parada o la última posición), no la hora del
 *    cierre: no se pagan horas que nadie trabajó;
 *  - las paradas sin marcar quedan "no entregada" (motivo 'sin_marcar') y sus remitos "no entregado": Planificar los
 *    vuelve a ofrecer (lo que Odoo anuló o entregó no se toca). A Odoo no se le dice "devuelto": no se sabe qué pasó,
 *    y Costos los sigue contando como planificados; la citación sí se cierra con la hora de la última marca si el
 *    camión salió;
 *  - se revocan los teléfonos y el código ya no sirve.
 * No toca un plan que se confirmó después de que cerró su día (el analista lo confirma para registrar lo que salió con
 * hoja en papel, o lo corrige): ese día no hubo nadie marcando en la app, sus remitos quedan planificados (no se
 * vuelven a ofrecer) y el plan puede volver a borrador. Una jornada en curso (el chofer usó la app) se cierra siempre.
 * Devuelve las jornadas que cerró.
 */
export async function cerrarJornadasVencidas(ctx: Contexto, ahora: Date = ctx.ahora?.() ?? new Date()): Promise<number[]> {
  const db = ctx.database.db
  // El día de una fecha cierra a las 4 de la mañana siguiente: las de antes de "ahora menos 4 h" ya cerraron.
  const ultimoAbierto = fechaBA(new Date(ahora.getTime() - (CIERRE_DEL_DIA_MIN - 24 * 60) * 60_000))
  const candidatas = await db
    .select({ id: jornadas.id, estado: jornadas.estado, fecha: planes.fecha, inicioMin: jornadas.inicioMin, confirmado: planes.confirmado })
    .from(jornadas)
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .where(and(eq(jornadas.origen, 'tms'), inArray(jornadas.estado, ['confirmada', 'en_curso']), lt(planes.fecha, ultimoAbierto)))
    .orderBy(asc(jornadas.id))
  const vencidas = candidatas.filter((c) => c.estado === 'en_curso' || !c.confirmado || c.confirmado <= ventanaDeLaJornada(c.fecha, c.inicioMin).hasta)
  const cerradas: number[] = []
  for (const { id } of vencidas) {
    const ef: Efectos = { paradas: [], odooParadas: [], cerrarOdoo: false }
    const cerro = await db.transaction(async (tx) => {
      const [f] = await tx
        .select({ j: jornadas, fecha: planes.fecha, depositoId: planes.depositoId })
        .from(jornadas)
        .innerJoin(planes, eq(planes.id, jornadas.planId))
        .where(eq(jornadas.id, id))
        .for('update', { of: jornadas })
      if (!f || (f.j.estado !== 'confirmada' && f.j.estado !== 'en_curso')) return false
      const j = { ...f.j, fecha: f.fecha, depositoId: f.depositoId }
      const { hasta } = ventanaDeLaJornada(j.fecha, j.inicioMin)
      const salio = j.estado === 'en_curso'
      const fin = salio ? await ultimaMarcaReal(tx, j, hasta) : null
      const sinMarcar = await cerrarParadasAbiertas(tx, id, MOTIVO_SIN_MARCAR, NOTA_SIN_MARCAR_CIERRE, fin ?? ahora, ef, false)
      await tx.update(jornadas).set({ estado: 'terminada', finReal: fin }).where(eq(jornadas.id, id))
      await cerrarPlanSiTerminaron(tx, j.planId)
      await revocarDispositivos(tx, [id], ahora)
      await bitacora(tx, id, 'jornada.cierre_automatico', 'jornada', id, { fin, sinMarcar, estadoAnterior: j.estado })
      await recalcularReal(tx, id)
      ef.jornada = { estado: 'terminada', ts: fin ?? ahora }
      ef.cerrarOdoo = salio && fin != null
      ef.odooAnotado = await anotarEscrituras(tx, ctx, id, [], ef.cerrarOdoo)
      return true
    })
    if (!cerro) continue
    cerradas.push(id)
    publicarEfectos(ctx, id, ef)
    ctx.log.info(`Jornada ${id}: se cerró sola (quedó abierta de un día que ya pasó).`)
  }
  return cerradas
}

// ───────────────────────────── Posiciones ─────────────────────────────

/** Lo que el GPS manda hasta unos minutos después del fin todavía es de la jornada (la vuelta del último punto). */
const MARGEN_FIN_GPS_MS = 5 * 60_000

/** Del futuro: más que esto adelante de la hora del servidor. */
const TOLERANCIA_FUTURO_MS = 5 * 60_000

/**
 * Con qué se identifica un celular en posiciones y latidos: el comienzo del hash de su token. Es el mismo id que la
 * lista de teléfonos de la jornada (telefonos.ts), así logística puede saber de qué teléfono es cada traza.
 */
export const idDispositivo = (tokenHash: string) => tokenHash.slice(0, 16)

/**
 * El teléfono que manda un lote de posiciones o un latido (su sesión): de qué celular es (`tokenHash`) y si su jornada
 * ya terminó (`revocado`). Sin token, el celular es '' (como lo de antes de guardarlo).
 */
export type SesionTelefono = Partial<Pick<ChoferSesion, 'tokenHash' | 'revocado'>>

const dispositivoDeSesion = (sesion: SesionTelefono) => (sesion.tokenHash ? idDispositivo(sesion.tokenHash) : '')

/**
 * Corrige las horas de un lote de posiciones con el reloj adelantado, sin que un punto suelto lo arrastre todo:
 *  - la referencia es la mediana (baja) de los 5 puntos más nuevos: un punto con una hora rota (un año adelante) no la
 *    mueve; un reloj adelantado sí (todos los puntos nuevos vienen corridos lo mismo);
 *  - los que quedan muy por delante de la referencia son atípicos y no se guardan;
 *  - si lo que queda sigue en el futuro, se corre TODO lo mismo (no se aplastan en la misma hora, que el índice único
 *    dejaría en una sola posición) hasta que el más nuevo quede en la hora del servidor.
 * Devuelve el lote corregido y cuántos puntos se descartaron.
 */
export function corregirHorasDelLote<P extends { ts: number }>(lote: P[], ahora: number): { posiciones: P[]; atipicas: number } {
  if (!lote.length) return { posiciones: lote, atipicas: 0 }
  const horas = lote.map((p) => p.ts).sort((a, b) => a - b)
  const nuevas = horas.slice(-5)
  const referencia = nuevas[Math.floor((nuevas.length - 1) / 2)]
  const buenas = lote.filter((p) => p.ts <= Math.max(referencia, ahora) + TOLERANCIA_FUTURO_MS)
  const mayor = Math.max(...buenas.map((p) => p.ts))
  const corrimiento = mayor > ahora + TOLERANCIA_FUTURO_MS ? mayor - ahora : 0
  return { posiciones: corrimiento ? buenas.map((p) => ({ ...p, ts: p.ts - corrimiento })) : buenas, atipicas: lote.length - buenas.length }
}

/**
 * Hasta cuándo entran las posiciones de una jornada terminada: si el chofer tocó "Terminé", hasta el fin (más la vuelta
 * del último punto); si se cerró sola, lo de su día (la cola de un teléfono sin señal).
 */
async function corteDelGps(db: Executor, jornadaId: number): Promise<number> {
  const [f] = await db
    .select({ finReal: jornadas.finReal, fecha: planes.fecha, inicioMin: jornadas.inicioMin })
    .from(jornadas)
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .where(eq(jornadas.id, jornadaId))
  if (!f) return 0
  const termino = await terminoDelChofer(db, jornadaId)
  if (termino) return (f.finReal ?? termino).getTime() + MARGEN_FIN_GPS_MS
  return ventanaDeLaJornada(f.fecha, f.inicioMin).hasta.getTime()
}

/**
 * Guarda un lote de posiciones de un teléfono (las repetidas se ignoran) y avisa la más nueva al mapa en vivo, si es del
 * celular que sigue el seguimiento (con dos, el marcador no salta entre uno y otro).
 *
 * - Cada punto queda con su celular (`idDispositivo` del token de la sesión): el mismo segundo de dos celulares son dos
 *   puntos, y el seguimiento y lo real usan una sola traza (trazaUnica).
 * - Reloj adelantado: ver corregirHorasDelLote.
 * - Jornada terminada (`sesion.revocado`): sólo entra lo de antes del fin (la cola sin señal); lo de después no se
 *   guarda (el teléfono del acompañante que sigue prendido no rastrea a nadie fuera de su jornada) y `despues` dice
 *   cuántos.
 */
export async function guardarPosiciones(
  ctx: Contexto,
  jornadaId: number,
  lote: PosicionChofer[],
  sesion: SesionTelefono = {},
): Promise<{ recibidas: number; nuevas: number; despues: number; atipicas: number }> {
  const db = ctx.database.db
  const ahora = ahoraDe(ctx).getTime()
  const dispositivo = dispositivoDeSesion(sesion)
  const corregido = corregirHorasDelLote(
    lote.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 && !(p.lat === 0 && p.lng === 0)),
    ahora,
  )
  let validas = corregido.posiciones
  const atipicas = corregido.atipicas
  if (!validas.length) return { recibidas: lote.length, nuevas: 0, despues: 0, atipicas }
  let despues = 0
  if (sesion.revocado) {
    const corte = await corteDelGps(db, jornadaId)
    const antes = validas.filter((p) => p.ts <= corte)
    despues = validas.length - antes.length
    validas = antes
    if (!validas.length) return { recibidas: lote.length, nuevas: 0, despues, atipicas }
  }
  // La última de ESTE celular: el punto del otro no frena (ni adelanta) el aviso al mapa.
  const [{ ultima }] = await db
    .select({ ultima: max(posiciones.ts) })
    .from(posiciones)
    .where(and(eq(posiciones.jornadaId, jornadaId), eq(posiciones.dispositivo, dispositivo)))
  const filas = await db
    .insert(posiciones)
    .values(
      validas.map((p) => ({
        jornadaId,
        ts: new Date(p.ts),
        lat: p.lat,
        lng: p.lng,
        precision: p.precision ?? null,
        velocidad: p.velocidad ?? null,
        rumbo: p.rumbo ?? null,
        bateria: p.bateria ?? null,
        dispositivo,
        // Con el reloj del contexto (el de la demo, acelerado), cuándo llegó es la hora de ese reloj; si no, la de la base.
        ...(ctx.reloj ? { recibido: new Date(ahora) } : {}),
      })),
    )
    .onConflictDoNothing()
    .returning({ ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng, precision: posiciones.precision, velocidad: posiciones.velocidad, rumbo: posiciones.rumbo, bateria: posiciones.bateria, recibido: posiciones.recibido, dispositivo: posiciones.dispositivo })
  const masNueva = validas.reduce((a, b) => (b.ts > a.ts ? b : a))
  if ((!ultima || masNueva.ts > ultima.getTime()) && seguimiento(ctx).esPrincipal(jornadaId, dispositivo)) {
    ctx.bus.publicar({
      canal: 'vivo',
      tipo: 'posicion',
      datos: { jornadaId, lat: masNueva.lat, lng: masNueva.lng, ts: new Date(masNueva.ts).toISOString(), velocidad: masNueva.velocidad ?? null, rumbo: masNueva.rumbo ?? null, precision: masNueva.precision ?? null, bateria: masNueva.bateria ?? null, recibido: new Date(ahora).toISOString() },
    })
  }
  // Al seguimiento automático (geocercas, estados, ETA en vivo).
  if (filas.length) seguimiento(ctx).posiciones(jornadaId, filas.map((f) => ({ ...f, ts: f.ts.getTime(), recibido: f.recibido.getTime() })))
  // Puntos que quedaron en el teléfono sin señal y llegan después de "terminar" (la app Android los
  // manda en segundo plano cuando vuelve la red, y entran si son de antes del fin: ver el corte de arriba):
  // los km del GPS de lo real se rehacen, igual que con las operaciones que llegan tarde.
  if (filas.length) {
    const [j] = await db.select({ estado: jornadas.estado, finReal: jornadas.finReal }).from(jornadas).where(eq(jornadas.id, jornadaId))
    if (j?.estado === 'terminada' && filas.some((f) => !j.finReal || f.ts <= j.finReal)) await recalcularReal(db, jornadaId)
  }
  return { recibidas: lote.length, nuevas: filas.length, despues, atipicas }
}

/** Una medición de desfase vale media hora: después se toma la próxima aunque sea peor (el reloj pudo cambiar). */
const DESFASE_VIGENCIA_MS = 30 * 60_000

/**
 * Cuánto atrasa (+) o adelanta (−) el reloj del teléfono, con su latido: el latido sale en el momento (no pasa por la
 * cola), así que hora del servidor − hora del teléfono es el desfase más la demora de la red. Se queda con la menor
 * (la de menos demora) mientras sea reciente. Devuelve el desfase vigente.
 */
async function medirDesfase(db: Executor, tokenHash: string, tsTelefono: number, ahora: number): Promise<number | null> {
  const muestra = Math.round(ahora - tsTelefono)
  const [d] = await db.select({ desfaseMs: dispositivos.desfaseMs, desfaseEn: dispositivos.desfaseEn }).from(dispositivos).where(eq(dispositivos.tokenHash, tokenHash))
  if (!d) return null
  const vencida = !d.desfaseEn || ahora - d.desfaseEn.getTime() > DESFASE_VIGENCIA_MS
  if (d.desfaseMs == null || vencida || muestra < d.desfaseMs) {
    await db.update(dispositivos).set({ desfaseMs: muestra, desfaseEn: new Date(ahora) }).where(eq(dispositivos.tokenHash, tokenHash))
    return muestra
  }
  return d.desfaseMs
}

/**
 * El latido del teléfono (cada ~60 s, aunque esté quieto): batería, red, GPS y si la app está adelante. También mide
 * el desfase de su reloj (con eso se corrigen las horas de sus marcas: un reloj atrasado no achica la extra) y queda
 * con su celular, como las posiciones. Con la jornada terminada no se guarda (410).
 */
export async function guardarLatido(
  ctx: Contexto,
  jornadaId: number,
  l: { ts: number; bateria?: number | null; cargando?: boolean | null; red?: string | null; gps?: boolean | null; primerPlano?: boolean | null; app?: string | null; version?: string | null },
  sesion: SesionTelefono = {},
) {
  if (sesion.revocado) throw new ErrorChofer(410, 'Tu jornada terminó: el teléfono ya no la sigue.')
  const ahora = ahoraDe(ctx).getTime()
  const dispositivo = dispositivoDeSesion(sesion)
  const desfase = sesion.tokenHash ? await medirDesfase(ctx.database.db, sesion.tokenHash, l.ts, ahora) : null
  const ts = horaDispositivo(l.ts, ahora, desfase)
  await ctx.database.db.insert(latidos).values({ jornadaId, ts, bateria: l.bateria ?? null, cargando: l.cargando ?? null, red: l.red ?? null, gps: l.gps ?? null, primerPlano: l.primerPlano ?? null, app: l.app ?? null, version: l.version ?? null, dispositivo, ...(ctx.reloj ? { recibido: new Date(ahora) } : {}) })
  const datos = { jornadaId, ts: ts.toISOString(), bateria: l.bateria ?? null, cargando: l.cargando ?? null, red: l.red ?? null, gps: l.gps ?? null, primerPlano: l.primerPlano ?? null, app: l.app ?? null }
  // Al mapa, sólo el del celular que se sigue (con dos, la batería no salta entre uno y otro).
  if (seguimiento(ctx).esPrincipal(jornadaId, dispositivo)) ctx.bus.publicar({ canal: 'vivo', tipo: 'latido', datos })
  seguimiento(ctx).latido(jornadaId, { ts: ts.getTime(), gps: l.gps ?? null, primerPlano: l.primerPlano ?? null, bateria: l.bateria ?? null, red: l.red ?? null, app: l.app ?? null, cargando: l.cargando ?? null, dispositivo })
}

// ───────────────────────────── Lo real ─────────────────────────────

/** Recalcula lo real de la jornada (tiempo pago, extra con el redondeo, entregas, km del GPS) y lo guarda. */
export async function recalcularReal(db: Executor, jornadaId: number, ahora = new Date()): Promise<JornadaReal | null> {
  const [f] = await db.select({ j: jornadas, fecha: planes.fecha, depositoId: planes.depositoId }).from(jornadas).innerJoin(planes, eq(planes.id, jornadas.planId)).where(eq(jornadas.id, jornadaId))
  if (!f) return null
  const { j } = f
  const ps = await db
    .select({ id: paradas.id, estado: paradas.estado, llegadaReal: paradas.llegadaReal, salidaReal: paradas.salidaReal, bultosEntregados: paradas.bultosEntregados })
    .from(paradas)
    .where(eq(paradas.jornadaId, jornadaId))
  // Los bultos de cada parada, aparte (una subconsulta correlacionada dentro del select de una sola tabla sale sin el
  // nombre de la tabla y compara el id del pedido). Lo que Odoo anuló no cuenta.
  const bultosDe = new Map<number, number>()
  if (ps.length) {
    const filas = await db
      .select({ paradaId: pedidos.paradaId, bultos: sql<number>`coalesce(sum(${pedidos.bultos}), 0)::float8` })
      .from(pedidos)
      .where(
        and(
          inArray(
            pedidos.paradaId,
            ps.map((p) => p.id),
          ),
          ne(pedidos.estado, 'anulado'),
        ),
      )
      .groupBy(pedidos.paradaId)
    for (const x of filas) bultosDe.set(x.paradaId!, Number(x.bultos))
  }
  const gs = await db.select({ tipo: gastos.tipo, importe: gastos.importe }).from(gastos).where(eq(gastos.jornadaId, jornadaId))
  const filtroPos = [eq(posiciones.jornadaId, jornadaId)]
  if (j.inicioReal) filtroPos.push(gte(posiciones.ts, new Date(j.inicioReal.getTime() - 10 * 60_000)))
  if (j.finReal) filtroPos.push(lte(posiciones.ts, j.finReal))
  const pos = await db
    .select({ ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng, precision: posiciones.precision, velocidad: posiciones.velocidad, dispositivo: posiciones.dispositivo })
    .from(posiciones)
    .where(and(...filtroPos))
    .orderBy(asc(posiciones.ts))
  const real = calcularReal(
    {
      fecha: f.fecha,
      inicioMin: j.inicioMin,
      pagasMin: j.pagasMin,
      finModo: j.finModo,
      costoServicio: j.costoServicio,
      costoHoraExtra: j.costoHoraExtra,
      redondeo: j.redondeo,
      costoRegresoOperario: j.costoRegresoOperario,
      inicioReal: j.inicioReal,
      finReal: j.finReal,
      paradas: ps.map((p) => ({ estado: p.estado, llegadaReal: p.llegadaReal, salidaReal: p.salidaReal, bultosEntregados: p.bultosEntregados, bultos: bultosDe.get(p.id) ?? 0 })),
      gastos: gs,
      // Una sola traza aunque hayan mandado dos celulares (ver trazaUnica: el olvidado en el depósito no suma), y con la
      // misma cuenta que el seguimiento (el temblor estando quieto no son km).
      metrosGps: metrosRecorridos(trazaUnica(pos.map((p) => ({ ...p, ts: p.ts.getTime() })), [], { deposito: await depositoDelPlan(db, f.depositoId) }).puntos),
      plan: j.plan ? { pagoMin: j.plan.pagoMin, extraPagaMin: j.plan.extraPagaMin, regresoNoPagoMin: j.plan.regresoNoPagoMin } : null,
    },
    ahora,
  )
  await db.update(jornadas).set({ real }).where(eq(jornadas.id, jornadaId))
  return real
}

/** Último contacto de los teléfonos de cada jornada. */
export async function ultimoContacto(db: Executor, jornadaIds: number[]): Promise<Map<number, Date>> {
  if (!jornadaIds.length) return new Map()
  const filas = await db
    .select({ jornadaId: dispositivos.jornadaId, ultimo: max(dispositivos.ultimo) })
    .from(dispositivos)
    .where(inArray(dispositivos.jornadaId, jornadaIds))
    .groupBy(dispositivos.jornadaId)
  return new Map(filas.filter((f) => f.ultimo).map((f) => [f.jornadaId, f.ultimo!]))
}

/** Posiciones de una jornada, ordenadas (para dibujar el recorrido real), con el celular de cada una. */
export async function recorridoReal(db: Executor, jornadaId: number, hasta?: Date | null) {
  const filas = await db
    .select({ ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng, velocidad: posiciones.velocidad, precision: posiciones.precision, dispositivo: posiciones.dispositivo })
    .from(posiciones)
    .where(and(eq(posiciones.jornadaId, jornadaId), ...(hasta ? [lte(posiciones.ts, hasta)] : [])))
    .orderBy(asc(posiciones.ts))
  return filas
}

