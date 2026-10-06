/**
 * Lo puro de la pantalla Planificar: operaciones sobre la asignación (inmutables, para poder
 * deshacer), el orden más corto del lazo, los tramos de la línea de tiempo y los filtros de
 * pendientes. Sin React ni mapa: se prueba con vitest.
 */
import type { JornadaPlan, VueltaPlan } from '@shared/optimizador/tipos'
import type { FueraDelMapa, TipoEntrega } from '@shared/alcance'
import { asignacionDeParadas, claveVuelta } from '@shared/planes/armar'
import { duracion } from '@shared/tiempo'
import type { AsignacionJornada, DestinoFueraDelMapa, DestinoPlan, ItemAsignacion, MatrizPlan, ParadaDia, PedidoPlan, PlanDia, Propuesta, ResumenPlan } from '@shared/planes/tipos'
import { nombreRequisito } from '@shared/requisitos'

export type Asig = AsignacionJornada[]

// ───────────────────────────── Dónde está cada destino ─────────────────────────────

export type Ubicacion = {
  jornadaId: number
  /** Índice de la vuelta en la asignación (puede haber vueltas vacías recién creadas). */
  vuelta: number
  /** Índice dentro de la vuelta. */
  orden: number
  /** Número de parada en la jornada (1..n, contando todas las vueltas). */
  numero: number
  /** Número de vuelta contando sólo las que tienen paradas (1..n). */
  numeroVuelta: number
  item: ItemAsignacion
}

export function ubicaciones(a: Asig): Map<number, Ubicacion> {
  const m = new Map<number, Ubicacion>()
  for (const j of a) {
    let numero = 0
    let numeroVuelta = 0
    j.vueltas.forEach((v, vi) => {
      if (v.length) numeroVuelta++
      v.forEach((item, oi) => m.set(item.destinoId, { jornadaId: j.jornadaId, vuelta: vi, orden: oi, numero: ++numero, numeroVuelta, item }))
    })
  }
  return m
}

/**
 * El número (1..n) con el que se muestra la vuelta `vi`: las vueltas con paradas que tiene antes, más
 * uno. Una vuelta vacía recién creada al final lleva el número que va a tener cuando se le sumen
 * puntos (no el de la anterior).
 */
export function numeroDeVuelta(vueltas: unknown[][], vi: number): number {
  return vueltas.slice(0, vi).filter((v) => v.length).length + 1
}

/** El plan (evaluado) de la vuelta `vi` de la asignación, salteando las vacías. */
export function vueltaDelPlan(vueltas: ItemAsignacion[][], plan: JornadaPlan | undefined, vi: number): VueltaPlan | undefined {
  if (!plan || !vueltas[vi]?.length) return undefined
  const k = vueltas.slice(0, vi).filter((v) => v.length).length
  return plan.vueltas[k]
}

// ───────────────────────────── Operaciones ─────────────────────────────

function sin(a: Asig, ids: Set<number>): Asig {
  return a.map((j) => ({ ...j, vueltas: j.vueltas.map((v) => (v.some((it) => ids.has(it.destinoId)) ? v.filter((it) => !ids.has(it.destinoId)) : v)) }))
}

/** Saca vueltas vacías, salvo la que se indica (la activa recién creada). */
function compactar(a: Asig, conservar?: { jornadaId: number; vuelta: number }): Asig {
  return a.map((j) => {
    if (!j.vueltas.some((v) => !v.length)) return j
    const vueltas = j.vueltas.filter((v, i) => v.length || (conservar && conservar.jornadaId === j.jornadaId && conservar.vuelta === i))
    return { ...j, vueltas }
  })
}

export function quitar(a: Asig, destinoIds: number[]): Asig {
  return compactar(sin(a, new Set(destinoIds)))
}

/**
 * Suma destinos al final de una vuelta (los saca de donde estuvieran). Si la vuelta no existe se
 * crea. Devuelve también el índice real de la vuelta (puede cambiar al compactar).
 */
export function sumar(a: Asig, jornadaId: number, vuelta: number, destinoIds: number[], items: Map<number, ItemAsignacion> = new Map()): { asig: Asig; vuelta: number } {
  const ids = new Set(destinoIds)
  const base = sin(a, ids)
  let real = vuelta
  const nueva = base.map((j) => {
    if (j.jornadaId !== jornadaId) return j
    const vueltas = j.vueltas.map((v) => v.slice())
    while (vueltas.length <= vuelta) vueltas.push([])
    // Al pasar de un camión a otro se pierde lo fijado (era de aquel camión).
    vueltas[vuelta].push(...destinoIds.map((d) => ({ destinoId: d, ...(items.get(d) ?? {}) })))
    // Vacías antes de la que se usa se van.
    const antes = vueltas.slice(0, vuelta).filter((v) => !v.length).length
    real = vuelta - antes
    return { ...j, vueltas: vueltas.filter((v, i) => v.length || i === vuelta) }
  })
  return { asig: compactar(nueva), vuelta: real }
}

