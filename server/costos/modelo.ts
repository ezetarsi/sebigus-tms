/**
 * El modelo de costos de una jornada YA HECHA (o planificada): qué se pagó, qué hizo y cuánto se
 * ahorró. Funciones puras (sin base): las usan la importación de Odoo, la API y los tests.
 *
 * La regla de la jornada (horas pagas, extra y su redondeo) es la de shared/optimizador/evaluar.ts:
 * acá no se duplica, se usa `redondearExtra` y el `JornadaPlan` que calcula `evaluarJornada`.
 */
import { redondearExtra } from '../../shared/optimizador/evaluar'
import type { FinModo, JornadaPlan, RedondeoExtra } from '../../shared/optimizador/tipos'
import { deHoraOdoo, instanteBA } from '../../shared/tiempo'
import {
  AREAS,
  lunesDe,
  sumarDias,
  type Agrupacion,
  type Area,
  type AvisoDato,
  type DatosCitacionOdoo,
  type FilaCosto,
  type Fuente,
  type Grupo,
  type NivelAviso,
  type PuntoSerie,
  type RegresoJornada,
  type Totales,
} from '../../shared/costos'

/** Odoo pone 14:00 como hora de llegada por defecto (tms.citation.hour_arrival). */
export const LLEGADA_POR_DEFECTO_ODOO = 14

/** Más de esto de extra en un día no puede ser (es un error de carga). */
const EXTRA_IMPOSIBLE_MIN = 12 * 60

export type ExtraCitacion = {
  inicioMin: number
  /** Fin según la hora de llegada (null = no se cargó o es la de por defecto). */
  finMin: number | null
  /** Tiempo pago (citación → llegada). null = no se sabe. */
  pagoMin: number | null
  /** Extra trabajada que tomamos para pagar y medir. */
  extraMin: number
  /** La extra que sale de la hora de llegada (para comparar con la cargada). */
  extraLlegadaMin: number | null
  /** La extra cargada en Odoo no puede ser (ej. 36 h): se usa la de la hora de llegada. */
  absurda: boolean
}

/** Extra de una citación de Odoo: la cargada, salvo que sea imposible (entonces la de la hora de llegada). */
export function extraDeCitacion(o: Pick<DatosCitacionOdoo, 'horaCitacion' | 'horaLlegada' | 'horasExtra' | 'llegadaPorDefecto'>, pagasMin: number): ExtraCitacion {
  const inicioMin = deHoraOdoo(o.horaCitacion) ?? 420
  let finMin = o.llegadaPorDefecto ? null : deHoraOdoo(o.horaLlegada)
  if (finMin != null && finMin <= inicioMin) finMin = null
  const extraLlegadaMin = finMin != null ? Math.max(0, finMin - inicioMin - pagasMin) : null
  const cargada = o.horasExtra != null && o.horasExtra > 0 ? Math.round(o.horasExtra * 60) : o.horasExtra === 0 ? 0 : null
  const absurda = cargada != null && (cargada > EXTRA_IMPOSIBLE_MIN || (extraLlegadaMin != null && cargada > extraLlegadaMin + 120))
  const extraMin = absurda ? (extraLlegadaMin ?? 0) : (cargada ?? extraLlegadaMin ?? 0)
  const pagoMin = finMin != null ? finMin - inicioMin : cargada != null && !absurda && cargada > 0 ? pagasMin + cargada : null
  return { inicioMin, finMin, pagoMin, extraMin, extraLlegadaMin, absurda }
}

// ───────────────────────────── Una jornada ─────────────────────────────

