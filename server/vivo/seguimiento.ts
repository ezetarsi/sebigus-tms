/**
 * Seguimiento en vivo, del lado del servidor. Cada posición (y cada latido) que llega dispara, a lo
 * sumo cada ~1,5 s por jornada, el análisis completo del recorrido (shared/seguimiento.ts):
 *  - guarda los hitos nuevos o cambiados (tabla hitos, por clave estable) y borra los que ya no van
 *    (si llegaron puntos atrasados y cambió la historia); los avisa por el bus: los nuevos, los que
 *    cambiaron (empezó, terminó) y los borrados, así En vivo no se queda con uno que ya no va;
 *  - deja la llegada y la salida automáticas en cada parada;
 *  - calcula la ETA en vivo de lo que falta desde la posición actual y la ruta por las calles hasta
 *    las próximas paradas (motor de ruteo, con caché y de a una consulta por vez para no martillarlo);
 *  - publica el resumen por el bus (canal `vivo`, evento `seguimiento`) y las alertas nuevas.
 *
 * Las posiciones de cada jornada viven en memoria (se leen una vez de la base); el resumen queda
 * además en jornadas.seguimiento para cuando el servidor arranca de nuevo.
 */
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { ahoraDe, type Contexto } from '../contexto'
import { config as tablaConfig, depositos, destinos, hitos, jornadas, latidos, paradas, pedidos, planes, posiciones } from '../db/schema'
import { atencionEstimada, leerParametros, type Parametros } from '../parametros'
import { enSegundoPlano, seEstaCerrando } from '../trabajos'
import { calcularAlertas, proyectar, type AlertaVivo, type NivelAlerta } from '../../shared/chofer'
import { esRastreador, type RastreadorDeJornada } from '../../shared/rastreo'
import { rastreadoresDeJornadas } from '../rastreo/asignaciones'
import {
  AJUSTES_SEGUIMIENTO,
  HUECO_GPS_APAGADO_MS,
  analizarRecorrido,
  calcularEtaVivo,
  cargasPorVuelta,
  metrosEntre,
  type AjustesSeguimiento,
  type EtaVivo,
  type HitoSeguimiento,
  type LatidoGps,
  pendientesEta,
  type ParadaSeguimiento,
  type PuntoGps,
  type ResultadoAnalisis,
  type ResumenSeguimiento,
} from '../../shared/seguimiento'
import type { FinModo, RedondeoExtra, Ventana } from '../../shared/optimizador/tipos'
import { instanteBA } from '../../shared/tiempo'
import type { Executor } from '../db/client'

// ───────────────────────────── Ajustes (config 'seguimiento') ─────────────────────────────

export const esquemaAjustes = z
  .object({
    radioDepositoM: z.number().min(30).max(3000),
    radioParadaM: z.number().min(20).max(1000),
    quietoLlegadaSeg: z.number().min(10).max(900),
    visitaMinSeg: z.number().min(30).max(1800),
    velocidadQuietoMs: z.number().min(0.5).max(8),
    paradaNoPlanificadaMin: z.number().min(1).max(60),
    desvioM: z.number().min(100).max(5000),
    desvioMin: z.number().min(0.5).max(30),
    velocidadMaximaKmh: z.number().min(30).max(200),
    excesoMinSeg: z.number().min(5).max(600),
    huecoSeg: z.number().min(30).max(1800),
    atrasoSinSenalSeg: z.number().min(15).max(1800),
    bateriaBajaPct: z.number().min(1).max(80),
    toleranciaCitacionMin: z.number().min(0).max(120),
    cargaLargaMasMin: z.number().min(0).max(240),
    rastreadorQuietoSeg: z.number().min(60).max(3600),
  })
  .partial()

export async function leerAjustes(db: Executor): Promise<AjustesSeguimiento> {
  const [f] = await db.select().from(tablaConfig).where(eq(tablaConfig.clave, 'seguimiento'))
  return { ...AJUSTES_SEGUIMIENTO, ...((f?.valor ?? {}) as Partial<AjustesSeguimiento>) }
}

export async function guardarAjustes(db: Executor, cambios: Partial<AjustesSeguimiento>, usuarioId: number | null): Promise<AjustesSeguimiento> {
  const nuevo = { ...(await leerAjustes(db)), ...cambios }
  await db
    .insert(tablaConfig)
    .values({ clave: 'seguimiento', valor: nuevo, por: usuarioId })
    .onConflictDoUpdate({ target: tablaConfig.clave, set: { valor: nuevo, actualizado: new Date(), por: usuarioId } })
  return nuevo
}

// ───────────────────────────── Tipos internos ─────────────────────────────

type ParadaCtx = ParadaSeguimiento & { atencionMin: number; ventanas: Ventana[]; bultos: number }