/**
 * Arrastrar en el mapa una parada (o un pendiente) y soltarla sobre otra parada: toma su lugar. En la
 * misma vuelta es como mover en una lista; si viene de otra vuelta, de otro camión o de pendientes,
 * entra justo antes. Al cambiar de camión se pierde lo fijado (era de aquel camión).
 */
export function moverSobre(a: Asig, destinoId: number, objetivoId: number): Asig {
  if (destinoId === objetivoId) return a
  const ub = ubicaciones(a)
  const o = ub.get(objetivoId)
  if (!o) return a
  const u = ub.get(destinoId)
  if (u && u.jornadaId === o.jornadaId && u.vuelta === o.vuelta) {
    return a.map((j) =>
      j.jornadaId !== o.jornadaId
        ? j
        : {
            ...j,
            vueltas: j.vueltas.map((v, vi) => {
              if (vi !== o.vuelta) return v
              const lista = v.slice()
              const [x] = lista.splice(u.orden, 1)
              lista.splice(o.orden, 0, x)
              return lista
            }),
          },
    )
  }
  const item: ItemAsignacion = u && u.jornadaId === o.jornadaId ? u.item : { destinoId }
  const base = u ? sin(a, new Set([destinoId])) : a
  const nueva = base.map((j) =>
    j.jornadaId !== o.jornadaId
      ? j
      : {
          ...j,
          vueltas: j.vueltas.map((v) => {
            const k = v.findIndex((it) => it.destinoId === objetivoId)
            return k < 0 ? v : [...v.slice(0, k), item, ...v.slice(k)]
          }),
        },
  )
  return compactar(nueva)
}

/** Una vuelta vacía al final (para empezar a conectar desde el depósito de nuevo). */
export function nuevaVuelta(a: Asig, jornadaId: number): { asig: Asig; vuelta: number } {
  let vuelta = 0
  const asig = compactar(a).map((j) => {
    if (j.jornadaId !== jornadaId) return j
    vuelta = j.vueltas.length
    return { ...j, vueltas: [...j.vueltas, []] }
  })
  return { asig, vuelta }
}

/** Parte la vuelta: desde este destino (incluido) en adelante va en una vuelta nueva a continuación. */
export function vueltaDesde(a: Asig, destinoId: number): Asig {
  const u = ubicaciones(a).get(destinoId)
  if (!u || u.orden === 0) {
    if (!u) return a
    // Ya es la primera de su vuelta: la vuelta anterior queda como está y no hay nada que partir.
    return a
  }
  return a.map((j) => {
    if (j.jornadaId !== u.jornadaId) return j
    const v = j.vueltas[u.vuelta]
    const vueltas = [...j.vueltas.slice(0, u.vuelta), v.slice(0, u.orden), v.slice(u.orden), ...j.vueltas.slice(u.vuelta + 1)]
    return { ...j, vueltas }
  })
}

/** Fijar al camión / fijar también el orden (ordenFijo implica fija; desfijar saca los dos). */
export function alternarFija(a: Asig, destinoId: number, campo: 'fija' | 'ordenFijo'): Asig {
  return a.map((j) => ({
    ...j,
    vueltas: j.vueltas.map((v) =>
      v.map((it) => {
        if (it.destinoId !== destinoId) return it
        if (campo === 'ordenFijo') return it.ordenFijo ? { ...it, ordenFijo: false } : { ...it, fija: true, ordenFijo: true }
        return it.fija ? { ...it, fija: false, ordenFijo: false } : { ...it, fija: true }
      }),
    ),
  }))
}

export function fijarTodas(a: Asig, jornadaId: number, valor: boolean): Asig {
  return a.map((j) => (j.jornadaId !== jornadaId ? j : { ...j, vueltas: j.vueltas.map((v) => v.map((it) => ({ ...it, fija: valor, ordenFijo: valor ? it.ordenFijo : false }))) }))
}

export function reemplazarVueltas(a: Asig, jornadaId: number, vueltas: ItemAsignacion[][]): Asig {
  return compactar(a.map((j) => (j.jornadaId === jornadaId ? { ...j, vueltas } : j)))
}

export function vaciar(a: Asig, jornadaId: number): Asig {
  return a.map((j) => (j.jornadaId === jornadaId ? { ...j, vueltas: [] } : j))
}

/**
 * La asignación sin vueltas vacías y con cada parada en la misma forma que la devuelve el servidor
 * (`fija` y `ordenFijo` siempre presentes; el orden fijo implica fijar): lo que se guarda y se compara.
 */
export function limpia(a: Asig): Asig {
  return a.map((j) => ({
    jornadaId: j.jornadaId,
    vueltas: j.vueltas.filter((v) => v.length).map((v) => v.map((it) => ({ destinoId: it.destinoId, fija: !!(it.fija || it.ordenFijo), ordenFijo: !!it.ordenFijo }))),
  }))
}