/** Lo que hace falta de una jornada para calcular sus costos (sale de la base, ver consultas.ts). */
export type EntradaFila = {
  id: number
  fecha: string
  origen: 'tms' | 'odoo'
  estado: string
  citacion: string | null
  area: Area
  vehiculo: { id: number; nombre: string; patente: string | null; esRetiro: boolean }
  transportista: { id: number; nombre: string } | null
  color: string
  inicioMin: number
  pagasMin: number
  finModo: FinModo
  costoServicio: number
  costoHoraExtra: number
  redondeo: RedondeoExtra
  costoRegresoOperario: number
  costoRealServicio: number | null
  costoRealExtra: number | null
  peajes: number
  /** Minuto del fin real (desde la medianoche de la fecha de la jornada). */
  finRealMin: number | null
  plan: JornadaPlan | null
  odoo: DatosCitacionOdoo | null
  volumen: { bultos: number; bultosDemandados: number; paradas: number; remitos: number; vueltas: number; importe: number | null; remitosConImporte: number }
  gastos: { peaje: number; uber: number; combustible: number; otros: number; cantidad: number }
  /** Lo que el analista cargó a mano (jornadas.manuales: 'fin', 'costoRealExtra'…): manda sobre lo de Odoo. */
  manuales?: readonly string[]
}

const avisoEstimado = (codigo: string, texto: string): AvisoDato => ({ nivel: 'estimado', codigo, texto })
const pesos = (n: number) => `$ ${Math.round(n).toLocaleString('es-AR')}`

/** Minutos de regreso de la última vuelta de un plan que vuelve al depósito. */
function regresoDelPlan(p: JornadaPlan): number | null {
  const ultima = p.vueltas[p.vueltas.length - 1]
  if (!ultima || ultima.regreso == null || !ultima.paradas.length) return null
  return Math.max(0, ultima.regreso - ultima.paradas[ultima.paradas.length - 1].salida)
}