type JornadaCtx = {
  id: number
  fecha: string
  estado: string
  inicioMin: number
  cargaMin: number
  cargaMinPorBulto: number
  pagasMin: number
  finModo: FinModo
  redondeo: RedondeoExtra
  costoHoraExtra: number
  inicioReal: number | null
  finReal: number | null
  deposito: { lat: number; lng: number } | null
  paradas: ParadaCtx[]
  planGeometria: [number, number][][] | null
  planFin: number | null
}

/** La ruta por las calles desde donde estaba el camión hasta lo que le falta. */
export type RutaViva = {
  calculado: number
  clave: string
  origen: { lat: number; lng: number }
  geometria: [number, number][]
  /** Metros acumulados por vértice. */
  acum: number[]
  /** Índice del vértice más cercano a la primera parada. */
  idxPrimera: number
  /** Manejo en calle libre (s) de cada tramo: origen→nodo 0, nodo 0→nodo 1… */
  segundos: number[]
}

type Cache = {
  ctx: JornadaCtx | null
  /** Sube cada vez que se invalida ctx: lo leído mientras tanto no se guarda (puede ser de antes). */
  versionCtx: number
  puntos: PuntoGps[] | null
  latidos: LatidoGps[] | null
  /** Lo que llega mientras puntos/latidos todavía no se leyeron de la base: se suma al terminar de leer. */
  puntosPendientes: PuntoGps[]
  latidosPendientes: LatidoGps[]
  guardados: Map<string, string> | null
  /** Lo último que se avisó por el bus de cada hito (cuándo empezó y terminó, en qué parada). */
  avisados: Map<string, string> | null
  autos: Map<number, string> | null
  ruta: RutaViva | null
  resumen: ResumenSeguimiento | null
  /** El celular (o el rastreador) cuya traza se sigue (null = uno solo, o no se sabe todavía). */
  principal: string | null
  /** El rastreador de la jornada quedó olvidado en un lugar (manda el teléfono aunque el rastreador siga mandando). */
  rastreadorSeQuedo: boolean
  ultimoAnalisis: number
  ultimaEscritura: number
  timer: ReturnType<typeof setTimeout> | null
  corriendo: Promise<void> | null
  otraVez: boolean
  usado: number
}

const nuevaCache = (): Cache => ({
  ctx: null,
  versionCtx: 0,
  puntos: null,
  latidos: null,
  puntosPendientes: [],
  latidosPendientes: [],
  guardados: null,
  avisados: null,
  autos: null,
  ruta: null,
  resumen: null,
  principal: null,
  rastreadorSeQuedo: false,
  ultimoAnalisis: 0,
  ultimaEscritura: 0,
  timer: null,
  corriendo: null,
  otraVez: false,
  usado: Date.now(),
})

/** Tipos de hito que se avisan al aparecer (además de quedar guardados). */
const HITOS_AVISADOS = new Set(['llegada_deposito', 'salida_deposito', 'regreso_deposito', 'llegada_parada', 'salida_parada', 'parada_no_planificada', 'desvio', 'exceso_velocidad', 'fuera_de_secuencia', 'sin_senal', 'gps_apagado', 'app_cerrada'])

const ORDEN_NIVEL: Record<NivelAlerta, number> = { info: 0, atencion: 1, grave: 2 }

/** Puntos por consulta al motor para el manejo de la ruta viva. */
const MAX_PUNTOS_RUTA = 25

// ───────────────────────────── El servicio ─────────────────────────────

export class Seguimiento {
  private caches = new Map<number, Cache>()
  private ajustes: AjustesSeguimiento = AJUSTES_SEGUIMIENTO
  private ajustesLeidos = 0
  private parametros: Parametros | null = null
  /**
   * Alertas activas por clave (para avisar una sola vez, o cuando se agravan): el nivel más alto que
   * se avisó y la última vez que apareció.
   */
  private activas = new Map<string, { nivel: NivelAlerta; visto: number; desde: number }>()
  /**
   * Una alerta se da por terminada recién cuando no aparece durante esto: un atraso que ronda los 20
   * minutos (21, 19, 22…) o una extra en el borde del redondeo no se vuelven a avisar a cada rato.
   */
  finAlertaMs = 5 * 60_000
  // Ruteador: de a una consulta por vez, con pausa entre consultas.
  private colaRutas = new Map<number, () => Promise<void>>()
  private ruteando = false
  /** Espera entre consultas al motor de ruteo (el OSRM público de demostración limita). */
  pausaRuteoMs = 1100
  /** Cada cuánto, como mucho, se recalcula una jornada. */
  intervaloMs = 1500
  /** Cuándo se vuelve a mirar una jornada cuyo latido dijo que el GPS está apagado (ya es un hueco). */
  esperaGpsApagadoMs = HUECO_GPS_APAGADO_MS + 1500

