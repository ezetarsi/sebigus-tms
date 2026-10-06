/**
 * Contrato del optimizador de rutas. TypeScript puro, sin dependencias: lo usan el servidor (para
 * sugerir y para evaluar) y la web (para recalcular en vivo mientras el analista conecta puntos).
 *
 * Unidades: tiempos en MINUTOS desde la medianoche de Buenos Aires (420 = 7:00), duraciones en
 * minutos, distancias en metros, plata en pesos.
 *
 * La matriz se indexa por `nodo`: el 0 es el depósito y cada parada trae el suyo (1..n).
 */

/** Una franja con su factor de tráfico: el tiempo de OSRM (calle libre) se multiplica por `factor`. */
export type FranjaTrafico = {
  /** Minuto del día en que empieza la franja (incluido). */
  desde: number
  /** Minuto del día en que termina (excluido). */
  hasta: number
  factor: number
}

export type Ventana = { desde: number; hasta: number }

/** Cómo se libera el vehículo al final del día. */
export type FinModo = 'ultima_entrega' | 'deposito'

/** Cómo se redondean las horas extra para pagarlas. */
export type RedondeoExtra =
  /** Por minuto, sin redondeo. */
  | { tipo: 'exacto' }
  /** Por hora completa hacia arriba si pasa de `toleranciaMin` (ej. 10 min de gracia). */
  | { tipo: 'hora_arriba'; toleranciaMin: number }
  /** A la hora más cercana, con un mínimo de 1 si hubo extra por encima de la tolerancia. */
  | { tipo: 'hora_cercana'; toleranciaMin: number }

export type JornadaOpt = {
  id: string
  /** Minuto de la citación (llega al depósito y empieza a cobrar). */
  inicio: number
  /** Minutos de carga en el depósito antes de cada vuelta (la primera incluida). */
  cargaMin: number
  /** Minutos extra de carga por bulto (se suma a cargaMin). */
  cargaMinPorBulto: number
  /** Horas pagas en minutos (480 = 8 h). */
  pagasMin: number
  /** Extra máxima permitida en minutos (0 = todo dentro de las horas pagas). */
  extraMaxMin: number
  /** Capacidad por vuelta. undefined = sin límite. */
  capacidadBultos?: number
  capacidadKg?: number
  /** Cantidad máxima de vueltas (1 = sale una sola vez). */
  vueltasMax: number
  finModo: FinModo
  /** Costo del servicio por el día (lo que se paga por las horas pagas). */
  costoServicio: number
  /** Costo de una hora extra (en general el 10 % del servicio). */
  costoHoraExtra: number
  redondeoExtra: RedondeoExtra
  /** Costo estimado de que el operario vuelva por su cuenta (Uber) cuando se libera en la última entrega. */
  costoRegresoOperario: number
  /** Costo por km recorrido (combustible si lo pagamos aparte; 0 si va incluido). */
  costoKm: number
  /** Si la jornada ya está citada, su servicio se paga igual: usarla no agrega costo fijo. */
  citada: boolean
  /**
   * Habilidades del vehículo (ej. 'entra_caba', 'once', 'semi'). Una parada que requiere algo que no
   * tiene, no va; una que pide 'no_semi', no va si el vehículo es 'semi' (ver ParadaOpt.requiere).
   */
  habilidades: string[]
}

export type ParadaOpt = {
  id: string
  /** Índice en la matriz (1..n). */
  nodo: number
  bultos: number
  kg?: number
  /** Minutos de atención en el cliente (estacionar, descargar, firmar). */
  atencionMin: number
  /** Ventanas de recepción; vacío = cualquier hora. */
  ventanas: Ventana[]
  /**
   * Lo que tiene que cumplir el vehículo (shared/requisitos.ts, cumpleRequisitos): 'hidrogrua' = lo
   * tiene que tener; los 'no_*' al revés: 'no_semi' = no puede ir un vehículo con la habilidad 'semi'.
   */
  requiere: string[]
  /** 1 = normal, 2 = importante, 3 = urgente (dejarla afuera cuesta más). */
  prioridad: 1 | 2 | 3
  /** Fijada por el analista a una jornada. */
  fijaJornada?: string
  /** Fijada además a una vuelta (1..n) de esa jornada. */
  fijaVuelta?: number
  /** Orden fijo dentro de la vuelta (las fijadas con orden van en ese orden relativo). */
  fijaOrden?: number
}