export function filaCosto(e: EntradaFila): FilaCosto {
  const avisos: AvisoDato[] = [...(e.odoo?.avisos ?? [])]
  const valorHora = (servicio: number) => (e.pagasMin > 0 ? servicio / (e.pagasMin / 60) : 0)
  const extraPesos = (min: number) => (min / 60) * e.costoHoraExtra

  let finMin: number | null = null
  let finFuente: Fuente = 'sin_dato'
  let pagoMin: number | null = null
  let extraMin = 0
  let extraPagaMin = 0
  let servicio: number
  let servicioFuente: Fuente
  let extra: number
  let extraFuente: Fuente
  let regresoOperario = 0
  let kmPlan = 0
  /** El fin no es el de la citación de Odoo: lo cargó el analista (o lo marcó el chofer). */
  let finDelTms = false
  /** La extra estimada sale de una hora de fin real (no de lo que dijo Odoo de la extra). */
  let extraDeLaHoraDeFin = false

  if (e.origen === 'odoo') {
    const x = extraDeCitacion(e.odoo ?? { horaCitacion: e.inicioMin / 60, horaLlegada: null, horasExtra: null, llegadaPorDefecto: true }, e.pagasMin)
    finMin = x.finMin
    finFuente = x.finMin != null ? 'real' : 'sin_dato'
    pagoMin = x.pagoMin
    extraMin = x.extraMin
    // Odoo no tenía la hora de llegada (o el analista la corrigió) y el analista la cargó en el TMS.
    if ((finMin == null || e.manuales?.includes('fin')) && e.finRealMin != null && e.finRealMin > x.inicioMin) {
      finMin = e.finRealMin
      finFuente = 'real'
      pagoMin = finMin - x.inicioMin
      if (!e.odoo?.horasExtra || e.manuales?.includes('fin')) extraMin = Math.max(0, pagoMin - e.pagasMin)
      finDelTms = true
      extraDeLaHoraDeFin = true
    }
    extraPagaMin = redondearExtra(extraMin, e.redondeo)
    servicio = e.costoRealServicio ?? 0
    servicioFuente = e.costoRealServicio != null ? 'real' : 'sin_dato'
    if (e.costoRealExtra != null) {
      extra = e.costoRealExtra
      extraFuente = 'real'
      // Las horas de extra pagadas son las que dice la plata (a veces se paga 1 h por 10 min).
      if (e.costoHoraExtra > 0 && extra > 0) extraPagaMin = Math.max(60, Math.round(extra / e.costoHoraExtra) * 60)
    } else if (extraPagaMin > 0) {
      // La regla es un % del servicio: sin el servicio no hay con qué estimarla ("sin dato", no $0).
      extra = extraPesos(extraPagaMin)
      extraFuente = e.costoHoraExtra > 0 ? 'estimado' : 'sin_dato'
    } else {
      extra = 0
      extraFuente = 'real'
    }
    // Volvía al depósito, pero si se cargó un Uber del operario, se pagó.
    regresoOperario = e.gastos.uber
  } else {
    const p = e.plan
    servicio = e.costoRealServicio ?? p?.costo.servicio ?? e.costoServicio
    servicioFuente = e.costoRealServicio != null ? 'real' : 'plan'
    if (e.finRealMin != null) {
      finMin = e.finRealMin
      finFuente = 'real'
      // La que puso la importación con la hora de llegada de la citación sigue siendo la de Odoo.
      const importado = e.odoo?.finImportado ? Math.round((Date.parse(e.odoo.finImportado) - instanteBA(e.fecha, 0).getTime()) / 60_000) : null
      finDelTms = importado !== e.finRealMin
    } else if (p && p.paradas > 0) {
      finMin = p.fin
      finFuente = 'plan'
    }
    pagoMin = finMin != null ? finMin - e.inicioMin : null
    extraMin = pagoMin != null ? Math.max(0, pagoMin - e.pagasMin) : 0
    extraPagaMin = redondearExtra(extraMin, e.redondeo)
    if (e.costoRealExtra != null) {
      extra = e.costoRealExtra
      extraFuente = 'real'
      // Las horas de extra pagadas son las que dice la plata (como en las citaciones de Odoo).
      if (e.costoHoraExtra > 0 && extra > 0) extraPagaMin = Math.max(60, Math.round(extra / e.costoHoraExtra) * 60)
    } else if (finFuente === 'real') {
      extra = extraPesos(extraPagaMin)
      extraFuente = extraPagaMin > 0 ? 'estimado' : 'real'
      extraDeLaHoraDeFin = true
    } else {
      extra = p ? p.costo.extra : 0
      extraFuente = 'plan'
    }
    if (e.gastos.uber > 0) regresoOperario = e.gastos.uber
    else if (e.finModo === 'ultima_entrega' && (p?.paradas ?? 0) > 0) regresoOperario = p?.costo.regresoOperario ?? e.costoRegresoOperario
    if (p && e.gastos.combustible === 0) kmPlan = p.costo.km
  }

  const otros = e.gastos.otros + e.gastos.combustible + kmPlan
  // Los peajes de la jornada (los de la citación de Odoo o los que cargó el analista a mano) y los gastos de
  // peaje (los que cargan el chofer y el analista, uno por uno) pueden ser los mismos: una citación de Odoo con
  // sus peajes a la que además se le cargaron los gastos. No se suman: se toma el mayor y, si no coinciden, se
  // avisa. (El chofer sólo carga gastos, y los peajes que el TMS escribe en la citación al cerrarla no vuelven a
  // la jornada al leer Odoo: si el analista borra un gasto de peaje, deja de contar.)
  const peajes = Math.max(e.peajes, e.gastos.peaje)
  if (e.peajes > 0 && e.gastos.peaje > 0 && Math.abs(e.peajes - e.gastos.peaje) > 1) {
    avisos.push({
      nivel: 'info',
      codigo: 'peajes_distintos',
      texto: `Los peajes de la jornada (${pesos(e.peajes)}) y los gastos de peaje cargados (${pesos(e.gastos.peaje)}) no coinciden: se toma el mayor (no se suman, suelen ser los mismos).`,
    })
  }
  const total = servicio + extra + peajes + otros + regresoOperario

  // Los avisos de la importación de Odoo, al día con lo que se cargó después en el TMS (la hora de fin, lo pagado de
  // verdad): se rehacen en cada lectura, así la tabla, el filtro y la planilla dicen lo mismo que los números.
  const vigentes = avisosAlDia(avisos, {
    finReal: finFuente === 'real',
    finDelTms,
    servicioReal: servicioFuente === 'real',
    extraFuente,
    extraDelAnalista: e.costoRealExtra != null && (e.manuales?.includes('costoRealExtra') || e.costoRealExtra !== (e.odoo?.importeExtra ?? null)),
    estimada:
      extraFuente === 'estimado'
        ? avisoEstimado(
            extraDeLaHoraDeFin ? 'extra_de_horas' : 'extra_estimada',
            `${extraDeLaHoraDeFin ? 'La extra sale de la hora real de fin' : 'Odoo no tiene el importe de la extra: se estima'} con la regla (${horasTexto(extraPagaMin)} × ${pctTexto(e.costoHoraExtra, servicio || e.costoServicio)} del servicio = ${pesos(extra)})${extraDeLaHoraDeFin ? ': falta cargar el importe pagado' : ''}.`,
          )
        : null,
  })

  // ── El regreso al depósito (lo que se pagó o lo que ya no se paga) y la plata en juego.
  let regreso: RegresoJornada | null = null
  let regresoSinDato: string | null = null
  if (e.vehiculo.esRetiro) regresoSinDato = 'Es un retiro: no reparte.'
  else if (e.origen === 'odoo') {
    const r = e.odoo?.regreso
    if (r && 'medioMin' in r) regreso = { min: r.medioMin, fuente: 'estimado', pagado: true, rango: [r.minMin, r.maxMin] }
    else regresoSinDato = r && 'sinDato' in r ? r.sinDato : 'Todavía no se estimó (falta ubicar las paradas en el mapa).'
  } else if (e.plan && e.plan.paradas > 0) {
    if (e.finModo === 'ultima_entrega') regreso = { min: e.plan.regresoNoPagoMin, fuente: 'plan', pagado: false }
    else {
      const r = regresoDelPlan(e.plan)
      if (r != null) regreso = { min: r, fuente: 'plan', pagado: true }
      else regresoSinDato = 'El plan no tiene el regreso.'
    }
  } else regresoSinDato = 'La jornada no tiene plan.'

  const ahorro = { valorRegreso: 0, extra: 0, uber: 0, neto: 0, potencial: true }
  if (regreso) {
    ahorro.valorRegreso = (regreso.min / 60) * valorHora(servicio)
    if (regreso.pagado) {
      // Lo que se hubiera ahorrado si se liberaba en la última entrega.
      ahorro.extra = extraPesos(extraPagaMin - redondearExtra(Math.max(0, extraMin - regreso.min), e.redondeo))
      ahorro.uber = e.costoRegresoOperario
      ahorro.potencial = true
    } else {
      // Lo que ya no se pagó: la extra que hubiera generado volver al depósito.
      ahorro.extra = extraPesos(redondearExtra(extraMin + regreso.min, e.redondeo) - extraPagaMin)
      ahorro.uber = regresoOperario
      ahorro.potencial = false
    }
    ahorro.neto = ahorro.extra - ahorro.uber
  }

  const plan = e.plan && e.plan.paradas > 0
    ? {
        finMin: e.plan.fin,
        pagoMin: e.plan.pagoMin,
        extraPagaMin: e.plan.extraPagaMin,
        costo: e.plan.costo.total,
        bultos: e.plan.bultos,
        paradas: e.plan.paradas,
        productividad: e.plan.productividad,
      }
    : null
  // % logístico: el costo de la jornada se reparte por remito y cuenta sólo la parte de los que tienen lo
  // facturado (en las de Odoo hay renglones sin remito vinculado y remitos que no trae la lectura).
  const { importe, remitos, remitosConImporte } = e.volumen
  const costoFacturado = importe != null && importe > 0 && remitos > 0 ? (total * Math.min(remitosConImporte, remitos)) / remitos : null

  const desvio = plan && (finFuente === 'real' || servicioFuente === 'real' || extraFuente === 'real')
    ? { finMin: finFuente === 'real' && finMin != null ? finMin - plan.finMin : null, costo: total - plan.costo }
    : null

  return {
    id: e.id,
    fecha: e.fecha,
    origen: e.origen,
    estado: e.estado,
    citacion: e.citacion,
    area: e.area,
    vehiculoId: e.vehiculo.id,
    vehiculo: e.vehiculo.nombre,
    patente: e.vehiculo.patente,
    color: e.color,
    esRetiro: e.vehiculo.esRetiro,
    transportistaId: e.transportista?.id ?? null,
    transportista: e.transportista?.nombre ?? 'Sin transportista',
    inicioMin: e.inicioMin,
    finMin,
    finFuente,
    pagasMin: e.pagasMin,
    pagoMin,
    extraMin,
    extraPagaMin,
    servicio,
    servicioFuente,
    extra,
    extraFuente,
    peajes,
    otros,
    regresoOperario,
    total,
    bultos: e.volumen.bultos,
    bultosDemandados: e.volumen.bultosDemandados,
    paradas: e.volumen.paradas,
    remitos: e.volumen.remitos,
    vueltas: e.volumen.vueltas,
    importe: e.volumen.importe,
    remitosConImporte: e.volumen.remitosConImporte,
    costoFacturado,
    pctLogistico: costoFacturado != null && e.volumen.importe ? costoFacturado / e.volumen.importe : null,
    productividad: e.origen === 'tms' && e.plan && e.plan.paradas > 0 ? e.plan.productividad : null,
    regreso,
    regresoSinDato,
    ahorro,
    plan,
    desvio,
    avisos: vigentes,
  }
}

