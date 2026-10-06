/**
 * Siembra un plan de HOY (o de --fecha) con 2–3 jornadas confirmadas, paradas reales de la foto de
 * Odoo en un orden razonable y sus ETAs (evaluarJornada), para probar la app del chofer y En vivo.
 * Imprime los códigos de 6 dígitos con los que entra cada chofer.
 *
 *   npx tsx scripts/sembrar-jornada-demo.ts [--fecha 2026-10-05] [--jornadas 3] [--paradas 7] [--desde-ahora]
 *
 *   --desde-ahora   la citación queda recién pasada, así los camiones salen ahora (para ver En vivo).
 *
 * Usa DATA_DIR / DATABASE_URL / ODOO_SNAPSHOT como el servidor. Con la base embebida (PGlite) el
 * servidor tiene que estar frenado. Si ya había un plan ese día, lo reemplaza (los remitos vuelven a
 * pendientes).
 */
import path from 'node:path'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { nuevoCodigoJornada } from '../server/auth'
import { loadConfig } from '../server/config'
import { acquireDataLock } from '../server/datalock'
import { openDatabase } from '../server/db/client'
import { depositos, destinos, jornadas, paradas, pedidos, planes, transportistas, vehiculos } from '../server/db/schema'
import { loadDotEnv } from '../server/env'
import { metrosEntre } from '../server/geo/motores'
import { consoleLogger as log } from '../server/log'
import { atencionEstimada, leerParametros } from '../server/parametros'
import { COLORES_JORNADA, sincronizarOdoo } from '../server/odoo/sincronizar'
import { crearMotor, crearOdoo } from '../server/server'
import { evaluarJornada } from '../shared/optimizador/evaluar'
import { optimizarOrden } from '../shared/optimizador/optimizar'
import type { JornadaOpt, ParadaOpt, ProblemaRuteo } from '../shared/optimizador/tipos'
import { fechaBA, hhmm, minutoBA } from '../shared/tiempo'

loadDotEnv()
const args = process.argv.slice(2)
const opcion = (n: string) => {
  const i = args.indexOf(`--${n}`)
  return i >= 0 ? args[i + 1] : undefined
}
const fecha = opcion('fecha') ?? fechaBA()
const cuantas = Math.min(3, Math.max(1, Number(opcion('jornadas') ?? 3)))
const porJornada = Math.min(15, Math.max(2, Number(opcion('paradas') ?? 7)))
const desdeAhora = args.includes('--desde-ahora')

const config = loadConfig()
const lock = config.databaseUrl ? null : acquireDataLock(config.dataDir)
const database = await openDatabase({ databaseUrl: config.databaseUrl, pgliteDir: config.databaseUrl ? null : path.join(config.dataDir, 'pglite'), log })
const db = database.db