  constructor(private ctx: Contexto) {
    // Los botones del chofer cambian las paradas: hay que volver a leerlas.
    ctx.bus.escuchar(['vivo'], (e) => {
      if (e.tipo === 'parada' || e.tipo === 'jornada') {
        const id = (e.datos as { jornadaId: number }).jornadaId
        const c = this.caches.get(id)
        if (c) {
          c.ctx = null
          c.versionCtx++
        }
        this.programar(id)
      }
    })
  }

  private cache(id: number): Cache {
    let c = this.caches.get(id)
    if (!c) {
      c = nuevaCache()
      this.caches.set(id, c)
    }
    c.usado = Date.now()
    return c
  }

  /**
   * Llegaron posiciones nuevas (ya guardadas). Si todavía no se leyeron las de la jornada, quedan
   * aparte y se suman al terminar de leer: con PostgreSQL (pool) un lote puede confirmarse después
   * de la foto de esa lectura y avisar antes de que vuelva, y no estaría ni en la lectura ni en memoria.
   */
  posiciones(jornadaId: number, nuevas: PuntoGps[]) {
    const c = this.cache(jornadaId)
    if (c.puntos) for (const p of nuevas) insertarOrdenado(c.puntos, p)
    else c.puntosPendientes.push(...nuevas)
    this.programar(jornadaId)
  }

  latido(jornadaId: number, l: LatidoGps) {
    const c = this.cache(jornadaId)
    if (c.latidos) insertarOrdenado(c.latidos, l)
    else c.latidosPendientes.push(l)
    this.programar(jornadaId)
    // El teléfono avisa que apagó el GPS: en cuanto falten unos puntos ya es "GPS apagado". Sin puntos
    // nuevos nada dispara otro análisis, así que se mira de nuevo pasado ese rato (no al vigilante).
    if (l.gps === false) {
      const t = setTimeout(() => {
        if (!seEstaCerrando(this.ctx)) this.programar(jornadaId)
      }, this.esperaGpsApagadoMs)
      t.unref?.()
    }
  }

  /** Recalcula pronto (agrupando: como mucho una vez cada `intervaloMs`). */
  programar(jornadaId: number) {
    const c = this.cache(jornadaId)
    if (c.timer) return
    if (c.corriendo) {
      c.otraVez = true
      return
    }
    const espera = Math.max(0, this.intervaloMs - (Date.now() - c.ultimoAnalisis))
    c.timer = setTimeout(() => {
      c.timer = null
      // Apagándose (el servidor, o la base de la demo al reiniciarla): no se empieza contra una base que se cierra.
      if (seEstaCerrando(this.ctx)) return
      enSegundoPlano(this.ctx, `Seguimiento de la jornada ${jornadaId}`, this.analizar(jornadaId))
    }, espera)
    c.timer.unref?.()
  }

  ajustesActuales(): AjustesSeguimiento {
    return this.ajustes
  }

  /**
   * ¿Este celular es el que se sigue en la jornada? (Si todavía no se sabe, sí.) Lo de otro celular
   * se guarda igual, pero no se muestra como la posición del camión. Con rastreador, el rastreador manda siempre (salvo
   * que haya quedado olvidado en el depósito) y el teléfono sólo mientras cubre un hueco suyo.
   */
  esPrincipal(jornadaId: number, dispositivo: string | null | undefined): boolean {
    const c = this.caches.get(jornadaId)
    const p = c?.principal
    if (!p || !dispositivo || p === dispositivo) return true
    return esRastreador(dispositivo) && !c.rastreadorSeQuedo
  }

  resumen(jornadaId: number): ResumenSeguimiento | null {
    return this.caches.get(jornadaId)?.resumen ?? null
  }

  rutaViva(jornadaId: number): RutaViva | null {
    return this.caches.get(jornadaId)?.ruta ?? null
  }

  /** La hora del contexto (la de la demo, acelerada, en su base). */
  private ahora(): number {
    return ahoraDe(this.ctx).getTime()
  }

  /** Analiza ya (los tests y el vigilante lo llaman directo). */
  async analizar(jornadaId: number, ahora = this.ahora()): Promise<ResumenSeguimiento | null> {
    const c = this.cache(jornadaId)
    if (c.corriendo) {
      c.otraVez = true
      await c.corriendo
      return c.resumen
    }
    let fin!: () => void
    c.corriendo = new Promise<void>((ok) => (fin = ok))
    try {
      await this.analizarYa(jornadaId, c, ahora)
    } finally {
      c.corriendo = null
      c.ultimoAnalisis = Date.now()
      fin()
      if (c.otraVez) {
        c.otraVez = false
        this.programar(jornadaId)
      }
    }
    return c.resumen
  }

