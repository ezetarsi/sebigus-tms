/**
 * Rastreadores GPS (ver shared/rastreo.ts y docs/rastreadores.md).
 *
 * Ingreso de posiciones (máquina a máquina, sin usuario; con la clave RASTREO_CLAVE):
 *   POST /api/rastreo/traccar        el "position forwarding" de Traccar en JSON ({ position, device }). La clave va en
 *                                    el header (traccar.xml: forward.header = "Authorization: Bearer <clave>", o
 *                                    "X-Clave-Rastreo: <clave>")
 *   GET|POST /api/rastreo/osmand     el protocolo OsmAnd (Traccar Client y algunos equipos): parámetros en la URL o en un
 *                                    formulario, o el JSON de la Traccar Client nueva. La clave puede ir en la URL
 *                                    (?clave=…: Traccar Client no manda headers), con RASTREO_CLAVE_OSMAND si se dio
 * Los dos responden 200 aunque el equipo no esté dado de alta o no tenga jornada (si no, Traccar reintentaría para
 * siempre); 401 sin la clave, 503 si el ingreso está apagado (sin clave en el servidor).
 *
 * Logística (con sesión):
 *   GET    /api/rastreo/rastreadores                    todos, con dónde están, su batería, cuándo mandaron y a qué
 *                                                       jornada están asignados; y los equipos desconocidos
 *   POST   /api/rastreo/rastreadores                    { identificador, nombre, modelo?, nota? } (analista)
 *   PATCH  /api/rastreo/rastreadores/:id                { identificador?, nombre?, modelo?, nota?, activo? } (analista)
 *   DELETE /api/rastreo/rastreadores/:id                sólo si nunca se usó (si no, se da de baja) (analista)
 *   GET    /api/rastreo/rastreadores/:id/asignaciones   el registro: qué camión lo llevó y desde/hasta cuándo
 *   PUT    /api/rastreo/jornadas/:id                    { rastreadorId: número o null, mover? } asigna / cambia / saca (analista)
 *   GET    /api/rastreo/jornadas/:id                    el rastreador de esa jornada y su registro
 *
 * La asignación de una jornada que terminó o salió del plan se libera sola: al instante con el aviso del bus y, por las
 * dudas, un vigilante cada minuto (también las de los días que cerraron sin que nadie las terminara).
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { asc, count, eq, inArray, isNull } from 'drizzle-orm'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { requiereRol, requiereUsuario } from '../auth'
import { ahoraDe, type AppEnv, type Contexto } from '../contexto'
import { depositos, eventos, jornadas, planes, rastreadorAsignaciones, rastreadores, vehiculos } from '../db/schema'
import { enSegundoPlano, seEstaCerrando } from '../trabajos'
import { leerAjustes } from '../vivo/seguimiento'
import { metrosEntre } from '../../shared/seguimiento'
import type { RastreadorVista, RespuestaRastreadores } from '../../shared/rastreo'
import { asignarRastreador, ErrorRastreo, historial, liberarDeJornada, liberarPorBaja, liberarVencidas, quitarRastreador, rastreadoresDeJornadas, type QuienAsigna } from './asignaciones'
import { equiposDesconocidos, ingresarMensaje, olvidarDesconocido, type ResultadoMensaje } from './ingreso'
import { deOsmand, deOsmandJson, deTraccar, type Leido } from './protocolos'

const sha = (s: string) => createHash('sha256').update(s).digest()

/** La clave que se pide en cada ingreso: Traccar (header) u OsmAnd (header o ?clave=, con su propia clave si se dio). */
function claveDe(ctx: Contexto, via: 'traccar' | 'osmand'): string | undefined {
  return via === 'osmand' ? (ctx.config.rastreo.claveOsmand ?? ctx.config.rastreo.clave) : ctx.config.rastreo.clave
}

function requiereClave(ctx: Contexto, via: 'traccar' | 'osmand'): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const clave = claveDe(ctx, via)
    if (!clave) return c.json({ error: 'El ingreso de posiciones de los rastreadores está apagado en este servidor: falta RASTREO_CLAVE (ver docs/rastreadores.md).' }, 503)
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(c.req.header('authorization') ?? '')?.[1]
    const dada = (bearer ?? c.req.header('x-clave-rastreo') ?? c.req.query('clave') ?? '').trim()
    if (!dada || !timingSafeEqual(sha(dada), sha(clave))) return c.json({ error: 'Falta la clave del rastreo (Authorization: Bearer …) o no es válida.' }, 401)
    await next()
  }
}

