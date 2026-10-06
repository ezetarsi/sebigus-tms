/**
 * Evaluación de una jornada: dada la secuencia de paradas de cada vuelta, calcula las ETAs, la
 * espera por ventanas, el tiempo pago, las horas extra (con su redondeo), la productividad y el
 * costo. Es la referencia del modelo de costos: el modo manual la usa para mostrar en vivo cómo
 * queda la ruta y el optimizador la usa (o su versión incremental) para decidir.
 *
 * El tiempo pago va desde la citación hasta que se libera el vehículo:
 *  - finModo 'ultima_entrega': al terminar la última entrega (el regreso al depósito NO se paga;
 *    se informa aparte como `regresoNoPagoMin` y se suma el costo del Uber del operario).
 *  - finModo 'deposito': al volver al depósito.
 * Las vueltas intermedias siempre vuelven al depósito a cargar.
 *
 * Lo que pide una parada (`requiere`) se compara con las habilidades del vehículo con
 * `cumpleRequisitos` (shared/requisitos.ts): 'hidrogrua' = el vehículo la tiene que tener;
 * 'no_semi' = el vehículo NO tiene que ser 'semi'.
 */
import { cumpleRequisitos } from '../requisitos'
import type { AsignacionManual, FranjaTrafico, JornadaOpt, JornadaPlan, Matriz, ParadaOpt, ParadaPlan, ProblemaRuteo, RedondeoExtra, SolucionRuteo, Ventana, VueltaPlan } from './tipos'

export function factorTrafico(trafico: FranjaTrafico[], minuto: number): number {
  const m = ((minuto % 1440) + 1440) % 1440
  for (const f of trafico) if (m >= f.desde && m < f.hasta) return f.factor
  return 1
}

/** Minutos de manejo de i a j saliendo en `minuto` (con el tráfico de esa franja). */
export function manejo(matriz: Matriz, trafico: FranjaTrafico[], i: number, j: number, minuto: number): number {
  if (i === j) return 0
  return (matriz.duracion[i][j] / 60) * factorTrafico(trafico, minuto)
}

/** Minutos de extra que se pagan según la regla. */
export function redondearExtra(extraMin: number, regla: RedondeoExtra): number {
  if (extraMin <= 0) return 0
  if (regla.tipo === 'exacto') return extraMin
  if (extraMin <= regla.toleranciaMin) return 0
  if (regla.tipo === 'hora_arriba') return Math.ceil(extraMin / 60) * 60
  return Math.max(60, Math.round(extraMin / 60) * 60)
}

/** Atención efectiva: si llega antes de la ventana, espera. Devuelve [inicio, fueraDeVentana]. */
export function inicioAtencion(llegada: number, ventanas: ParadaOpt['ventanas']): [number, boolean] {
  if (!ventanas.length) return [llegada, false]
  let mejor: number | null = null
  for (const v of ventanas) {
    if (llegada <= v.hasta) {
      const ini = Math.max(llegada, v.desde)
      if (mejor === null || ini < mejor) mejor = ini
    }
  }
  return mejor === null ? [llegada, true] : [mejor, false]
}