/** ¿Es la misma asignación? (sin mirar vueltas vacías ni la forma de cada parada). */
export function iguales(a: Asig, b: Asig): boolean {
  return JSON.stringify(limpia(a)) === JSON.stringify(limpia(b))
}

/** Deja la asignación alineada con las jornadas del plan (agrega las nuevas, saca las que no están). */
export function alinear(a: Asig, jornadas: { id: number }[]): Asig {
  return jornadas.map((j) => a.find((x) => x.jornadaId === j.id) ?? { jornadaId: j.id, vueltas: [] })
}

// ───────────────────────────── Lo que vale para ciertos puntos ─────────────────────────────
// La matriz de tiempos y el dibujo por calle se calculan para las COORDENADAS del depósito y de los
// destinos: si se corrige un pin o se mueve el depósito, lo calculado antes deja de servir.

type ConPunto = { lat: number | null; lng: number | null }

const punto = (p: ConPunto | undefined) => (p && p.lat != null && p.lng != null ? `${p.lat.toFixed(6)},${p.lng.toFixed(6)}` : 'x')

/** Las coordenadas del depósito y de cada destino con punto. */
export type FirmaPuntos = { deposito: string; destinos: Map<number, string> }

export function firmaPuntos(dia: { deposito: ConPunto; destinos: (ConPunto & { id: number })[] }): FirmaPuntos {
  return { deposito: punto(dia.deposito), destinos: new Map(dia.destinos.filter((d) => d.lat != null && d.lng != null).map((d) => [d.id, punto(d)])) }
}

/**
 * ¿La matriz (pedida con las coordenadas `pedida`) sirve para los puntos de `ahora`? No, si se movió
 * el depósito, si hay un destino con punto que no está o si alguno cambió de lugar.
 */
export function matrizVigente(m: Pick<MatrizPlan, 'nodos'> | null, pedida: FirmaPuntos | null, ahora: FirmaPuntos): boolean {
  if (!m || !pedida || pedida.deposito !== ahora.deposito) return false
  const nodos = new Set(m.nodos)
  for (const [id, p] of ahora.destinos) if (!nodos.has(id) || pedida.destinos.get(id) !== p) return false
  return true
}

/**
 * Los tiempos de viaje: 'cargando' (todavía no hay), 'lista', 'estimada' (en línea recta: el mapa
 * vial no respondió) o 'error' (no se pudieron calcular). Estimada y error se vuelven a pedir solas.
 */
export type EstadoMatriz = 'cargando' | 'lista' | 'estimada' | 'error'

/**
 * Cómo quedan los tiempos de viaje después de pedir la matriz: con la que llegó (`nueva`) o, si el
 * pedido falló (null), con la que había si todavía sirve para estos puntos (`vigente`).
 */
export function estadoTiempos(nueva: Pick<MatrizPlan, 'estimada'> | null, vigente: Pick<MatrizPlan, 'estimada'> | null): EstadoMatriz {
  const m = nueva ?? vigente
  if (!m) return 'error'
  return m.estimada ? 'estimada' : 'lista'
}

/** ¿Hay que volver a pedir la matriz sola en un rato? */
export const reintentarTiempos = (e: EstadoMatriz) => e === 'estimada' || e === 'error'

/** Clave del dibujo por calle de una vuelta: sus destinos, si vuelve y por qué puntos pasa. */
export function claveDibujo(dia: { deposito: ConPunto }, destinos: Map<number, ConPunto>, destinoIds: number[], vuelve: boolean): string {
  return `${claveVuelta(destinoIds, vuelve)}@${punto(dia.deposito)};${destinoIds.map((id) => punto(destinos.get(id))).join(';')}`
}

/** Lo contrario de claveVuelta: los destinos y si vuelve. */
export function leerClaveVuelta(clave: string): { destinoIds: number[]; vuelve: boolean } {
  const [tipo, lista = ''] = clave.split(':')
  return { destinoIds: lista ? lista.split(',').map(Number) : [], vuelve: tipo === 'v' }
}

// ───────────────────────────── Planes guardados ─────────────────────────────

/**
 * Lo que se ve mientras no está la matriz: los planes guardados de cada jornada, con los ids de
 * destino (el servidor los guarda con el id de la parada) y sólo de las jornadas que en pantalla
 * siguen igual que lo guardado (si cambiaron, esos números ya no son de lo que se ve).
 */