const horasTexto = (min: number) => `${(Math.round((min / 60) * 100) / 100).toLocaleString('es-AR')} h`
const pctTexto = (horaExtra: number, servicio: number) => (servicio > 0 ? `${(Math.round((horaExtra / servicio) * 1000) / 10).toLocaleString('es-AR')} %` : 'el %')

/** Avisos sobre la hora de llegada de la citación: dejan de valer si la hora de fin la cargó el TMS. */
const DE_LA_LLEGADA_DE_ODOO = ['llegada_antes', 'extra_sin_horas']
/** Avisos que comparan el importe de la extra de Odoo con la regla: dejan de valer si lo pagado o el fin vienen del TMS. */
const DEL_IMPORTE_EXTRA_DE_ODOO = ['extra_importe_distinto', 'extra_sin_horas', 'extra_tolerancia']

/**
 * Los avisos de una jornada con lo que se sabe hoy. Los de la importación se calcularon con lo que decía Odoo; si
 * después se cargó la hora de fin o lo que se pagó de verdad, los que ya no son ciertos se van ("Llegada a las
 * 14:00…" con el fin cargado, "Estimado…" con la extra real) y el estimado se dice con la cuenta de ahora.
 */
export function avisosAlDia(
  avisos: AvisoDato[],
  c: { finReal: boolean; finDelTms: boolean; servicioReal: boolean; extraFuente: Fuente; extraDelAnalista: boolean; estimada: AvisoDato | null },
): AvisoDato[] {
  const fuera = new Set<string>(['extra_estimada', 'extra_de_horas'])
  if (c.finReal) fuera.add('llegada_por_defecto')
  if (c.finDelTms) for (const k of DE_LA_LLEGADA_DE_ODOO) fuera.add(k)
  if (c.servicioReal) fuera.add('sin_servicio')
  if (c.extraDelAnalista || c.finDelTms) for (const k of DEL_IMPORTE_EXTRA_DE_ODOO) fuera.add(k)
  const quedan = avisos.filter((a) => !fuera.has(a.codigo))
  // El estimado de la extra, uno solo y con la cuenta de ahora (si sigue siendo estimada).
  return c.estimada ? [...quedan, c.estimada] : quedan
}