  private async analizarYa(id: number, c: Cache, ahora: number) {
    const db = this.ctx.database.db
    if (Date.now() - this.ajustesLeidos > 60_000) {
      this.ajustes = await leerAjustes(db)
      this.parametros = await leerParametros(db)
      this.ajustesLeidos = Date.now()
    }
    let j = c.ctx
    if (!j) {
      // Si un botón del chofer la invalida mientras se lee (otra conexión del pool confirma después de
      // esta lectura), lo leído puede ser de antes: se usa en esta pasada pero no se guarda, y se lee
      // de nuevo en la próxima.
      const version = c.versionCtx
      j = await this.cargarJornada(id)
      if (!j) return
      if (c.versionCtx === version) c.ctx = j
      else c.otraVez = true
    }
    if (!c.puntos) {
      const filas = await db
        .select({ ts: posiciones.ts, lat: posiciones.lat, lng: posiciones.lng, precision: posiciones.precision, velocidad: posiciones.velocidad, rumbo: posiciones.rumbo, bateria: posiciones.bateria, recibido: posiciones.recibido, dispositivo: posiciones.dispositivo })
        .from(posiciones)
        .where(eq(posiciones.jornadaId, id))
        .orderBy(asc(posiciones.ts))
      const puntos: PuntoGps[] = filas.map((f) => ({ ...f, ts: f.ts.getTime(), recibido: f.recibido.getTime() }))
      for (const p of c.puntosPendientes.splice(0)) insertarOrdenado(puntos, p)
      c.puntos = puntos
    }
    if (!c.latidos) {
      const filas = await db.select().from(latidos).where(eq(latidos.jornadaId, id)).orderBy(asc(latidos.ts))
      const ls: LatidoGps[] = filas.map((l) => ({ ts: l.ts.getTime(), gps: l.gps, primerPlano: l.primerPlano, bateria: l.bateria, red: l.red, app: l.app, cargando: l.cargando, dispositivo: l.dispositivo }))
      for (const l of c.latidosPendientes.splice(0)) insertarOrdenado(ls, l)
      c.latidos = ls
    }
    if (!c.guardados) {
      const filas = await db.select().from(hitos).where(and(eq(hitos.jornadaId, id), eq(hitos.origen, 'auto')))
      c.guardados = new Map(filas.map((h) => [h.clave, firma(h.ts.getTime(), h.hasta?.getTime() ?? null, h.paradaId, h.vuelta, h.lat, h.lng, h.datos)]))
      c.avisados = new Map(filas.map((h) => [h.clave, firmaAviso(h.ts.getTime(), h.hasta?.getTime() ?? null, h.paradaId)]))
    }
    c.avisados ??= new Map()
    if (!c.autos) {
      c.autos = new Map(j.paradas.map((p) => [p.id, (p as ParadaCtx & { auto?: string }).auto ?? '']))
    }

    const r = analizarRecorrido({
      fecha: j.fecha,
      inicioMin: j.inicioMin,
      cargaMin: j.cargaMin,
      cargasPlan: cargasPorVuelta(j.cargaMin, j.cargaMinPorBulto, j.paradas),
      deposito: j.deposito,
      paradas: j.paradas,
      planGeometria: j.planGeometria,
      trafico: this.parametros?.trafico ?? [],
      puntos: c.puntos,
      latidos: c.latidos,
      ahora,
      finReal: j.finReal,
      ajustes: this.ajustes,
    })

    // ── Hitos: los nuevos o cambiados se guardan; los que ya no aparecen se borran.
    const vistos = new Set<string>()
    for (const h of r.hitos) {
      vistos.add(h.clave)
      const f = firma(h.ts, h.hasta, h.paradaId, h.vuelta, h.lat, h.lng, h.datos)
      if (c.guardados.get(h.clave) === f) continue
      await db
        .insert(hitos)
        .values({ jornadaId: id, clave: h.clave, tipo: h.tipo, ts: new Date(h.ts), hasta: h.hasta ? new Date(h.hasta) : null, paradaId: h.paradaId, vuelta: h.vuelta, lat: h.lat, lng: h.lng, origen: 'auto', datos: h.datos })
        .onConflictDoUpdate({
          target: [hitos.jornadaId, hitos.clave],
          set: { tipo: h.tipo, ts: new Date(h.ts), hasta: h.hasta ? new Date(h.hasta) : null, paradaId: h.paradaId, vuelta: h.vuelta, lat: h.lat, lng: h.lng, datos: h.datos, actualizado: new Date() },
        })
      c.guardados.set(h.clave, f)
    }
    const viejos = [...c.guardados.keys()].filter((k) => !vistos.has(k))
    if (viejos.length) {
      await db.delete(hitos).where(and(eq(hitos.jornadaId, id), eq(hitos.origen, 'auto'), inArray(hitos.clave, viejos)))
      for (const k of viejos) c.guardados.delete(k)
    }
    // Lo que hay que avisar: los nuevos y los que empezaron o terminaron (no cada minuto que suma uno
    // que sigue), y los borrados (llegaron puntos atrasados y no pasó: una parada falsa en un corte).
    const avisar: HitoSeguimiento[] = []
    for (const h of r.hitos) {
      if (!HITOS_AVISADOS.has(h.tipo)) continue
      const f = firmaAviso(h.ts, h.hasta, h.paradaId)
      if (c.avisados.get(h.clave) === f) continue
      c.avisados.set(h.clave, f)
      avisar.push(h)
    }
    const borrados = [...c.avisados.keys()].filter((k) => !vistos.has(k))
    for (const k of borrados) c.avisados.delete(k)

    // ── Llegada y salida automáticas en cada parada.
    for (const p of j.paradas) {
      const v = r.visitas.find((x) => x.paradaId === p.id)
      const f = v ? `${v.llegada}|${v.salida ?? ''}` : ''
      if (c.autos.get(p.id) === f) continue
      await db
        .update(paradas)
        .set({ llegadaAuto: v ? new Date(v.llegada) : null, salidaAuto: v?.salida ? new Date(v.salida) : null })
        .where(eq(paradas.id, p.id))
      c.autos.set(p.id, f)
    }

    // ── ETA en vivo y la ruta por las calles.
    const eta = this.etaVivo(id, c, j, r, ahora)
    // El último latido del celular que se sigue (con dos, la batería no salta entre uno y otro).
    const ultimoLatido = r.ultimoLatido
    c.principal = r.dispositivo
    c.rastreadorSeQuedo = r.rastreadorSeQuedo != null
    const ultimaSenal = Math.max(r.ultimaPosicion?.recibido ?? r.ultimaPosicion?.ts ?? 0, ultimoLatido?.ts ?? 0) || null
    const resumen: ResumenSeguimiento = {
      calculado: ahora,
      estado: r.estado,
      estadoDesde: r.estadoDesde,
      paradaActualId: r.paradaActualId,
      ultimaPosicion: r.ultimaPosicion,
      fuente: r.fuente,
      ultimaSenal,
      ultimoLatido,
      rastreadorSeQuedo: r.rastreadorSeQuedo,
      velocidadKmh: r.ultimaPosicion?.velocidad != null && ahora - r.ultimaPosicion.ts < 60_000 ? Math.round(r.ultimaPosicion.velocidad * 3.6) : r.estado === 'manejando' ? null : 0,
      metros: r.metros,
      velMaxKmh: r.velMaxKmh,
      velPromKmh: r.velPromKmh,
      citacion: r.citacion,
      vueltas: r.vueltas,
      detenido: r.detenido,
      desvio: r.desvio,
      exceso: r.exceso,
      fueraDeSecuencia: r.fueraDeSecuencia,
      noPlanificadas: r.noPlanificadas,
      segmentos: r.segmentos,
      eta,
    }
    const cambioEstado = c.resumen?.estado !== resumen.estado
    c.resumen = resumen
    if (cambioEstado || Date.now() - c.ultimaEscritura > 10_000) {
      await db.update(jornadas).set({ seguimiento: resumen }).where(eq(jornadas.id, id))
      c.ultimaEscritura = Date.now()
    }

    // ── Al bus: el resumen (sin los segmentos, que van en el detalle), los hitos nuevos y las alertas.
    const { segmentos: _s, ...liviano } = resumen
    this.ctx.bus.publicar({ canal: 'vivo', tipo: 'seguimiento', datos: { jornadaId: id, resumen: liviano } })
    for (const h of avisar) this.ctx.bus.publicar({ canal: 'vivo', tipo: 'hito', datos: { jornadaId: id, hito: h } })
    if (borrados.length) this.ctx.bus.publicar({ canal: 'vivo', tipo: 'hitos-borrados', datos: { jornadaId: id, claves: borrados } })
    // El rastreador de la jornada, con lo último que se sabe de él (su señal, su batería): para sus alertas.
    const rastreador = (await rastreadoresDeJornadas(db, [id])).get(id) ?? null
    this.publicarAlertas(id, this.alertasDe(j, resumen, ahora, rastreador))
  }