const esquemaAlta = z.object({
  identificador: z
    .string()
    .trim()
    .min(3, 'El identificador (el IMEI) es muy corto.')
    .max(64)
    .regex(/^[\w.:@-]+$/, 'El identificador va sin espacios (el IMEI son 15 números).'),
  nombre: z.string().trim().min(1, 'Ponele un nombre corto ("GPS 1").').max(40),
  modelo: z.string().trim().max(60).nullish(),
  nota: z.string().trim().max(500).nullish(),
})

const esquemaEdicion = esquemaAlta.partial().extend({ activo: z.boolean().optional() })

const esquemaAsignar = z.object({ rastreadorId: z.number().int().positive().nullable(), mover: z.boolean().optional() })

/** Los rastreadores como los muestra Flota. */
async function listar(ctx: Contexto): Promise<RespuestaRastreadores> {
  const db = ctx.database.db
  const filas = await db.select().from(rastreadores).orderBy(asc(rastreadores.nombre))
  const vigentes = await db
    .select({ a: rastreadorAsignaciones, fecha: planes.fecha, vehiculo: vehiculos.nombre, patente: vehiculos.patente, color: jornadas.color, estado: jornadas.estado })
    .from(rastreadorAsignaciones)
    .innerJoin(jornadas, eq(jornadas.id, rastreadorAsignaciones.jornadaId))
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .where(isNull(rastreadorAsignaciones.hasta))
  const usos = await db.select({ id: rastreadorAsignaciones.rastreadorId, n: count() }).from(rastreadorAsignaciones).groupBy(rastreadorAsignaciones.rastreadorId)
  const deps = await db.select().from(depositos)
  const dep = deps.find((d) => d.principal) ?? deps[0] ?? null
  const ajustes = await leerAjustes(db)
  const vista: RastreadorVista[] = filas.map((r) => {
    const v = vigentes.find((x) => x.a.rastreadorId === r.id)
    const ultima = r.ultimaTs && r.ultimaLat != null && r.ultimaLng != null ? { ts: r.ultimaTs.toISOString(), lat: r.ultimaLat, lng: r.ultimaLng, velocidad: r.ultimaVelocidad, precision: r.ultimaPrecision } : null
    return {
      id: r.id,
      identificador: r.identificador,
      nombre: r.nombre,
      modelo: r.modelo,
      activo: r.activo,
      nota: r.nota,
      creado: r.creado.toISOString(),
      ultima,
      ultimaSenal: r.ultimaSenal?.toISOString() ?? null,
      bateria: r.bateria,
      cargando: r.cargando,
      protocolo: r.ultimoProtocolo,
      metrosDeposito: ultima && dep ? Math.round(metrosEntre(ultima, dep)) : null,
      jornada: v ? { id: v.a.jornadaId, fecha: v.fecha, vehiculo: v.vehiculo, patente: v.patente, color: v.color, estado: v.estado, desde: v.a.desde.toISOString() } : null,
      usos: usos.find((u) => u.id === r.id)?.n ?? 0,
    }
  })
  return {
    rastreadores: vista,
    desconocidos: equiposDesconocidos(ctx).filter((d) => !filas.some((r) => r.identificador === d.identificador)),
    ingreso: { traccar: !!claveDe(ctx, 'traccar'), osmand: !!claveDe(ctx, 'osmand') },
    deposito: dep ? { lat: dep.lat, lng: dep.lng, nombre: dep.nombre } : null,
    radioDepositoM: ajustes.radioDepositoM,
  }
}

/** El nombre o el identificador ya los usa otro rastreador. */
function errorDeUnico(err: unknown): ErrorRastreo | null {
  const msg = String((err as Error)?.message ?? '') + String((err as { cause?: Error })?.cause?.message ?? '')
  if (/rastreadores_identificador_unique|identificador/i.test(msg) && /unique|duplicate/i.test(msg)) return new ErrorRastreo(409, 'Ya hay un rastreador con ese identificador (IMEI).')
  if (/rastreadores_nombre_unique|nombre/i.test(msg) && /unique|duplicate/i.test(msg)) return new ErrorRastreo(409, 'Ya hay un rastreador con ese nombre: usá otro ("GPS 4").')
  return null
}

