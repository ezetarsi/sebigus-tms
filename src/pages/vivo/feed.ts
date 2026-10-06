/**
 * El feed de alertas y eventos de En vivo. No se va acumulando: se ARMA cada vez con lo que se sabe,
 * así una recarga (o ir a otro día y volver) muestra lo mismo, nada se repite y lo que dejó de valer
 * se va.
 *  - Lo que detectó el GPS en el día (los hitos de cada jornada): las llegadas y salidas son eventos;
 *    los desvíos, paradas no planificadas, excesos de velocidad, cortes de señal, GPS apagado, app
 *    cerrada y entregas fuera de secuencia son alertas con su nivel, que "siguen" mientras el hito no
 *    terminó. Si el servidor borra un hito (llegaron los puntos de un corte y no pasó), se va.
 *  - Lo que no pudo entregar (las paradas no entregadas, con el motivo) y lo que se entregó sin la foto
 *    del remito firmado (con el motivo).
 *  - Las alertas activas de cada camión (el estado de cada 20 s y el SSE al instante): una fila por
 *    alerta (jornada y tipo) que se actualiza en el lugar, aunque cambie el número ("Va 46 min…",
 *    "45"…) o el nivel. Si hay un hito que es esa misma alerta (el desvío que sigue), es esa fila.
 *    Resuelta, queda unos minutos apagada y se va: no quedan alertas viejas que ya no aplican (y si
 *    es un hito que ya terminó, el corte que volvió o el desvío, es la fila de ese hito: no una más).
 */
import { textoMotivo, textoSinFoto, type AlertaVivo, type DetalleJornada, type JornadaVivo, type NivelAlerta, type TipoAlerta } from '@shared/chofer'

export type Aviso = {
  clave: string
  jornadaId: number
  nivel: NivelAlerta
  texto: string
  ts: string
  /** La alerta sigue pasando (true) o ya terminó (false). Los avisos puntuales no tienen. */
  activa?: boolean
  /** 'alerta' | 'hito' (lo que detectó el GPS: llegadas, salidas…). */
  clase: 'alerta' | 'hito'
}

/** Una alerta de un camión como se la conoce acá (del estado o del SSE). */
export type AlertaViva = {
  clave: string
  jornadaId: number
  tipo: string
  nivel: NivelAlerta
  texto: string
  /** Desde cuándo pasa (ISO): ubica la fila en el feed (siempre en el mismo lugar). */
  desde: string
  /** Cuándo se supo (hora del servidor, ms): lo que llegó por el SSE después de armado un estado, ese estado no lo sabe. */
  recibida: number
  /** Cuándo se resolvió (ms), o null si sigue. */
  resuelta: number | null
}

export type AlertasVivas = Map<string, AlertaViva>

/** Una alerta resuelta queda en el feed (apagada) este rato y se va. */
export const GRACIA_RESUELTA_MS = 3 * 60_000
const MAX = 200
/** Una alerta y un hito del mismo tipo que empiezan con esta diferencia son lo mismo (la alerta cuenta desde el último dato; el hito, desde el primero que llegó tarde). */
const MARGEN_MISMO_MS = 90_000

/** Lo que trae el estado del día: las alertas que están, al día; las que ya no, resueltas (y, pasado un rato, afuera). */
export function conAlertasDelEstado(vivas: AlertasVivas, jornadas: JornadaVivo[], ahoraServidor: string | null, ahora = Date.now()): AlertasVivas {
  const corte = ahoraServidor ? Date.parse(ahoraServidor) : ahora
  const m = new Map(vivas)
  let cambio = false
  const enEstado = new Set<string>()
  for (const j of jornadas)
    for (const a of j.alertas) {
      enEstado.add(a.clave)
      const ya = m.get(a.clave)
      const desde = a.desde ?? (ya?.resuelta == null ? ya?.desde : null) ?? ahoraServidor ?? new Date(ahora).toISOString()
      if (ya && ya.resuelta == null && ya.nivel === a.nivel && ya.texto === a.texto && ya.desde === desde) continue
      m.set(a.clave, { clave: a.clave, jornadaId: a.jornadaId, tipo: a.tipo, nivel: a.nivel, texto: a.texto, desde, recibida: corte, resuelta: null })
      cambio = true
    }
  for (const [k, x] of m) {
    if (enEstado.has(k)) continue
    if (x.resuelta == null) {
      // Llegó por el SSE después de que el servidor armó este estado: todavía no la sabe.
      if (x.recibida > corte) continue
      m.set(k, { ...x, resuelta: corte })
      cambio = true
    } else if (ahora - x.resuelta > GRACIA_RESUELTA_MS) {
      m.delete(k)
      cambio = true
    }
  }
  return cambio ? m : vivas
}