export type Matriz = {
  /** Segundos en calle libre (OSRM). duracion[i][j] de nodo i a nodo j. */
  duracion: number[][]
  /** Metros. */
  distancia: number[][]
}

export type ProblemaRuteo = {
  jornadas: JornadaOpt[]
  paradas: ParadaOpt[]
  matriz: Matriz
  trafico: FranjaTrafico[]
  objetivo: {
    /** Costo de dejar una parada sin asignar (por prioridad 1). Enorme por defecto. */
    penalidadSinAsignar: number
    /** Peso de los km como desempate (pesos por km "virtuales"). */
    pesoKm: number
    /** Penaliza el desbalance de horas entre jornadas (0 = no importa). */
    pesoBalance: number
    /**
     * Pesos por minuto pago de cada jornada usada (0 o ausente = no importa). Dentro de las horas pagas la espera
     * no cuesta plata, pero un camión que espera horas una ventana pudiendo hacer otras entregas antes termina más
     * tarde: con esto el sugerido prefiere terminar antes (y esperar menos) cuando da lo mismo en plata.
     */
    pesoMinuto?: number
  }
  /** Corte del ALNS en milisegundos. */
  tiempoLimiteMs: number
  /**
   * Tope de iteraciones del ALNS (opcional; por defecto depende del tamaño). El enfriamiento se mide
   * en iteraciones (nunca con el reloj): con el mismo problema, semilla y tope la respuesta es idéntica
   * en cualquier máquina, siempre que el tope se alcance antes de `tiempoLimiteMs` (si corta el
   * tiempo, manda el tiempo). Si se estima que no entran todas en el límite, enfría en las que
   * entrarían (una cuenta fija por cantidad de paradas, ver alns.ts) y sigue en frío.
   */
  iteracionesMax?: number
  /** Semilla del azar (mismo problema + misma semilla = misma respuesta). */
  semilla: number
}

/** Lo que pasó en una parada según el plan. */
export type ParadaPlan = {
  id: string
  vuelta: number
  orden: number
  llegada: number
  /** Inicio de la atención (llegada + espera por la ventana). */
  inicio: number
  salida: number
  esperaMin: number
  manejoMin: number
  metros: number
  /** Llega fuera de la ventana (sólo pasa en evaluaciones manuales: el optimizador no lo permite). */
  fueraDeVentana: boolean
}

export type VueltaPlan = {
  numero: number
  /** Salida del depósito (terminada la carga). */
  salida: number
  bultos: number
  kg: number
  paradas: ParadaPlan[]
  /** Llegada al depósito al final de la vuelta (si vuelve: todas menos la última con 'ultima_entrega'). */
  regreso: number | null
  sobrecarga: boolean
}

export type JornadaPlan = {
  jornadaId: string
  vueltas: VueltaPlan[]
  inicio: number
  /** Minuto en que se libera el vehículo (fin del tiempo pago). */
  fin: number
  /** Lo que tardaría en volver al depósito después de la última entrega (no se paga con 'ultima_entrega'). */
  regresoNoPagoMin: number
  pagoMin: number
  extraMin: number
  /** Extra que se paga después del redondeo, en minutos. */
  extraPagaMin: number
  manejoMin: number
  atencionMin: number
  esperaMin: number
  cargaMin: number
  metros: number
  bultos: number
  paradas: number
  /** (manejo hacia entregas + atención) / tiempo pago. */
  productividad: number
  costo: {
    servicio: number
    extra: number
    km: number
    regresoOperario: number
    total: number
  }
  /** Violaciones (sólo en evaluaciones manuales): sobrecarga, ventana, extra por encima del máximo. */
  avisos: string[]
}

export type SolucionRuteo = {
  jornadas: JornadaPlan[]
  sinAsignar: { id: string; motivo: string }[]
  costoTotal: number
  /** Valor de la función objetivo (costo + penalidades + desempates). */
  objetivo: number
  iteraciones: number
  ms: number
}

/** Una secuencia armada a mano (o devuelta por el optimizador) para evaluar. */
export type AsignacionManual = {
  jornadaId: string
  /** Una lista de paradas por vuelta, en orden. */
  vueltas: string[][]
}