export function registrarRastreo(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.use('/api/rastreo/*', bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'El mensaje es demasiado grande.' }, 413) }))

  const responder = (c: Context<AppEnv>, err: unknown) => {
    if (err instanceof ErrorRastreo) return c.json({ error: err.message, ...(err.detalle ? { detalle: err.detalle } : {}) }, err.status)
    const unico = errorDeUnico(err)
    if (unico) return c.json({ error: unico.message }, unico.status)
    throw err
  }

  /** Mete los mensajes en orden (un lote de la Traccar Client nueva puede traer varios). */
  const ingresar = async (c: Context<AppEnv>, leido: Leido) => {
    if (!leido.ok) return c.json({ error: leido.error }, 400)
    const resultados: ResultadoMensaje[] = []
    for (const m of [...leido.mensajes].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))) resultados.push(await ingresarMensaje(ctx, m))
    const [r] = resultados
    return c.json({ ok: true, ...(resultados.length === 1 ? r : { mensajes: resultados.length, resultados }) })
  }

  // ── Ingreso

  app.post('/api/rastreo/traccar', requiereClave(ctx, 'traccar'), async (c) => {
    const cuerpo = await c.req.json().catch(() => undefined)
    if (cuerpo === undefined) return c.json({ error: 'El cuerpo no es JSON: configurá Traccar con forward.type=json (forward.json=true en las versiones viejas).' }, 400)
    return ingresar(c, deTraccar(cuerpo))
  })

  const osmand = async (c: Context<AppEnv>) => {
    const tipo = c.req.header('content-type') ?? ''
    if (c.req.method === 'POST' && tipo.includes('json')) {
      const cuerpo = await c.req.json().catch(() => undefined)
      if (cuerpo === undefined) return c.json({ error: 'El cuerpo no es JSON.' }, 400)
      return ingresar(c, deOsmandJson(cuerpo))
    }
    const params: Record<string, string | undefined> = { ...c.req.query() }
    if (c.req.method === 'POST' && tipo.includes('application/x-www-form-urlencoded')) {
      for (const [k, v] of new URLSearchParams(await c.req.text())) params[k] = v
    }
    delete params.clave
    return ingresar(c, deOsmand(params))
  }
  app.get('/api/rastreo/osmand', requiereClave(ctx, 'osmand'), osmand)
  app.post('/api/rastreo/osmand', requiereClave(ctx, 'osmand'), osmand)

  // ── Logística

  app.get('/api/rastreo/rastreadores', requiereUsuario, async (c) => c.json(await listar(ctx)))

  app.post('/api/rastreo/rastreadores', requiereRol('analista'), async (c) => {
    const b = esquemaAlta.safeParse(await c.req.json().catch(() => null))
    if (!b.success) return c.json({ error: b.error.issues[0]?.message ?? 'Datos inválidos', detalle: b.error.issues }, 400)
    try {
      const [r] = await db
        .insert(rastreadores)
        .values({ identificador: b.data.identificador, nombre: b.data.nombre, modelo: b.data.modelo || null, nota: b.data.nota || null })
        .returning()
      await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'rastreador.alta', entidad: 'rastreador', entidadId: String(r.id), datos: b.data })
      olvidarDesconocido(ctx, r.identificador)
      return c.json(r, 201)
    } catch (err) {
      return responder(c, err)
    }
  })

  app.patch('/api/rastreo/rastreadores/:id', requiereRol('analista'), async (c) => {
    const id = Number(c.req.param('id'))
    const b = esquemaEdicion.safeParse(await c.req.json().catch(() => null))
    if (!Number.isInteger(id) || !b.success) return c.json({ error: b.success ? 'Rastreador inválido' : (b.error.issues[0]?.message ?? 'Datos inválidos') }, 400)
    try {
      const [ya] = await db.select().from(rastreadores).where(eq(rastreadores.id, id))
      if (!ya) return c.json({ error: 'No existe ese rastreador.' }, 404)
      const cambios = { ...b.data, ...(b.data.modelo !== undefined ? { modelo: b.data.modelo || null } : {}), ...(b.data.nota !== undefined ? { nota: b.data.nota || null } : {}) }
      const [r] = await db.update(rastreadores).set(cambios).where(eq(rastreadores.id, id)).returning()
      await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'rastreador.editado', entidad: 'rastreador', entidadId: String(id), datos: b.data })
      // Dado de baja: se lo saca del camión que lo lleve.
      if (ya.activo && b.data.activo === false) {
        const sueltas = await liberarPorBaja(db, id, ahoraDe(ctx))
        const estados = sueltas.length ? await db.select({ id: jornadas.id, estado: jornadas.estado }).from(jornadas).where(inArray(jornadas.id, sueltas)) : []
        for (const j of estados) ctx.bus.publicar({ canal: 'vivo', tipo: 'jornada', datos: { jornadaId: j.id, estado: j.estado, ts: ahoraDe(ctx).toISOString() } })
      }
      if (b.data.identificador) olvidarDesconocido(ctx, b.data.identificador)
      return c.json(r)
    } catch (err) {
      return responder(c, err)
    }
  })

  app.delete('/api/rastreo/rastreadores/:id', requiereRol('analista'), async (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) return c.json({ error: 'Rastreador inválido' }, 400)
    const [{ n }] = await db.select({ n: count() }).from(rastreadorAsignaciones).where(eq(rastreadorAsignaciones.rastreadorId, id))
    if (n > 0) return c.json({ error: 'Ese rastreador ya se usó: el registro de qué camión lo llevó queda. Dalo de baja en vez de borrarlo.' }, 409)
    const borrados = await db.delete(rastreadores).where(eq(rastreadores.id, id)).returning()
    if (!borrados.length) return c.json({ error: 'No existe ese rastreador.' }, 404)
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'rastreador.borrado', entidad: 'rastreador', entidadId: String(id), datos: { identificador: borrados[0].identificador, nombre: borrados[0].nombre } })
    return c.json({ ok: true })
  })

  app.get('/api/rastreo/rastreadores/:id/asignaciones', requiereUsuario, async (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) return c.json({ error: 'Rastreador inválido' }, 400)
    return c.json({ asignaciones: await historial(db, { rastreadorId: id, limite: 60 }) })
  })

  const quien = (c: Context<AppEnv>): QuienAsigna => {
    const u = c.get('usuario')!
    return { usuarioId: u.id, nombre: u.nombre, pestana: c.req.header('x-pestana')?.slice(0, 40) }
  }

  app.put('/api/rastreo/jornadas/:id', requiereRol('analista'), async (c) => {
    const jornadaId = Number(c.req.param('id'))
    const b = esquemaAsignar.safeParse(await c.req.json().catch(() => null))
    if (!Number.isInteger(jornadaId) || !b.success) return c.json({ error: 'Datos inválidos' }, 400)
    try {
      if (b.data.rastreadorId == null) {
        await quitarRastreador(ctx, { jornadaId, quien: quien(c) })
      } else {
        await asignarRastreador(ctx, { jornadaId, rastreadorId: b.data.rastreadorId, mover: b.data.mover, quien: quien(c) })
      }
      return c.json({ rastreador: (await rastreadoresDeJornadas(db, [jornadaId])).get(jornadaId) ?? null })
    } catch (err) {
      return responder(c, err)
    }
  })

  app.get('/api/rastreo/jornadas/:id', requiereUsuario, async (c) => {
    const jornadaId = Number(c.req.param('id'))
    if (!Number.isInteger(jornadaId)) return c.json({ error: 'Jornada inválida' }, 400)
    return c.json({ rastreador: (await rastreadoresDeJornadas(db, [jornadaId])).get(jornadaId) ?? null, asignaciones: await historial(db, { jornadaId }) })
  })

  // ── Se libera solo: cuando la jornada termina o sale del plan (el aviso del bus) y, por las dudas, cada minuto.
  ctx.bus.escuchar(['vivo'], (e) => {
    if (e.tipo !== 'jornada') return
    const { jornadaId, estado } = e.datos as { jornadaId: number; estado: string }
    if (estado !== 'terminada' && estado !== 'cancelada') return
    if (seEstaCerrando(ctx)) return
    enSegundoPlano(ctx, `Rastreo: liberar el rastreador de la jornada ${jornadaId}`, liberarDeJornada(ctx, jornadaId).then(() => undefined))
  })
  if (!process.env.VITEST) {
    const parar = iniciarVigilanteRastreo(ctx)
    ctx.trabajos?.alCerrar(parar)
  }
}

/** Cada minuto libera los rastreadores de las jornadas que ya no están vivas. */
export function iniciarVigilanteRastreo(ctx: Contexto, cadaMs = 60_000): () => void {
  let corriendo = false
  const revisar = async () => {
    if (corriendo) return
    corriendo = true
    try {
      const n = await liberarVencidas(ctx)
      if (n) ctx.log.info(`Rastreo: ${n === 1 ? 'se liberó un rastreador' : `se liberaron ${n} rastreadores`} de jornadas que ya terminaron.`)
    } catch (err) {
      ctx.log.error('Vigilante del rastreo', err)
    } finally {
      corriendo = false
    }
  }
  const timer = setInterval(() => {
    if (!seEstaCerrando(ctx)) enSegundoPlano(ctx, 'Vigilante del rastreo', revisar())
  }, cadaMs)
  timer.unref()
  return () => clearInterval(timer)
}