// ───────────────────────────── Totales y grupos ─────────────────────────────

const dividir = (a: number, b: number): number | null => (b > 0 ? a / b : null)

export function totalizar(filas: FilaCosto[]): Totales {
  const t: Totales = {
    jornadas: filas.length,
    dias: new Set(filas.map((f) => f.fecha)).size,
    vehiculos: new Set(filas.map((f) => f.vehiculoId)).size,
    servicio: 0,
    extra: 0,
    extraEstimada: 0,
    peajes: 0,
    otros: 0,
    regresoOperario: 0,
    total: 0,
    horasPagasMin: 0,
    extraMin: 0,
    extraPagaMin: 0,
    jornadasConExtra: 0,
    jornadasConFin: 0,
    bultos: 0,
    bultosDemandados: 0,
    paradas: 0,
    remitos: 0,
    importe: null,
    remitosConImporte: 0,
    costoPorBulto: null,
    costoPorParada: null,
    costoPorRemito: null,
    pctLogistico: null,
    pctExtra: null,
    bultosPorHora: null,
    paradasPorHora: null,
    productividadPlan: null,
    regreso: { pagadoMin: 0, pagadoValor: 0, extraEvitable: 0, jornadasPagadas: 0, ahorradoMin: 0, ahorradoValor: 0, extraEvitada: 0, uber: 0, jornadasAhorro: 0, sinDato: 0 },
    avisos: { dudoso: 0, estimado: 0, info: 0 },
  }
  let costoConImporte = 0
  let importe = 0
  let prodPeso = 0
  let prodSuma = 0
  for (const f of filas) {
    t.servicio += f.servicio
    t.extra += f.extra
    if (f.extraFuente === 'estimado') t.extraEstimada += f.extra
    t.peajes += f.peajes
    t.otros += f.otros
    t.regresoOperario += f.regresoOperario
    t.total += f.total
    t.horasPagasMin += f.pagasMin + f.extraPagaMin
    t.extraMin += f.extraMin
    t.extraPagaMin += f.extraPagaMin
    if (f.extraPagaMin > 0) t.jornadasConExtra++
    if (f.finMin != null) t.jornadasConFin++
    t.bultos += f.bultos
    t.bultosDemandados += f.bultosDemandados
    t.paradas += f.paradas
    t.remitos += f.remitos
    if (f.importe != null && f.importe > 0 && f.costoFacturado != null) {
      importe += f.importe
      costoConImporte += f.costoFacturado
      t.remitosConImporte += f.remitosConImporte
    }
    if (f.productividad != null && f.plan) {
      prodSuma += f.productividad * f.plan.pagoMin
      prodPeso += f.plan.pagoMin
    }
    const r = t.regreso
    if (f.regreso?.pagado) {
      r.pagadoMin += f.regreso.min
      r.pagadoValor += f.ahorro.valorRegreso
      r.extraEvitable += f.ahorro.extra
      r.jornadasPagadas++
    } else if (f.regreso) {
      r.ahorradoMin += f.regreso.min
      r.ahorradoValor += f.ahorro.valorRegreso
      r.extraEvitada += f.ahorro.extra
      r.uber += f.ahorro.uber
      r.jornadasAhorro++
    } else if (!f.esRetiro) r.sinDato++
    for (const nivel of ['dudoso', 'estimado', 'info'] as NivelAviso[]) if (f.avisos.some((a) => a.nivel === nivel)) t.avisos[nivel]++
  }
  t.importe = importe > 0 ? importe : null
  t.costoPorBulto = dividir(t.total, t.bultos)
  t.costoPorParada = dividir(t.total, t.paradas)
  t.costoPorRemito = dividir(t.total, t.remitos)
  t.pctLogistico = importe > 0 ? costoConImporte / importe : null
  t.pctExtra = dividir(t.extra, t.total)
  t.bultosPorHora = dividir(t.bultos, t.horasPagasMin / 60)
  t.paradasPorHora = dividir(t.paradas, t.horasPagasMin / 60)
  t.productividadPlan = dividir(prodSuma, prodPeso)
  return t
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

function ddmm(fecha: string): string {
  const [, m, d] = fecha.split('-')
  return `${Number(d)}/${Number(m)}`
}

export function claveGrupo(f: FilaCosto, por: Agrupacion): { clave: string; nombre: string; color?: string; desde?: string; hasta?: string } {
  switch (por) {
    case 'dia':
      return { clave: f.fecha, nombre: f.fecha, desde: f.fecha, hasta: f.fecha }
    case 'semana': {
      const l = lunesDe(f.fecha)
      return { clave: l, nombre: `Semana del ${ddmm(l)}`, desde: l, hasta: sumarDias(l, 6) }
    }
    case 'mes': {
      const [y, m] = f.fecha.split('-').map(Number)
      const desde = `${y}-${String(m).padStart(2, '0')}-01`
      const hasta = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
      const nombre = `${MESES[m - 1][0].toUpperCase()}${MESES[m - 1].slice(1)} ${y}`
      return { clave: desde.slice(0, 7), nombre, desde, hasta }
    }
    case 'transportista':
      return { clave: String(f.transportistaId ?? 0), nombre: f.transportista }
    case 'vehiculo':
      return { clave: String(f.vehiculoId), nombre: f.patente ? `${f.vehiculo} · ${f.patente}` : f.vehiculo, color: f.color }
    case 'area':
      return { clave: f.area, nombre: AREAS[f.area] }
  }
}

export function agrupar(filas: FilaCosto[], por: Agrupacion): Grupo[] {
  const m = new Map<string, { info: ReturnType<typeof claveGrupo>; filas: FilaCosto[] }>()
  for (const f of filas) {
    const info = claveGrupo(f, por)
    const g = m.get(info.clave) ?? { info, filas: [] }
    g.filas.push(f)
    m.set(info.clave, g)
  }
  const grupos = [...m.values()].map(({ info, filas: fs }) => ({ ...totalizar(fs), ...info }))
  if (por === 'dia' || por === 'semana' || por === 'mes') grupos.sort((a, b) => a.clave.localeCompare(b.clave))
  else grupos.sort((a, b) => b.total - a.total)
  return grupos
}

/** El período más largo que se puede pedir (la curva tiene un punto por día). */
export const DIAS_MAX_SERIE = 1100

/**
 * Un punto por día del rango (los días sin jornadas van en cero: el eje del tiempo no saltea días). El
 * rango lo limita la API (DIAS_MAX_SERIE): acá no se recorta a escondidas.
 */
export function serieDiaria(filas: FilaCosto[], desde: string, hasta: string): PuntoSerie[] {
  const porDia = new Map<string, FilaCosto[]>()
  for (const f of filas) porDia.set(f.fecha, [...(porDia.get(f.fecha) ?? []), f])
  const serie: PuntoSerie[] = []
  const suma = (fs: FilaCosto[], k: (f: FilaCosto) => number) => fs.reduce((s, f) => s + k(f), 0)
  for (let d = desde, n = 0; d <= hasta && n < DIAS_MAX_SERIE; d = sumarDias(d, 1), n++) {
    const fs = porDia.get(d) ?? []
    serie.push({
      fecha: d,
      total: suma(fs, (f) => f.total),
      servicio: suma(fs, (f) => f.servicio),
      extra: suma(fs, (f) => f.extra),
      otros: suma(fs, (f) => f.peajes + f.otros + f.regresoOperario),
      bultos: suma(fs, (f) => f.bultos),
      paradas: suma(fs, (f) => f.paradas),
      jornadas: fs.length,
    })
  }
  return serie
}