  /** Alertas de una jornada con lo que dice el seguimiento (las mismas que calcula estadoVivo). */
  alertasDe(j: JornadaCtx, s: ResumenSeguimiento, ahora: number, rastreador: RastreadorDeJornada | null = null): AlertaVivo[] {
    const datos = {
      fecha: j.fecha,
      estado: j.estado as never,
      inicioMin: j.inicioMin,
      pagasMin: j.pagasMin,
      redondeo: j.redondeo,
      costoHoraExtra: j.costoHoraExtra,
      inicioReal: j.inicioReal ? new Date(j.inicioReal) : null,
      finReal: j.finReal ? new Date(j.finReal) : null,
      planFin: j.planFin,
      paradas: j.paradas.map((p) => ({ ...p, llegadaReal: p.llegadaBoton ? new Date(p.llegadaBoton) : null, salidaReal: p.salidaBoton ? new Date(p.salidaBoton) : null })),
    }
    return calcularAlertas(
      {
        ...datos,
        jornadaId: j.id,
        proyeccion: proyectar(datos, new Date(ahora)),
        posiciones: [],
        ultimoContacto: s.ultimaSenal ? new Date(s.ultimaSenal) : null,
        deposito: j.deposito,
        seguimiento: s,
        ajustes: this.ajustes,
        cargaMin: j.cargaMin,
        cargasPlan: cargasPorVuelta(j.cargaMin, j.cargaMinPorBulto, j.paradas),
        rastreador,
      },
      new Date(ahora),
    )
  }