export function evaluarJornada(
  base: Pick<ProblemaRuteo, 'matriz' | 'trafico'>,
  j: JornadaOpt,
  vueltas: ParadaOpt[][],
): JornadaPlan {
  const { matriz, trafico } = base
  const conParadas = vueltas.filter((v) => v.length > 0)
  const avisos: string[] = []
  let t = j.inicio
  let manejoTotal = 0
  let manejoEntregas = 0
  let atencion = 0
  let espera = 0
  let carga = 0
  let metros = 0
  let bultosTotal = 0
  let regresoNoPagoMin = 0
  const vueltasPlan: VueltaPlan[] = []

  conParadas.forEach((paradas, vi) => {
    const numero = vi + 1
    const esUltima = vi === conParadas.length - 1
    const bultos = paradas.reduce((s, p) => s + p.bultos, 0)
    const kg = paradas.reduce((s, p) => s + (p.kg ?? 0), 0)
    bultosTotal += bultos
    const cargaV = j.cargaMin + j.cargaMinPorBulto * bultos
    carga += cargaV
    t += cargaV
    const salida = t
    let nodo = 0
    const planParadas: ParadaPlan[] = []
    paradas.forEach((p, oi) => {
      const mins = manejo(matriz, trafico, nodo, p.nodo, t)
      const mts = nodo === p.nodo ? 0 : matriz.distancia[nodo][p.nodo]
      const llegada = t + mins
      const [ini, fuera] = inicioAtencion(llegada, p.ventanas)
      const esp = ini - llegada
      const sal = ini + p.atencionMin
      manejoTotal += mins
      manejoEntregas += mins
      metros += mts
      espera += esp
      atencion += p.atencionMin
      if (fuera) avisos.push(`Llega fuera del horario de recepción a la parada ${p.id}`)
      if (!cumpleRequisitos(p.requiere, j.habilidades)) avisos.push(`El vehículo no puede ir a la parada ${p.id} (${p.requiere.join(', ')})`)
      planParadas.push({ id: p.id, vuelta: numero, orden: oi + 1, llegada, inicio: ini, salida: sal, esperaMin: esp, manejoMin: mins, metros: mts, fueraDeVentana: fuera })
      t = sal
      nodo = p.nodo
    })
    const vuelve = !esUltima || j.finModo === 'deposito'
    const minsRegreso = manejo(matriz, trafico, nodo, 0, t)
    let regreso: number | null = null
    if (vuelve) {
      manejoTotal += minsRegreso
      metros += matriz.distancia[nodo][0]
      t += minsRegreso
      regreso = t
    } else {
      regresoNoPagoMin = minsRegreso
    }
    const sobrecarga = (j.capacidadBultos != null && bultos > j.capacidadBultos + 1e-9) || (j.capacidadKg != null && kg > j.capacidadKg + 1e-9)
    if (sobrecarga) avisos.push(`La vuelta ${numero} lleva ${Math.round(bultos)} bultos y entran ${j.capacidadBultos ?? '?'}`)
    vueltasPlan.push({ numero, salida, bultos, kg, paradas: planParadas, regreso, sobrecarga })
  })

  if (conParadas.length > j.vueltasMax) avisos.push(`Tiene ${conParadas.length} vueltas y el máximo es ${j.vueltasMax}`)

  const usada = conParadas.length > 0
  const fin = usada ? t : j.inicio
  const pagoMin = fin - j.inicio
  const extraMin = Math.max(0, pagoMin - j.pagasMin)
  const extraPagaMin = redondearExtra(extraMin, j.redondeoExtra)
  if (extraMin > j.extraMaxMin + 1e-6) avisos.push(`Se pasa ${Math.round(extraMin)} min de las horas pagas (máximo ${j.extraMaxMin})`)

  const servicio = usada || j.citada ? j.costoServicio : 0
  const extra = (extraPagaMin / 60) * j.costoHoraExtra
  const km = (metros / 1000) * j.costoKm
  const regresoOperario = usada && j.finModo === 'ultima_entrega' ? j.costoRegresoOperario : 0
  const pagado = Math.max(pagoMin, usada || j.citada ? j.pagasMin : 0)

  return {
    jornadaId: j.id,
    vueltas: vueltasPlan,
    inicio: j.inicio,
    fin,
    regresoNoPagoMin,
    pagoMin,
    extraMin,
    extraPagaMin,
    manejoMin: manejoTotal,
    atencionMin: atencion,
    esperaMin: espera,
    cargaMin: carga,
    metros,
    bultos: bultosTotal,
    paradas: conParadas.reduce((s, v) => s + v.length, 0),
    productividad: pagado > 0 ? (manejoEntregas + atencion) / pagado : 0,
    costo: { servicio, extra, km, regresoOperario, total: servicio + extra + km + regresoOperario },
    avisos,
  }
}

/** Evalúa un plan armado a mano: todas las jornadas, y lo que no está en ninguna queda sin asignar. */
export function evaluarAsignacion(problema: ProblemaRuteo, asignaciones: AsignacionManual[]): SolucionRuteo {
  const t0 = Date.now()
  const porId = new Map(problema.paradas.map((p) => [p.id, p]))
  const usadas = new Set<string>()
  const planes: JornadaPlan[] = []
  for (const j of problema.jornadas) {
    const a = asignaciones.find((x) => x.jornadaId === j.id)
    const vueltas = (a?.vueltas ?? []).map((v) =>
      v
        .map((id) => porId.get(id))
        .filter((p): p is ParadaOpt => !!p && !usadas.has(p.id))
        .map((p) => (usadas.add(p.id), p)),
    )
    planes.push(evaluarJornada(problema, j, vueltas))
  }
  const sinAsignar = problema.paradas.filter((p) => !usadas.has(p.id)).map((p) => ({ id: p.id, motivo: 'Sin asignar' }))
  const costoTotal = planes.reduce((s, p) => s + p.costo.total, 0)
  return {
    jornadas: planes,
    sinAsignar,
    costoTotal,
    objetivo: costoObjetivo(problema, planes, sinAsignar.map((s) => porId.get(s.id)!)),
    iteraciones: 0,
    ms: Date.now() - t0,
  }
}