try {
  if ((await db.$count(pedidos)) === 0) {
    log.info('La base no tiene remitos: leo la foto de Odoo…')
    await sincronizarOdoo(db, await crearOdoo(config, log), log, 'sembrar-demo')
  }
  const p = await leerParametros(db)
  const [dep] = await db.select().from(depositos).where(eq(depositos.principal, true))
  if (!dep) throw new Error('No hay depósito principal: arrancá el servidor una vez primero.')

  // ── El plan del día (si ya había, se rehace)
  let [plan] = await db.select().from(planes).where(eq(planes.fecha, fecha))
  if (plan) {
    const viejas = await db.select({ id: jornadas.id }).from(jornadas).where(eq(jornadas.planId, plan.id))
    if (viejas.length) {
      const ps = await db.select({ id: paradas.id }).from(paradas).where(inArray(paradas.jornadaId, viejas.map((j) => j.id)))
      if (ps.length) await db.update(pedidos).set({ estado: 'pendiente', paradaId: null }).where(inArray(pedidos.paradaId, ps.map((x) => x.id)))
      await db.delete(jornadas).where(inArray(jornadas.id, viejas.map((j) => j.id)))
    }
    ;[plan] = await db.update(planes).set({ estado: 'confirmado', confirmado: new Date(), version: plan.version + 1, depositoId: dep.id }).where(eq(planes.id, plan.id)).returning()
  } else {
    ;[plan] = await db.insert(planes).values({ fecha, depositoId: dep.id, estado: 'confirmado', confirmado: new Date() }).returning()
  }

  // ── Vehículos de transportistas que reparten
  const vs = await db
    .select({ v: vehiculos, reparte: transportistas.reparte })
    .from(vehiculos)
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(and(eq(vehiculos.activo, true), eq(vehiculos.esRetiro, false)))
  const elegidos = [...vs].sort((a, b) => Number(b.reparte) - Number(a.reparte) || Number(!!b.v.patente) - Number(!!a.v.patente)).slice(0, cuantas)
  if (!elegidos.length) throw new Error('No hay vehículos en la base.')

  // ── Destinos con remitos pendientes y ubicados, cerca del depósito (el AMBA)
  const filas = await db
    .select({ pedido: pedidos, destino: destinos })
    .from(pedidos)
    .innerJoin(destinos, eq(destinos.id, pedidos.destinoId))
    .where(and(eq(pedidos.estado, 'pendiente'), isNotNull(destinos.lat), isNotNull(destinos.lng)))
  const porDestino = new Map<number, { destino: (typeof filas)[number]['destino']; pedidos: (typeof filas)[number]['pedido'][] }>()
  for (const f of filas) {
    const g = porDestino.get(f.destino.id) ?? { destino: f.destino, pedidos: [] }
    g.pedidos.push(f.pedido)
    porDestino.set(f.destino.id, g)
  }
  const cerca = [...porDestino.values()]
    .map((g) => ({ ...g, metros: metrosEntre(dep, { lat: g.destino.lat!, lng: g.destino.lng! }) }))
    .filter((g) => g.metros > 300 && g.metros < 35_000)
    .sort((a, b) => a.metros - b.metros)
    .slice(0, Math.round(elegidos.length * porJornada * 1.4))
  if (cerca.length < elegidos.length * 2) throw new Error(`Hay pocos destinos ubicados con remitos pendientes (${cerca.length}). ¿Terminó la geocodificación?`)
  // Por sectores alrededor del depósito: cada camión una zona.
  const angulo = (g: (typeof cerca)[number]) => Math.atan2(g.destino.lat! - dep.lat, g.destino.lng! - dep.lng)
  cerca.sort((a, b) => angulo(a) - angulo(b))
  const tam = Math.ceil(cerca.length / elegidos.length)
  const grupos = elegidos.map((_, i) => cerca.slice(i * tam, (i + 1) * tam).sort((a, b) => a.metros - b.metros).slice(0, porJornada))

  const motor = crearMotor(config, log)
  const ahora = minutoBA()
  const resumen: string[] = []

  for (let i = 0; i < elegidos.length; i++) {
    const { v } = elegidos[i]
    const grupo = grupos[i]
    if (!grupo.length) continue
    const puntos = [{ lat: dep.lat, lng: dep.lng }, ...grupo.map((g) => ({ lat: g.destino.lat!, lng: g.destino.lng! }))]
    const matriz = await motor.matriz(puntos)
    const costoServicio = v.costoServicio ?? p.costoServicio
    const inicio = desdeAhora ? Math.max(0, Math.floor((ahora - p.cargaMin + 2) / 5) * 5) : p.inicioMin
    // La tercera hace dos vueltas (vuelve a cargar a mitad del día).
    const vueltasMax = i === 2 ? 2 : 1
    const jo: JornadaOpt = {
      id: `j${i}`,
      inicio,
      cargaMin: p.cargaMin,
      cargaMinPorBulto: p.cargaMinPorBulto,
      pagasMin: p.pagasMin,
      extraMaxMin: p.extraMaxMin,
      capacidadBultos: v.capacidadBultos ?? p.capacidadBultos,
      vueltasMax,
      finModo: 'ultima_entrega',
      costoServicio,
      costoHoraExtra: (costoServicio * (v.pctHoraExtra ?? p.pctHoraExtra)) / 100,
      redondeoExtra: p.redondeoExtra,
      costoRegresoOperario: p.costoRegresoOperario,
      costoKm: p.costoKm,
      citada: true,
      habilidades: v.habilidades,
    }
    const pos: ParadaOpt[] = grupo.map((g, k) => {
      const bultos = g.pedidos.reduce((s, x) => s + x.bultos, 0)
      return {
        id: `d${g.destino.id}`,
        nodo: k + 1,
        bultos,
        atencionMin: g.destino.atencionMin ?? g.destino.atencionAprendidaMin ?? atencionEstimada(p, bultos, g.destino.esExpreso),
        ventanas: g.destino.ventanas,
        requiere: [],
        prioridad: 1,
      }
    })
    const problema: ProblemaRuteo = {
      jornadas: [jo],
      paradas: pos,
      matriz,
      trafico: p.trafico,
      objetivo: { penalidadSinAsignar: 10_000_000, pesoKm: 50, pesoBalance: 0 },
      tiempoLimiteMs: 1000,
      semilla: 1,
    }
    // Vecino más cercano y después 2-opt.
    const orden: ParadaOpt[] = []
    let nodo = 0
    const quedan = [...pos]
    while (quedan.length) {
      quedan.sort((a, b) => matriz.duracion[nodo][a.nodo] - matriz.duracion[nodo][b.nodo])
      const s = quedan.shift()!
      orden.push(s)
      nodo = s.nodo
    }
    const mitad = Math.ceil(orden.length / 2)
    const vueltasIds = vueltasMax === 2 ? [orden.slice(0, mitad).map((x) => x.id), orden.slice(mitad).map((x) => x.id)] : [orden.map((x) => x.id)]
    const mejor = optimizarOrden(problema, { jornadaId: jo.id, vueltas: vueltasIds })
    const porId = new Map(pos.map((x) => [x.id, x]))
    const vueltas = mejor.vueltas.map((v2) => v2.map((id) => porId.get(id)!))
    const planJ = evaluarJornada(problema, jo, vueltas)
    planJ.jornadaId = jo.id

    const geometria: [number, number][][] = []
    for (let vi = 0; vi < vueltas.length; vi++) {
      const ultima = vi === vueltas.length - 1
      const ruta = [puntos[0], ...vueltas[vi].map((x) => puntos[x.nodo]), ...(ultima ? [] : [puntos[0]])]
      geometria.push(await motor.geometria(ruta))
    }

    const codigo = await nuevoCodigoJornada(db)
    const [j] = await db
      .insert(jornadas)
      .values({
        planId: plan.id,
        vehiculoId: v.id,
        color: COLORES_JORNADA[i % COLORES_JORNADA.length],
        inicioMin: inicio,
        cargaMin: p.cargaMin,
        cargaMinPorBulto: p.cargaMinPorBulto,
        pagasMin: p.pagasMin,
        extraMaxMin: p.extraMaxMin,
        vueltasMax,
        finModo: 'ultima_entrega',
        capacidadBultos: jo.capacidadBultos,
        costoServicio,
        costoHoraExtra: jo.costoHoraExtra,
        redondeo: p.redondeoExtra,
        costoRegresoOperario: p.costoRegresoOperario,
        costoKm: p.costoKm,
        habilidades: v.habilidades,
        estado: 'confirmada',
        codigo,
        choferTelefono: '11 5555-0000',
        plan: planJ,
        geometria,
      })
      .returning()
    for (const vp of planJ.vueltas) {
      for (const pp of vp.paradas) {
        const g = grupo.find((x) => `d${x.destino.id}` === pp.id)!
        const [fila] = await db
          .insert(paradas)
          .values({ jornadaId: j.id, destinoId: g.destino.id, vuelta: vp.numero, orden: pp.orden, etaLlegada: Math.round(pp.llegada), etaSalida: Math.round(pp.salida) })
          .returning({ id: paradas.id })
        await db.update(pedidos).set({ paradaId: fila.id, estado: 'planificado' }).where(inArray(pedidos.id, g.pedidos.map((x) => x.id)))
      }
    }
    resumen.push(
      `  ${codigo}  ${v.nombre.padEnd(28).slice(0, 28)}  ${planJ.paradas} paradas · ${Math.round(planJ.bultos)} bultos · ${planJ.vueltas.length} vuelta(s) · ` +
        `citación ${hhmm(inicio)} → fin ${hhmm(planJ.fin)}${planJ.extraPagaMin ? ` (+${planJ.extraPagaMin} min extra)` : ''}`,
    )
  }

  const web = `http://chofer.localhost:${process.env.WEB_PORT ?? 5192}`
  console.log(`\n✓ Plan del ${fecha} confirmado (motor ${motor.nombre}). Códigos de los choferes:\n`)
  console.log(resumen.join('\n'))
  console.log(`\n  App del chofer: ${web}/chofer?codigo=<código>`)
  console.log(`  En vivo:        ${web}/vivo\n`)
} finally {
  await database.close()
  lock?.release()
}