  /**
   * Avisa por el bus las alertas nuevas de una jornada (o las que se agravaron por encima de lo que ya
   * se avisó). Con histéresis: una alerta que falta en una pasada sigue activa hasta `finAlertaMs`
   * sin aparecer, así no se vuelve a avisar cada vez que el valor cruza el umbral (y sigue siendo la
   * misma, con el mismo "desde").
   */
  publicarAlertas(jornadaId: number, alertas: AlertaVivo[], ahora = this.ahora()) {
    const vistas = new Set<string>()
    for (const a of alertas) {
      vistas.add(a.clave)
      const antes = this.activas.get(a.clave)
      const desde = antes?.desde ?? (a.desde ? Date.parse(a.desde) : ahora)
      if (antes == null || ORDEN_NIVEL[a.nivel] > ORDEN_NIVEL[antes.nivel]) {
        this.ctx.bus.publicar({ canal: 'vivo', tipo: 'alerta', datos: { jornadaId, nivel: a.nivel, texto: a.texto, ts: new Date(ahora).toISOString(), tipo: a.tipo, clave: a.clave, desde: a.desde ?? new Date(desde).toISOString() } })
        this.activas.set(a.clave, { nivel: a.nivel, visto: ahora, desde })
      } else antes.visto = ahora
    }
    for (const [k, v] of this.activas) if (k.startsWith(`${jornadaId}:`) && !vistas.has(k) && ahora - v.visto >= this.finAlertaMs) this.activas.delete(k)
  }

  /**
   * Desde cuándo pasa una alerta que no lo dice sola (un atraso, una extra): la primera vez que se
   * avisó. Así En vivo la ubica siempre en el mismo lugar, también después de recargar.
   */
  conDesde(alertas: AlertaVivo[]): AlertaVivo[] {
    return alertas.map((a) => {
      if (a.desde) return a
      const x = this.activas.get(a.clave)
      return x ? { ...a, desde: new Date(x.desde).toISOString() } : a
    })
  }

  /** Libera la memoria de las jornadas que nadie miró en un rato. */
  limpiar(maxMs = 3 * 60 * 60_000) {
    for (const [id, c] of this.caches) if (Date.now() - c.usado > maxMs && !c.corriendo) this.caches.delete(id)
  }

  // ───────────────────────────── ETA y ruta viva ─────────────────────────────

  private etaVivo(id: number, c: Cache, j: JornadaCtx, r: ResultadoAnalisis, ahora: number): EtaVivo | null {
    if (j.finReal || j.estado === 'terminada' || !r.ultimaPosicion) return null
    const pos = r.ultimaPosicion
    // Lo que falta, con el depósito donde corresponde (regreso y carga entre vueltas, la carga que le
    // queda si está cargando, el final si termina ahí).
    const { nodos, coords, enCliente } = pendientesEta({
      paradas: j.paradas,
      analisis: r,
      deposito: j.deposito,
      finModo: j.finModo,
      cargaMin: j.cargaMin,
      cargaMinPorBulto: j.cargaMinPorBulto,
      citacion: instanteBA(j.fecha, j.inicioMin).getTime(),
      ahora,
    })
    if (!nodos.length) return null
    const clave = nodos.map((n) => (n.tipo === 'parada' ? n.id : 'd')).join(',')

    // ¿Hace falta pedir la ruta de nuevo?
    const ruta = c.ruta
    const lejosDeLaRuta = ruta ? distanciaARuta(pos, ruta) > 200 : true
    const vieja = ruta ? ahora - ruta.calculado > 120_000 && metrosEntre(pos, ruta.origen) > 150 : true
    if (!ruta || ruta.clave !== clave || lejosDeLaRuta || vieja) this.pedirRuta(id, pos, coords, clave)

    // Mientras llega la del ruteador (o si le faltara algún tramo): línea recta × rodeo a 32 km/h.
    const puntos = [pos, ...coords]
    const estimado = (i: number) => (metrosEntre(puntos[i], puntos[i + 1]) * 1.35) / (32_000 / 3600)
    let segundos: number[]
    if (ruta && ruta.clave === clave) {
      segundos = coords.map((_, i) => ruta.segundos[i] ?? estimado(i))
      // Primer tramo: lo que le falta por la ruta hasta la primera parada (se mueve con cada posición).
      const total = ruta.acum[ruta.idxPrimera] || 1
      const falta = Math.max(0, total - avanceEnRuta(pos, ruta))
      segundos[0] = segundos[0] * Math.min(1.5, falta / total)
    } else segundos = coords.map((_, i) => estimado(i))
    return calcularEtaVivo({
      ahora,
      fecha: j.fecha,
      inicioMin: j.inicioMin,
      pagasMin: j.pagasMin,
      redondeo: j.redondeo,
      costoHoraExtra: j.costoHoraExtra,
      trafico: this.parametros?.trafico ?? [],
      nodos,
      segundos,
      enCliente,
      finModo: j.finModo,
    })
  }