/** Minutos tarde respecto de la última ventana que todavía servía (0 si no tiene ventanas o llega a tiempo). */
export function minutosTarde(llegada: number, ventanas: Ventana[]): number {
  if (!ventanas.length) return 0
  let hasta = -Infinity
  for (const v of ventanas) {
    if (llegada <= v.hasta) return 0
    if (v.hasta > hasta) hasta = v.hasta
  }
  return llegada - hasta
}

/**
 * Penalidad por una vuelta sobrecargada: la penalidad entera por la vuelta, más el 1 % por cada bulto y
 * cada kg de más (0 si entra). Crece con el exceso: una vuelta que ya viene pasada por lo que fijó el
 * analista no admite más carga "gratis" (el sugerido no le suma paradas libres).
 *
 * El exceso se redondea al miligramo: la suma de kg con decimales da distinto en el último decimal
 * según el orden en que se suma, y la penalidad tiene que ser la misma para la misma carga en
 * cualquier orden (si no, reordenar una vuelta sobrecargada "empeoraba" y se rechazaba).
 */
export function penalidadSobrecarga(penalidad: number, bultos: number, kg: number, capBultos: number, capKg: number): number {
  if (!(bultos > capBultos + 1e-9 || kg > capKg + 1e-9)) return 0
  const exceso = Math.round((Math.max(0, bultos - capBultos) + Math.max(0, kg - capKg)) * 1e6) / 1e6
  return penalidad * (1 + 0.01 * exceso)
}

/** Penalidad por salir más veces que las permitidas: la penalidad entera por cada vuelta de más. */
export function penalidadVueltas(penalidad: number, vueltas: number, vueltasMax: number): number {
  return vueltas > vueltasMax ? penalidad * (vueltas - vueltasMax) : 0
}

/** Penalidad por llegar tarde: como el exceso de horas, 1 % de la penalidad por minuto (mínimo un minuto). */
export function penalidadTarde(penalidad: number, tardeMin: number): number {
  return penalidad * 0.01 * Math.max(1, tardeMin)
}

/**
 * Función objetivo: costo + penalidades + desempates (km y minutos pagos). Penalidades: sin asignar (× prioridad), extra
 * por encima del máximo (1 % por minuto), sobrecarga (por vuelta, más 1 % por bulto o kg de más),
 * vueltas de más (por cada una), llegar fuera de la ventana (1 % por minuto tarde) y mandar un
 * vehículo que no cumple lo que pide la parada. Todas crecen con la violación (ver modelo.ts).
 */
export function costoObjetivo(problema: ProblemaRuteo, planes: JornadaPlan[], sinAsignar: ParadaOpt[]): number {
  const o = problema.objetivo
  const P = o.penalidadSinAsignar
  const porId = new Map(problema.paradas.map((p) => [p.id, p]))
  let total = 0
  const horas: number[] = []
  for (const p of planes) {
    total += p.costo.total + (p.metros / 1000) * o.pesoKm + (p.paradas ? p.pagoMin * (o.pesoMinuto ?? 0) : 0)
    const j = problema.jornadas.find((x) => x.id === p.jornadaId)
    if (j) {
      const exceso = Math.max(0, p.extraMin - j.extraMaxMin)
      total += exceso * P * 0.01
      for (const v of p.vueltas) total += penalidadSobrecarga(P, v.bultos, v.kg, j.capacidadBultos ?? Infinity, j.capacidadKg ?? Infinity)
      total += penalidadVueltas(P, p.vueltas.length, j.vueltasMax)
      for (const v of p.vueltas) {
        for (const pp of v.paradas) {
          const parada = porId.get(pp.id)
          if (!parada) continue
          if (pp.fueraDeVentana) total += penalidadTarde(P, minutosTarde(pp.llegada, parada.ventanas))
          if (!cumpleRequisitos(parada.requiere, j.habilidades)) total += P
        }
      }
    }
    if (p.paradas) horas.push(p.pagoMin)
  }
  for (const s of sinAsignar) total += P * s.prioridad
  if (o.pesoBalance > 0 && horas.length > 1) {
    const media = horas.reduce((a, b) => a + b, 0) / horas.length
    total += o.pesoBalance * Math.sqrt(horas.reduce((a, h) => a + (h - media) ** 2, 0) / horas.length)
  }
  return total
}