export function planesGuardados(dia: Pick<PlanDia, 'jornadas' | 'paradas'>, vista: Asig): Map<number, JornadaPlan> {
  const destinoDeParada = new Map(dia.paradas.map((p) => [String(p.id), p.destinoId]))
  const guardada = asignacionDeParadas(dia.jornadas, dia.paradas)
  const salida = new Map<number, JornadaPlan>()
  for (const j of dia.jornadas) {
    if (!j.plan) continue
    const enPantalla = vista.find((a) => a.jornadaId === j.id) ?? { jornadaId: j.id, vueltas: [] }
    const enServidor = guardada.find((a) => a.jornadaId === j.id) ?? { jornadaId: j.id, vueltas: [] }
    if (!iguales([enPantalla], [enServidor])) continue
    const ids = j.plan.vueltas.flatMap((v) => v.paradas.map((p) => p.id))
    if (ids.some((id) => !destinoDeParada.has(id))) continue
    salida.set(j.id, {
      ...j.plan,
      vueltas: j.plan.vueltas.map((v) => ({ ...v, paradas: v.paradas.map((p) => ({ ...p, id: String(destinoDeParada.get(p.id)) })) })),
    })
  }
  return salida
}

/** Lo que imprime la hoja de ruta de un plan (ETAs, salidas y regresos de cada vuelta, fin, metros), redondeado. */
function firmaHoja(p: JornadaPlan): string {
  const r = Math.round
  return JSON.stringify([
    r(p.inicio),
    r(p.fin),
    r(p.metros),
    p.vueltas.map((v) => [r(v.salida), v.regreso == null ? null : r(v.regreso), v.paradas.map((x) => [x.id, r(x.llegada), r(x.salida)])]),
  ])
}

/**
 * Las jornadas cuyo plan guardado (`guardados`, de planesGuardados: lo que imprime la hoja de ruta)
 * ya no da lo mismo que la cuenta de ahora (`calculados`): se movió el depósito o un pin, cambiaron
 * los parámetros o se guardó con el mapa vial caído.
 */
export function planesDesactualizados(guardados: Map<number, JornadaPlan>, calculados: Map<number, JornadaPlan>): number[] {
  return [...guardados].filter(([id, g]) => {
    const c = calculados.get(id)
    return c != null && firmaHoja(c) !== firmaHoja(g)
  }).map(([id]) => id)
}

/** El plan de una jornada como lo guarda el servidor: con el id de la parada en vez del destino. */
export function planConIdsDeParada(plan: JornadaPlan, jornadaId: number, paradas: Pick<ParadaDia, 'id' | 'jornadaId' | 'destinoId'>[]): JornadaPlan {
  const parada = new Map(paradas.filter((p) => p.jornadaId === jornadaId).map((p) => [String(p.destinoId), String(p.id)]))
  return { ...plan, vueltas: plan.vueltas.map((v) => ({ ...v, paradas: v.paradas.map((p) => ({ ...p, id: parada.get(p.id) ?? p.id })) })) }
}

// ───────────────────────────── Orden más corto (lazo) ─────────────────────────────

/**
 * Orden más corto para recorrer `nodos` saliendo de `desde` (camino abierto: no vuelve).
 * Vecino más cercano y después 2-opt. `dur[i][j]` en segundos.
 */
export function ordenMasCorto(desde: number, nodos: number[], dur: number[][]): number[] {
  if (nodos.length < 2) return nodos.slice()
  const quedan = new Set(nodos)
  const ruta: number[] = []
  let actual = desde
  while (quedan.size) {
    let mejor = -1
    let mejorT = Infinity
    for (const n of quedan) {
      const t = dur[actual][n]
      if (t < mejorT) {
        mejorT = t
        mejor = n
      }
    }
    ruta.push(mejor)
    quedan.delete(mejor)
    actual = mejor
  }
  const costo = (r: number[]) => {
    let c = 0
    let prev = desde
    for (const n of r) {
      c += dur[prev][n]
      prev = n
    }
    return c
  }
  let mejorCosto = costo(ruta)
  let mejoro = true
  let vueltas = 0
  while (mejoro && vueltas++ < 50) {
    mejoro = false
    for (let i = 0; i < ruta.length - 1; i++) {
      for (let k = i + 1; k < ruta.length; k++) {
        const prueba = [...ruta.slice(0, i), ...ruta.slice(i, k + 1).reverse(), ...ruta.slice(k + 1)]
        const c = costo(prueba)
        if (c < mejorCosto - 1e-9) {
          ruta.splice(0, ruta.length, ...prueba)
          mejorCosto = c
          mejoro = true
        }
      }
    }
  }
  return ruta
}

/** ¿El punto (x, y) está adentro del polígono? (rayo par/impar) */
export function adentro(x: number, y: number, poligono: [number, number][]): boolean {
  let dentro = false
  for (let i = 0, j = poligono.length - 1; i < poligono.length; j = i++) {
    const [xi, yi] = poligono[i]
    const [xj, yj] = poligono[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) dentro = !dentro
  }
  return dentro
}

// ───────────────────────────── Línea de tiempo ─────────────────────────────

export type TipoTramo = 'carga' | 'manejo' | 'espera' | 'atencion' | 'regreso' | 'fantasma'

export type Tramo = {
  tipo: TipoTramo
  desde: number
  hasta: number
  /** Número de vuelta (1..n). */
  vuelta: number
  /** Parada (id del destino) a la que va o en la que está. */
  destinoId?: number
  /** Número de parada en la jornada. */
  numero?: number
}