  private pedirRuta(id: number, pos: { lat: number; lng: number }, coords: { lat: number; lng: number }[], clave: string) {
    this.colaRutas.set(id, async () => {
      const puntos = [{ lat: pos.lat, lng: pos.lng }, ...coords]
      // El manejo de cada tramo, de a bloques de 25 puntos (lo que entra en una consulta) que se pisan
      // en uno: con 30 paradas y 2 vueltas, los tramos del 25 en adelante también tienen su manejo.
      const segundos: number[] = []
      for (let i = 0; i < puntos.length - 1; i += MAX_PUNTOS_RUTA - 1) {
        const bloque = puntos.slice(i, i + MAX_PUNTOS_RUTA)
        const m = await this.ctx.motor.matriz(bloque)
        for (let k = 0; k < bloque.length - 1; k++) segundos.push(m.duracion[k][k + 1] ?? 0)
      }
      // La línea por las calles hasta las próximas paradas (no hace falta todo el día).
      const geometria = await this.ctx.motor.geometria(puntos.slice(0, Math.min(puntos.length, 8)))
      const acum = [0]
      for (let i = 1; i < geometria.length; i++) acum.push(acum[i - 1] + metrosEntre({ lng: geometria[i - 1][0], lat: geometria[i - 1][1] }, { lng: geometria[i][0], lat: geometria[i][1] }))
      let idxPrimera = geometria.length - 1
      let mejor = Infinity
      for (let i = 0; i < geometria.length; i++) {
        const d = metrosEntre({ lng: geometria[i][0], lat: geometria[i][1] }, coords[0])
        if (d < mejor) {
          mejor = d
          idxPrimera = i
        }
        // La primera vez que pasa cerca alcanza (la ruta puede volver a pasar por ahí).
        if (d < 30) break
      }
      const c = this.cache(id)
      c.ruta = { calculado: this.ahora(), clave, origen: pos, geometria, acum, idxPrimera, segundos }
      this.ctx.bus.publicar({ canal: 'vivo', tipo: 'ruta-viva', datos: { jornadaId: id, geometria, origen: pos } })
      this.programar(id)
    })
    void this.ruteador()
  }

  /** Espera a que el ruteador termine lo pendiente (para los tests). */
  async esperarRutas(): Promise<void> {
    while (this.ruteando || this.colaRutas.size) await new Promise((ok) => setTimeout(ok, 20))
  }

  private async ruteador() {
    if (this.ruteando) return
    this.ruteando = true
    try {
      while (this.colaRutas.size) {
        const [id, tarea] = this.colaRutas.entries().next().value as [number, () => Promise<void>]
        this.colaRutas.delete(id)
        try {
          await tarea()
        } catch (err) {
          this.ctx.log.warn(`No pude calcular la ruta en vivo de la jornada ${id}`, (err as Error).message)
        }
        if (this.colaRutas.size) await new Promise((ok) => setTimeout(ok, this.pausaRuteoMs).unref?.())
      }
    } finally {
      this.ruteando = false
    }
  }

  // ───────────────────────────── Datos de la jornada ─────────────────────────────