/** Una alerta que llegó por el SSE (nueva o que se agravó): la misma fila, al día. Sin clave (un aviso suelto), no es una alerta que siga. */
export function conAlertaDelEvento(vivas: AlertasVivas, jornadaId: number, a: { nivel: NivelAlerta; texto: string; ts: string; clave?: string | null; tipo?: string; desde?: string | null }): AlertasVivas {
  if (!a.clave) return vivas
  const ya = vivas.get(a.clave)
  const desde = a.desde ?? (ya?.resuelta == null ? ya?.desde : null) ?? a.ts
  return new Map(vivas).set(a.clave, { clave: a.clave, jornadaId, tipo: a.tipo ?? ya?.tipo ?? a.clave.split(':')[1] ?? '', nivel: a.nivel, texto: a.texto, desde, recibida: Date.parse(a.ts), resuelta: null })
}

/**
 * Una alerta que llegó por el SSE, también en la tarjeta de su camión: la tarjeta la muestra junto con
 * el aviso emergente y el feed, sin esperar al estado de cada 20 s (que después la deja al día o la saca).
 */
export function conAlertaEnJornada(j: JornadaVivo, a: { nivel: NivelAlerta; texto: string; clave?: string | null; tipo?: string; desde?: string | null }): JornadaVivo {
  if (!a.clave) return j
  const nueva: AlertaVivo = { clave: a.clave, jornadaId: j.id, tipo: (a.tipo ?? a.clave.split(':')[1] ?? '') as TipoAlerta, nivel: a.nivel, texto: a.texto, desde: a.desde ?? null }
  const ya = j.alertas.some((x) => x.clave === a.clave)
  return { ...j, alertas: ya ? j.alertas.map((x) => (x.clave === a.clave ? nueva : x)) : [...j.alertas, nueva] }
}

// ───────────────────────────── Lo que detectó el GPS ─────────────────────────────

type Hito = DetalleJornada['hitos'][number]

/** Los hitos que son una alerta (con su nivel) y no un evento. */
const HITO_ALERTA = new Set(['parada_no_planificada', 'desvio', 'exceso_velocidad', 'fuera_de_secuencia', 'sin_senal', 'gps_apagado', 'app_cerrada'])
/** Las llegadas y salidas (eventos). */
const HITO_EVENTO = new Set(['llegada_deposito', 'salida_deposito', 'regreso_deposito', 'llegada_parada', 'salida_parada'])
/** La alerta de un camión que es "lo mismo" que un hito abierto (el desvío que sigue es el hito del desvío). */
const HITO_DE_ALERTA: Record<string, string> = {
  parada_no_planificada: 'parada_no_planificada',
  detenido: 'parada_no_planificada',
  desvio: 'desvio',
  exceso_velocidad: 'exceso_velocidad',
  sin_senal: 'sin_senal',
  gps_apagado: 'gps_apagado',
  app_cerrada: 'app_cerrada',
}