/**
 * Los tramos de una jornada evaluada: carga en el depósito, manejo, espera por la ventana, atención,
 * regreso al depósito entre vueltas (o al final si termina en el depósito) y el regreso que ya no se
 * paga (fantasma) si se libera en la última entrega.
 */
export function tramos(plan: JornadaPlan): Tramo[] {
  const salida: Tramo[] = []
  let t = plan.inicio
  let numero = 0
  for (const v of plan.vueltas) {
    if (v.salida > t + 1e-9) salida.push({ tipo: 'carga', desde: t, hasta: v.salida, vuelta: v.numero })
    t = v.salida
    for (const p of v.paradas) {
      numero++
      const destinoId = Number(p.id)
      if (p.llegada > t + 1e-9) salida.push({ tipo: 'manejo', desde: t, hasta: p.llegada, vuelta: v.numero, destinoId, numero })
      if (p.inicio > p.llegada + 1e-9) salida.push({ tipo: 'espera', desde: p.llegada, hasta: p.inicio, vuelta: v.numero, destinoId, numero })
      salida.push({ tipo: 'atencion', desde: p.inicio, hasta: p.salida, vuelta: v.numero, destinoId, numero })
      t = p.salida
    }
    if (v.regreso != null) {
      salida.push({ tipo: 'regreso', desde: t, hasta: v.regreso, vuelta: v.numero })
      t = v.regreso
    }
  }
  if (plan.paradas && plan.regresoNoPagoMin > 0 && plan.vueltas[plan.vueltas.length - 1]?.regreso == null) {
    salida.push({ tipo: 'fantasma', desde: plan.fin, hasta: plan.fin + plan.regresoNoPagoMin, vuelta: plan.vueltas.length })
  }
  return salida
}

/** Lo que ocupa (px) el texto de la extra ("+12 h 30 min") a la derecha de su fila. */
export const ANCHO_TEXTO_EXTRA = 78

/**
 * El eje de la línea de tiempo [desde, hasta] en minutos, en horas enteras: de 6 a 19 como mínimo, más
 * lo que haga falta. Si una fila termina con extra, deja lugar a la derecha para su texto (que empieza en
 * `finExtra`), así no queda encima de la barra roja. `anchoPista` son los px de la pista (0 = sin medir).
 */
export function ejeTiempo(
  filas: { inicioMin: number; pagasMin: number; hasta: number | null; finExtra: number | null }[],
  referencia: { inicioMin: number; finMin: number | null }[],
  anchoPista: number,
): [number, number] {
  let a = 6 * 60
  let b = 19 * 60
  let finExtra = 0
  for (const f of filas) {
    a = Math.min(a, f.inicioMin - 30)
    b = Math.max(b, f.inicioMin + f.pagasMin + 30)
    if (f.hasta != null) b = Math.max(b, f.hasta + 20)
    if (f.finExtra != null) finExtra = Math.max(finExtra, f.finExtra)
  }
  for (const r of referencia) {
    a = Math.min(a, r.inicioMin - 30)
    if (r.finMin != null) b = Math.max(b, r.finMin + 20)
  }
  const desde = Math.floor(a / 60) * 60
  let hasta = Math.ceil(b / 60) * 60
  if (finExtra) {
    // (hasta − finExtra) / (hasta − desde) ≥ texto / pista  →  hasta ≥ (finExtra − p·desde) / (1 − p)
    const p = anchoPista > ANCHO_TEXTO_EXTRA * 2 ? ANCHO_TEXTO_EXTRA / anchoPista : 0.12
    hasta = Math.max(hasta, Math.ceil((finExtra - p * desde) / (1 - p) / 60) * 60)
  }
  return [desde, hasta]
}

/**
 * Cuántas paradas hay antes de cada vuelta: el número de una parada es ese desplazamiento más su orden
 * en la vuelta. Así la hoja impresa sigue la cuenta como el mapa, la ruta y la app del chofer (la vuelta
 * 2 arranca en 4, no en 1).
 */
export function paradasAntesDeCadaVuelta(vueltas: { paradas: readonly unknown[] }[]): number[] {
  let antes = 0
  return vueltas.map((v) => {
    const n = antes
    antes += v.paradas.length
    return n
  })
}

/**
 * Dónde va la tarjeta del mapa (px dentro del mapa): al costado del punto (a la derecha si entra) y
 * centrada en alto, pero siempre en lo que se ve entre los paneles. El punto puede estar debajo de uno
 * (se pasa el mouse por una fila de la ruta y su destino queda detrás del panel): la tarjeta no.
 */