  private async cargarJornada(id: number): Promise<JornadaCtx | null> {
    const db = this.ctx.database.db
    const [f] = await db.select({ j: jornadas, fecha: planes.fecha, depositoId: planes.depositoId }).from(jornadas).innerJoin(planes, eq(planes.id, jornadas.planId)).where(eq(jornadas.id, id))
    if (!f) return null
    const { j } = f
    const deps = await db.select().from(depositos)
    const dep = deps.find((d) => d.id === f.depositoId) ?? deps.find((d) => d.principal) ?? deps[0] ?? null
    const ps = await db
      .select({
        p: paradas,
        d: destinos,
        bultos: sql<number>`coalesce((select sum(${pedidos.bultos}) from ${pedidos} where ${pedidos.paradaId} = ${paradas.id}), 0)::float8`,
      })
      .from(paradas)
      .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
      .where(eq(paradas.jornadaId, id))
      .orderBy(asc(paradas.vuelta), asc(paradas.orden))
    const prm = this.parametros ?? (await leerParametros(db))
    return {
      id,
      fecha: f.fecha,
      estado: j.estado,
      inicioMin: j.inicioMin,
      cargaMin: j.cargaMin,
      cargaMinPorBulto: j.cargaMinPorBulto,
      pagasMin: j.pagasMin,
      finModo: j.finModo,
      redondeo: j.redondeo,
      costoHoraExtra: j.costoHoraExtra,
      inicioReal: j.inicioReal?.getTime() ?? null,
      finReal: j.finReal?.getTime() ?? null,
      deposito: dep ? { lat: dep.lat, lng: dep.lng } : null,
      planGeometria: j.geometria,
      planFin: j.plan?.fin ?? null,
      paradas: ps.map(({ p, d, bultos }) => {
        const pp = j.plan?.vueltas.find((v) => v.numero === p.vuelta)?.paradas.find((x) => x.orden === p.orden)
        return {
          id: p.id,
          vuelta: p.vuelta,
          orden: p.orden,
          nombre: d.nombre,
          lat: d.lat,
          lng: d.lng,
          estado: p.estado,
          llegadaBoton: p.llegadaReal?.getTime() ?? null,
          salidaBoton: p.salidaReal?.getTime() ?? null,
          etaLlegada: p.etaLlegada,
          etaSalida: p.etaSalida,
          manejoPlanMin: pp?.manejoMin ?? null,
          metrosPlan: pp?.metros ?? null,
          atencionMin: d.atencionMin ?? d.atencionAprendidaMin ?? atencionEstimada(prm, Number(bultos), d.esExpreso),
          ventanas: d.ventanas,
          bultos: Number(bultos),
          auto: p.llegadaAuto ? `${p.llegadaAuto.getTime()}|${p.salidaAuto?.getTime() ?? ''}` : '',
        }
      }),
    }
  }
}

// ───────────────────────────── Utilidades ─────────────────────────────

function firma(...xs: unknown[]): string {
  return JSON.stringify(xs)
}

/** Lo que cambia el aviso de un hito: cuándo empezó y terminó y en qué parada (no los minutos que suma). */
function firmaAviso(ts: number, hasta: number | null, paradaId: number | null): string {
  return `${ts}|${hasta ?? ''}|${paradaId ?? ''}`
}

/** Inserta manteniendo el orden por ts (lo más común: al final) y sin repetir (mismo celular y misma hora). */
function insertarOrdenado<T extends { ts: number; dispositivo?: string | null }>(arr: T[], x: T) {
  let i = arr.length
  while (i > 0 && arr[i - 1].ts > x.ts) i--
  for (let k = i - 1; k >= 0 && arr[k].ts === x.ts; k--) if ((arr[k].dispositivo ?? '') === (x.dispositivo ?? '')) return
  arr.splice(i, 0, x)
}

/** Cuántos metros de la ruta ya hizo (proyección sobre el vértice más cercano antes de la primera parada). */
function avanceEnRuta(p: { lat: number; lng: number }, r: RutaViva): number {
  let mejor = 0
  let d = Infinity
  for (let i = 0; i <= r.idxPrimera; i++) {
    const x = metrosEntre(p, { lng: r.geometria[i][0], lat: r.geometria[i][1] })
    if (x < d) {
      d = x
      mejor = i
    }
  }
  return r.acum[mejor]
}

function distanciaARuta(p: { lat: number; lng: number }, r: RutaViva): number {
  let d = Infinity
  for (const v of r.geometria) d = Math.min(d, metrosEntre(p, { lng: v[0], lat: v[1] }))
  return d
}

const servicios = new WeakMap<Contexto, Seguimiento>()

/** El servicio de seguimiento de este servidor (uno por contexto). */
export function seguimiento(ctx: Contexto): Seguimiento {
  let s = servicios.get(ctx)
  if (!s) {
    s = new Seguimiento(ctx)
    servicios.set(ctx, s)
  }
  return s
}

/** Para el filtro por día: las jornadas vivas (o recién terminadas) del plan de una fecha. */
export async function jornadasDelDia(db: Executor, fecha: string): Promise<number[]> {
  const filas = await db
    .select({ id: jornadas.id })
    .from(jornadas)
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .where(and(eq(planes.fecha, fecha), notInArray(jornadas.estado, ['borrador', 'cancelada'])))
  return filas.map((f) => f.id)
}