const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
function minutos(m: number | null): string {
  if (m == null) return ''
  const r = Math.max(1, Math.round(m))
  if (r < 60) return `${r} min`
  return r % 60 ? `${Math.floor(r / 60)} h ${r % 60} min` : `${r / 60} h`
}
const metros = (m: number | null) => (m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(m)} m`)

/** Texto y nivel de un hito. */
export function textoHito(h: Hito, parada: string | null | undefined): { texto: string; nivel: NivelAlerta } {
  const d = h.datos
  const min = num(d.minutos)
  switch (h.tipo) {
    case 'llegada_deposito': {
      const tarde = d.sinDato ? null : num(d.puntualidadMin)
      return { texto: `Llegó al depósito${tarde != null && tarde > 5 ? ` · ${minutos(tarde)} tarde a la citación` : ''}`, nivel: 'info' }
    }
    case 'salida_deposito': {
      const carga = num(d.cargaMin)
      return { texto: `Salió del depósito${carga != null ? ` · cargó ${minutos(carga)}` : ''}${(h.vuelta ?? 1) > 1 ? ` (vuelta ${h.vuelta})` : ''}`, nivel: 'info' }
    }
    case 'regreso_deposito':
      return { texto: 'Volvió al depósito', nivel: 'info' }
    case 'llegada_parada':
      return { texto: `Llegó a ${parada ?? 'una parada'}`, nivel: 'info' }
    case 'salida_parada':
      return { texto: `Salió de ${parada ?? 'una parada'}`, nivel: 'info' }
    case 'parada_no_planificada':
      return { texto: `Parada no planificada${min != null ? ` · ${minutos(min)}` : ''}${d.posible === 'almuerzo' ? ' (¿almuerzo?)' : ''}`, nivel: (min ?? 0) >= 15 ? 'atencion' : 'info' }
    case 'desvio':
      return { texto: `Se desvió de la ruta planificada${num(d.metrosMax) != null ? ` · a ${metros(num(d.metrosMax))}` : ''}${min != null ? ` durante ${minutos(min)}` : ''}`, nivel: 'atencion' }
    case 'exceso_velocidad': {
      const kmh = num(d.maxKmh)
      return { texto: `Exceso de velocidad${kmh != null ? `: ${kmh} km/h` : ''}${num(d.segundos) != null ? ` durante ${d.segundos} s` : ''}`, nivel: (kmh ?? 0) > 110 ? 'grave' : 'atencion' }
    }
    case 'sin_senal':
      if (d.recuperado) return { texto: `Estuvo sin señal: llegaron ${num(d.puntos) ?? 'varios'} puntos juntos`, nivel: 'info' }
      return { texto: `Sin señal${min != null && h.hasta ? ` · ${minutos(min)}` : ''}`, nivel: (min ?? 0) > 30 ? 'grave' : 'atencion' }
    case 'gps_apagado':
      return { texto: `GPS apagado${min != null && h.hasta ? ` · ${minutos(min)}` : ''}`, nivel: (min ?? 0) > 30 ? 'grave' : 'atencion' }
    case 'app_cerrada':
      return { texto: `App cerrada o celular apagado${min != null && h.hasta ? ` · ${minutos(min)}` : ''}`, nivel: (min ?? 0) > 30 ? 'grave' : 'atencion' }
    case 'fuera_de_secuencia':
      return { texto: `Entregó fuera de secuencia: ${parada ?? (typeof d.nombre === 'string' ? d.nombre : 'una parada')}`, nivel: 'info' }
    default:
      return { texto: h.tipo, nivel: 'info' }
  }
}

/** El feed del día: lo que detectó el GPS, lo que no se pudo entregar y las alertas de cada camión, lo más nuevo arriba. */
export function armarFeed(detalles: Iterable<DetalleJornada>, vivas: AlertasVivas): Aviso[] {
  const filas: Aviso[] = []
  const unidas = new Set<string>()
  const vigentes = [...vivas.values()].filter((a) => a.resuelta == null)
  for (const d of detalles) {
    const nombre = (id: number | null) => (id != null ? d.paradas.find((p) => p.id === id)?.nombre : null)
    const suyas = vigentes.filter((a) => a.jornadaId === d.id)
    for (const h of d.hitos) {
      const esAlerta = HITO_ALERTA.has(h.tipo)
      if (!esAlerta && !HITO_EVENTO.has(h.tipo)) continue
      const { texto, nivel } = textoHito(h, nombre(h.paradaId))
      if (!esAlerta) {
        filas.push({ clave: `hito:${d.id}:${h.clave}`, jornadaId: d.id, nivel, texto, ts: h.ts, clase: 'hito' })
        continue
      }
      // El hito que sigue y la alerta del camión que dice lo mismo son una sola fila (con el texto de la alerta, que va al día).
      const sigue = h.hasta == null && h.tipo !== 'fuera_de_secuencia' && !h.datos.recuperado
      const viva = sigue ? suyas.find((a) => HITO_DE_ALERTA[a.tipo] === h.tipo && !unidas.has(a.clave)) : undefined
      if (viva) unidas.add(viva.clave)
      filas.push({ clave: `hito:${d.id}:${h.clave}`, jornadaId: d.id, nivel: viva?.nivel ?? nivel, texto: viva?.texto ?? texto, ts: h.ts, activa: sigue || !!viva, clase: 'alerta' })
    }
    // Lo de fuera de secuencia ya está, parada por parada.
    if (d.hitos.some((h) => h.tipo === 'fuera_de_secuencia')) for (const a of suyas) if (a.tipo === 'fuera_de_secuencia') unidas.add(a.clave)
    // Una alerta que ya terminó (o que el estado todavía no soltó) y es un hito del mismo tipo en el
    // mismo momento (el corte que ya volvió, el desvío que ya terminó) es la fila de ese hito: no queda
    // otra "resuelta" al lado (y después de recargar se ve lo mismo).
    for (const a of vivas.values()) {
      if (a.jornadaId !== d.id || unidas.has(a.clave) || !HITO_DE_ALERTA[a.tipo]) continue
      const t = Date.parse(a.desde)
      const esa = d.hitos.some((h) => h.tipo === HITO_DE_ALERTA[a.tipo] && Date.parse(h.ts) - MARGEN_MISMO_MS <= t && t <= (h.hasta ? Date.parse(h.hasta) : Infinity) + MARGEN_MISMO_MS)
      if (esa) unidas.add(a.clave)
    }
    for (const p of d.paradas) {
      const ts = p.salidaReal ?? p.llegadaReal
      if (!ts) continue
      if (p.estado === 'no_entregada') {
        filas.push({ clave: `noentrega:${d.id}:${p.id}`, jornadaId: d.id, nivel: 'info', texto: `No pudo entregar en ${p.nombre}${p.motivo ? `: ${textoMotivo(p.motivo)}` : ''}`, ts, clase: 'alerta' })
      } else if (p.sinFoto && (p.estado === 'entregada' || p.estado === 'parcial')) {
        // La prueba de la entrega no está: logística lo tiene que ver (para reclamos y para facturar).
        filas.push({ clave: `sinfoto:${d.id}:${p.id}`, jornadaId: d.id, nivel: 'atencion', texto: `Entregó en ${p.nombre} sin foto del remito: ${textoSinFoto(p.sinFoto)}`, ts, clase: 'alerta' })
      }
    }
  }
  for (const a of vivas.values()) {
    if (unidas.has(a.clave)) continue
    filas.push({ clave: `alerta:${a.clave}`, jornadaId: a.jornadaId, nivel: a.nivel, texto: a.texto, ts: a.desde, activa: a.resuelta == null, clase: 'alerta' })
  }
  return filas.sort((x, y) => Date.parse(y.ts) - Date.parse(x.ts) || x.clave.localeCompare(y.clave)).slice(0, MAX)
}

/** "Sólo alertas": primero las que siguen pasando, después las demás; las más nuevas arriba. */
export function soloAlertas(feed: Aviso[]): Aviso[] {
  const alertas = feed.filter((a) => a.clase === 'alerta')
  return [...alertas.filter((a) => a.activa), ...alertas.filter((a) => !a.activa)]
}