export function lugarTarjeta(
  punto: { x: number; y: number },
  mapa: { w: number; h: number },
  tarjeta: { ancho: number; alto: number },
  margen: { left: number; right: number; top: number; bottom: number },
): { left: number; top: number } {
  const separacion = 18
  const derecha = punto.x + separacion + tarjeta.ancho <= mapa.w - margen.right
  const ideal = derecha ? punto.x + separacion : punto.x - separacion - tarjeta.ancho
  // Si el lugar entre los paneles fuera más angosto que la tarjeta, manda el panel izquierdo.
  const left = Math.max(margen.left, Math.min(ideal, mapa.w - margen.right - tarjeta.ancho))
  const top = Math.min(Math.max(margen.top, punto.y - tarjeta.alto / 2), mapa.h - margen.bottom - tarjeta.alto)
  return { left, top }
}

// ───────────────────────────── La extra del día ─────────────────────────────

export type TonoExtra = 'rojo' | 'naranja' | 'verde'

/**
 * Cómo se muestra la extra (de un camión o del día): roja sólo si se paga; la que queda dentro de la
 * tolerancia (no se paga) va en naranja y lo dice; sin extra, verde.
 */
export function extraDelDia(extraMin: number, extraPagaMin: number): { valor: string; tono: TonoExtra; detalle: string } {
  if (extraPagaMin > 0.5) return { valor: `+${duracion(extraMin)}`, tono: 'rojo', detalle: `se pagan ${duracion(extraPagaMin)}` }
  if (extraMin > 0.5) return { valor: `+${duracion(extraMin)}`, tono: 'naranja', detalle: 'no se paga (tolerancia)' }
  return { valor: '0', tono: 'verde', detalle: 'sin horas extra' }
}

/**
 * Qué números de la barra no entran en `disponible` px: se van primero los de menos prioridad (el
 * orden de `prioridad`, de más a menos importante), nunca se achican ni se pisan.
 */
export function queNoEntra(items: { clave: string; ancho: number }[], disponible: number, prioridad: readonly string[]): Set<string> {
  const rango = (c: string) => (prioridad.includes(c) ? prioridad.indexOf(c) : prioridad.length)
  const fuera = new Set<string>()
  let libre = disponible
  for (const x of [...items].sort((a, b) => rango(a.clave) - rango(b.clave))) {
    if (x.ancho <= libre + 0.5) libre -= x.ancho
    else fuera.add(x.clave)
  }
  return fuera
}

// ───────────────────────────── La propuesta del sugerido ─────────────────────────────

export type ClaveComparada = 'camiones' | 'paradas' | 'sinAsignar' | 'metros' | 'pagoMin' | 'extraMin' | 'costo' | 'porBulto'

const COMPARAR: { clave: ClaveComparada; valor: (r: ResumenPlan) => number; mejorSiBaja: boolean; umbral: number }[] = [
  { clave: 'camiones', valor: (r) => r.camiones, mejorSiBaja: true, umbral: 0.5 },
  { clave: 'paradas', valor: (r) => r.paradas, mejorSiBaja: false, umbral: 0.5 },
  { clave: 'sinAsignar', valor: (r) => r.sinAsignar, mejorSiBaja: true, umbral: 0.5 },
  { clave: 'metros', valor: (r) => r.metros, mejorSiBaja: true, umbral: 50 },
  { clave: 'pagoMin', valor: (r) => r.pagoMin, mejorSiBaja: true, umbral: 0.5 },
  { clave: 'extraMin', valor: (r) => r.extraMin, mejorSiBaja: true, umbral: 0.5 },
  { clave: 'costo', valor: (r) => r.costo, mejorSiBaja: true, umbral: 1 },
  { clave: 'porBulto', valor: (r) => (r.bultos ? r.costo / r.bultos : 0), mejorSiBaja: true, umbral: 1 },
]

export type FilaComparada = { clave: ClaveComparada; antes: number; despues: number; igual: boolean; mejor: boolean }

/** El antes y el después de una propuesta, número por número ("=" si no cambia de verdad). */
export function compararResumen(antes: ResumenPlan, despues: ResumenPlan): FilaComparada[] {
  return COMPARAR.map((c) => {
    const a = c.valor(antes)
    const d = c.valor(despues)
    const dif = d - a
    return { clave: c.clave, antes: a, despues: d, igual: Math.abs(dif) < c.umbral, mejor: c.mejorSiBaja ? dif < 0 : dif > 0 }
  })
}

/** La misma asignación aunque venga en otro orden de camiones o con camiones vacíos de más. */
export function mismaAsignacion(a: Asig, b: Asig): boolean {
  const norma = (x: Asig) => limpia(x.filter((j) => j.vueltas.some((v) => v.length))).sort((p, q) => p.jornadaId - q.jornadaId)
  return JSON.stringify(norma(a)) === JSON.stringify(norma(b))
}

/** La propuesta no cambia nada que valga la pena aplicar (la misma asignación, o los mismos números). */
export function propuestaSinCambios(p: Pick<Propuesta, 'asignacion' | 'antes' | 'despues'>, base: Asig): boolean {
  return mismaAsignacion(p.asignacion, base) || compararResumen(p.antes, p.despues).every((f) => f.igual)
}

const MOTIVO_REQUISITO = /^Ningún vehículo tiene lo que pide \((.*)\)$/
const MOTIVO_BULTOS = /^Lleva [\d.,]+ bultos y no entra en ningún vehículo$/
/** Lo que no entra en ningún camión por la cantidad de bultos (se agrupan juntos, con los bultos de cada uno). */
export const POR_BULTOS = 'Lleva más bultos de los que entran en un camión'
const GENERAL = 'No entra en ningún camión sin pasarse de horas, capacidad u horario'

/**
 * Por qué un destino quedó afuera, para el analista: los requisitos con su nombre ("No entra semi")
 * en vez del código que arma el optimizador ("no_semi"), y un solo texto para cada motivo (el de los
 * bultos no lleva el número, así se agrupan).
 */
export function motivoLegible(motivo: string, requiere: readonly string[] = []): string {
  const m = MOTIVO_REQUISITO.exec(motivo)
  if (m) {
    const codigos = requiere.length ? requiere : m[1].split(',').map((x) => x.trim()).filter(Boolean)
    return `Ningún camión del día cumple lo que pide: ${codigos.map(nombreRequisito).join(', ')}`
  }
  if (MOTIVO_BULTOS.test(motivo)) return POR_BULTOS
  if (/^No entra en (ninguna jornada|ningún camión) sin pasarse de horas, capacidad u horario$/.test(motivo)) return GENERAL
  return motivo
}

/**
 * Lo que queda afuera agrupado por motivo: primero los motivos propios de cada destino (requisitos,
 * bultos, horario) y al final el general de "no entra sin pasarse", que suele ser el de la mayoría.
 */
export function agruparSinAsignar<D extends { id: number; requiere?: readonly string[] }>(
  sinAsignar: Propuesta['sinAsignar'],
  destinos: Map<number, D>,
): { motivo: string; destinos: D[] }[] {
  const grupos = new Map<string, D[]>()
  for (const s of sinAsignar) {
    const d = destinos.get(s.destinoId)
    if (!d) continue
    const motivo = motivoLegible(s.motivo, d.requiere)
    grupos.set(motivo, [...(grupos.get(motivo) ?? []), d])
  }
  return [...grupos.entries()].map(([motivo, ds]) => ({ motivo, destinos: ds })).sort((a, b) => Number(a.motivo === GENERAL) - Number(b.motivo === GENERAL) || b.destinos.length - a.destinos.length)
}

// ───────────────────────────── Filtros de pendientes ─────────────────────────────

/** Por tipo de entrega (quién lo lleva según Odoo). */
export type FiltroTipo = 'todos' | Exclude<TipoEntrega, 'retiro'>

export type Filtros = {
  texto: string
  /** Sólo los cargados en los últimos 3 días hábiles (hasta la fecha del plan). */
  recientes: boolean
  tipo: FiltroTipo
  /** Qué se lista: lo que entra al mapa o lo que quedó afuera (retiros, fuera de zona). */
  vista: 'mapa' | FueraDelMapa
  bultosMin: number
  orden: 'bultos' | 'antiguedad' | 'nombre'
  /** Sólo lo que salió otro día y no se entregó (para volver a asignarlo). */
  noEntregados: boolean
}

export const FILTROS_INICIALES: Filtros = { texto: '', recientes: true, tipo: 'todos', vista: 'mapa', bultosMin: 0, orden: 'bultos', noEntregados: false }

const TIPOS_FILTRO: FiltroTipo[] = ['todos', 'reparto_propio', 'expreso', 'sin_transportista']

/** El tipo del filtro, aunque venga uno viejo guardado en el navegador ('expresos', 'clientes'). */
export function tipoFiltro(f: Pick<Filtros, 'tipo'>): FiltroTipo {
  const t = f.tipo as string
  if (t === 'expresos') return 'expreso'
  return TIPOS_FILTRO.includes(t as FiltroTipo) ? (t as FiltroTipo) : 'todos'
}

/** La fecha (aaaa-mm-dd) que queda `n` días hábiles atrás contando la del plan (n = 3 → hoy y los 2 hábiles anteriores). */
export function desdeDiasHabiles(fecha: string, n: number): string {
  const d = new Date(`${fecha}T12:00:00Z`)
  let contados = 0
  for (;;) {
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) contados++
    if (contados >= n) break
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return d.toISOString().slice(0, 10)
}

/** Fecha de carga (ISO con hora UTC) → aaaa-mm-dd de Buenos Aires. */
export function diaBA(iso: string): string {
  return new Date(Date.parse(iso) - 3 * 3600_000).toISOString().slice(0, 10)
}

export function normalizar(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

/** Texto en el que se busca: nombre, dirección y localidad del destino; remito, cliente, venta y expreso. */
export function indiceBusqueda(destinos: DestinoPlan[], pedidos: PedidoPlan[]): Map<number, string> {
  const m = new Map<number, string>()
  for (const d of destinos) m.set(d.id, normalizar(`${d.nombre} ${d.direccion} ${d.localidad ?? ''}`))
  for (const p of pedidos) m.set(p.destinoId, `${m.get(p.destinoId) ?? ''} ${normalizar(`${p.nombre} ${p.clienteNombre} ${p.venta ?? ''} ${p.expreso ?? ''} ${p.codigoWms ?? ''}`)}`)
  return m
}

export function filtrar(destinos: DestinoPlan[], f: Filtros, fecha: string, indice: Map<number, string>): DestinoPlan[] {
  const limite = f.recientes ? desdeDiasHabiles(fecha, 3) : null
  const palabras = normalizar(f.texto).split(/\s+/).filter(Boolean)
  const lista = destinos.filter((d) => {
    if (f.noEntregados && !d.noEntregados) return false
    // Lo que no se entregó se ofrece siempre, aunque se haya cargado hace días.
    if (limite && !d.noEntregados && d.cargaMasNueva && diaBA(d.cargaMasNueva) < limite) return false
    const tipo = tipoFiltro(f)
    if (tipo !== 'todos' && !d.tipos.includes(tipo)) return false
    if (d.bultos < f.bultosMin) return false
    if (palabras.length) {
      const texto = indice.get(d.id) ?? ''
      if (!palabras.every((p) => texto.includes(p))) return false
    }
    return true
  })
  const porNombre = (a: DestinoPlan, b: DestinoPlan) => a.nombre.localeCompare(b.nombre, 'es')
  if (f.orden === 'nombre') lista.sort(porNombre)
  else if (f.orden === 'antiguedad') lista.sort((a, b) => (a.cargaMasVieja ?? '9').localeCompare(b.cargaMasVieja ?? '9') || b.bultos - a.bultos)
  else lista.sort((a, b) => b.bultos - a.bultos || porNombre(a, b))
  // Los reintentos (no entregados) arriba de todo.
  return lista.sort((a, b) => Number(b.noEntregados > 0) - Number(a.noEntregados > 0))
}

/** Lo que no entra al mapa (retiros o fuera de zona), con la búsqueda y "últimos 3 días" de la lista. */
export function filtrarFuera(lista: DestinoFueraDelMapa[], f: Pick<Filtros, 'texto' | 'recientes'>, fecha: string, motivo?: FueraDelMapa): DestinoFueraDelMapa[] {
  const limite = f.recientes ? desdeDiasHabiles(fecha, 3) : null
  const palabras = normalizar(f.texto).split(/\s+/).filter(Boolean)
  return lista.filter((x) => {
    if (motivo && x.motivo !== motivo) return false
    if (limite && x.cargaMasNueva && diaBA(x.cargaMasNueva) < limite) return false
    if (palabras.length) {
      const texto = normalizar(
        `${x.destino.nombre} ${x.destino.direccion} ${x.destino.localidad ?? ''} ${x.pedidos.map((p) => `${p.nombre} ${p.clienteNombre} ${p.transportista ?? ''}`).join(' ')}`,
      )
      if (!palabras.every((p) => texto.includes(p))) return false
    }
    return true
  })
}

/**
 * Los filtros que quedaron guardados en el navegador, al volver a entrar: la lista que se mira
 * (retiros o fuera de zona) no se recuerda, se arranca siempre por lo que va al mapa.
 */
export function filtrosAlEntrar(f: Filtros): Filtros {
  return f.vista === 'mapa' ? f : { ...f, vista: 'mapa' }
}

/**
 * La lista que se mira de verdad: retiros o fuera de zona sólo si hay alguno con la fecha de carga
 * elegida (la búsqueda no cuenta: buscar algo que no está no te saca de la lista); si no, lo del mapa.
 */
export function vistaVigente(f: Pick<Filtros, 'vista' | 'recientes'>, fuera: DestinoFueraDelMapa[], fecha: string): Filtros['vista'] {
  if (f.vista === 'mapa') return 'mapa'
  return filtrarFuera(fuera, { texto: '', recientes: f.recientes }, fecha, f.vista).length ? f.vista : 'mapa'
}

/** Días corridos desde la carga más vieja hasta la fecha del plan. */
export function diasEsperando(d: Pick<DestinoPlan, 'cargaMasVieja'>, fecha: string): number | null {
  if (!d.cargaMasVieja) return null
  return Math.max(0, Math.round((Date.parse(`${fecha}T12:00:00Z`) - Date.parse(`${diaBA(d.cargaMasVieja)}T12:00:00Z`)) / 86_400_000))
}

/** ¿Es una fecha aaaa-mm-dd que existe? ("2026-13-45" no: la pantalla cae al día por defecto). */
export function fechaValida(s: string | undefined): s is string {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const f = new Date(Date.UTC(y, m - 1, d, 12))
  return y >= 2000 && y <= 2100 && f.getUTCFullYear() === y && f.getUTCMonth() === m - 1 && f.getUTCDate() === d
}
