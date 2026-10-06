/**
 * Rastreadores GPS portátiles de Sebigus: lo que comparten el servidor (server/rastreo) y la web (Flota › Rastreadores,
 * Planificar, En vivo).
 *
 * Los camiones son de transportistas que van rotando: Sebigus pone un rastreador 4G por camión (se entrega en el
 * depósito al cargar y vuelve al final del día) y, a lo sumo, un operario con la app del chofer. Las posiciones de un
 * rastreador van a la jornada que lo lleva en ese momento por el mismo camino que las del teléfono (tabla posiciones,
 * con `dispositivo` = 'gps:<id>'), y el seguimiento usa el rastreador como fuente principal y el teléfono para cubrir
 * sus huecos (shared/seguimiento.ts, trazaUnica). Las entregas, los "no pude" y las fotos siguen viniendo de la app.
 */

/** El `dispositivo` de las posiciones de un rastreador ('gps:<id>'); los teléfonos usan el comienzo del hash de su token. */
export const PREFIJO_RASTREADOR = 'gps:'
export const dispositivoRastreador = (id: number) => `${PREFIJO_RASTREADOR}${id}`
export const esRastreador = (dispositivo: string | null | undefined): boolean => !!dispositivo && dispositivo.startsWith(PREFIJO_RASTREADOR)
/** El id del rastreador de un `dispositivo` 'gps:<id>' (null si es un teléfono). */
export const idDeRastreador = (dispositivo: string | null | undefined): number | null => (esRastreador(dispositivo) ? Number(dispositivo!.slice(PREFIJO_RASTREADOR.length)) || null : null)

/** De dónde viene una posición: el rastreador GPS de Sebigus o el teléfono del operario (la app del chofer). */
export type FuenteGps = 'rastreador' | 'telefono'
export const fuenteDe = (dispositivo: string | null | undefined): FuenteGps => (esRastreador(dispositivo) ? 'rastreador' : 'telefono')

/** Por qué llegó un mensaje: Traccar (que recibe los protocolos de los equipos y reenvía) u OsmAnd directo (Traccar Client). */
export type ViaRastreo = 'traccar' | 'osmand'

/** Modelos sugeridos al dar de alta (se puede escribir otro). */
export const MODELOS_RASTREADOR = ['Teltonika TMT250', 'Queclink GL320MG', 'Celular con Traccar Client'] as const

/** Por qué terminó una asignación de un rastreador a una jornada. */
export type MotivoFinAsignacion = 'quitado' | 'cambiado' | 'movido' | 'jornada_terminada' | 'jornada_cancelada' | 'dia_cerrado' | 'baja'

export const TEXTO_FIN_ASIGNACION: Record<MotivoFinAsignacion, string> = {
  quitado: 'Se lo sacaron',
  cambiado: 'Le pusieron otro',
  movido: 'Pasó a otro camión',
  jornada_terminada: 'Terminó la jornada',
  jornada_cancelada: 'El camión salió del plan',
  dia_cerrado: 'Cerró el día',
  baja: 'Se dio de baja',
}

/** Lo que saben Planificar, la hoja de ruta y En vivo del rastreador de una jornada. */
export type RastreadorDeJornada = {
  id: number
  nombre: string
  modelo: string | null
  /** Desde cuándo lo lleva la jornada (ISO) y hasta cuándo, si ya se liberó. */
  desde: string
  hasta: string | null
  /** La última vez que mandó algo, aunque sea sin posición (ISO, hora del servidor). */
  ultimaSenal: string | null
  /** La hora del GPS de su última posición (ISO). */
  ultimaPosicion: string | null
  bateria: number | null
  cargando: boolean | null
  /** En su última posición estaba quieto: manda más espaciado (ahorra batería). */
  quieto: boolean
}

/** Los umbrales del seguimiento que usa el aviso de "no manda nada" (ver AjustesSeguimiento). */
export type UmbralesRastreador = { huecoSeg: number; rastreadorQuietoSeg: number }

/** Lo que se espera de gracia después del intervalo de un rastreador antes de avisar que no manda. */
export const GRACIA_RASTREADOR_MS = 60_000

/**
 * ¿El rastreador de una jornada está callado de más? Andando manda cada ~30 s; quieto, cada varios minutos (ahorra
 * batería): se avisa si no se sabe nada de él en más que eso, con un minuto de gracia. Si no mandó nada desde que se lo
 * asignaron, se cuenta desde la asignación (`nunca`).
 */
export function rastreadorCallado(r: Pick<RastreadorDeJornada, 'desde' | 'hasta' | 'ultimaSenal' | 'quieto'>, ahora: number, u: UmbralesRastreador): { desde: number; minutos: number; nunca: boolean } | null {
  if (r.hasta) return null
  const desde = Date.parse(r.desde)
  const senal = r.ultimaSenal ? Date.parse(r.ultimaSenal) : null
  const nunca = senal == null || senal < desde
  const ultima = nunca ? desde : senal
  const limite = (r.quieto && !nunca ? Math.max(u.huecoSeg, u.rastreadorQuietoSeg) : u.huecoSeg) * 1000 + GRACIA_RASTREADOR_MS
  if (ahora - ultima <= limite) return null
  return { desde: ultima, minutos: (ahora - ultima) / 60_000, nunca }
}

/** Un rastreador como lo muestra Flota › Rastreadores. */
export type RastreadorVista = {
  id: number
  identificador: string
  nombre: string
  modelo: string | null
  activo: boolean
  nota: string | null
  creado: string
  /** Su última posición (hora del GPS). */
  ultima: { ts: string; lat: number; lng: number; velocidad: number | null; precision: number | null } | null
  /** La última vez que mandó algo (hora del servidor). */
  ultimaSenal: string | null
  bateria: number | null
  cargando: boolean | null
  /** Por dónde mandó lo último ('traccar' / 'osmand') y el protocolo del equipo, si se sabe. */
  protocolo: string | null
  /** Metros de su última posición al depósito (null = no se sabe dónde está). */
  metrosDeposito: number | null
  /** La jornada que lo lleva ahora. */
  jornada: { id: number; fecha: string; vehiculo: string; patente: string | null; color: string; estado: string; desde: string } | null
  /** Cuántas veces se asignó. */
  usos: number
}

/** Un equipo que manda datos y no está dado de alta (para darlo de alta con un clic). */
export type EquipoDesconocido = {
  identificador: string
  via: ViaRastreo
  protocolo: string | null
  primero: string
  ultimo: string
  mensajes: number
  lat: number | null
  lng: number | null
}

export type RespuestaRastreadores = {
  rastreadores: RastreadorVista[]
  desconocidos: EquipoDesconocido[]
  /** Si este servidor recibe posiciones (tiene la clave configurada). */
  ingreso: { traccar: boolean; osmand: boolean }
  deposito: { lat: number; lng: number; nombre: string } | null
  /** Radio del depósito del seguimiento (para decir "en el depósito"). */
  radioDepositoM: number
}

/** Una asignación (el registro de qué camión llevó un rastreador y cuándo). */
export type AsignacionVista = {
  id: number
  rastreadorId: number
  rastreador: string
  jornadaId: number
  fecha: string
  vehiculo: string
  color: string
  desde: string
  hasta: string | null
  motivoFin: MotivoFinAsignacion | null
  por: string | null
}

/** "En el depósito" / "A 4,2 km del depósito" / "A 300 m del depósito". */
export function textoDistanciaDeposito(metros: number | null, radioM = 250): string | null {
  if (metros == null) return null
  if (metros <= radioM) return 'En el depósito'
  return metros >= 1000 ? `A ${(metros / 1000).toFixed(1).replace('.', ',')} km del depósito` : `A ${Math.round(metros / 10) * 10} m del depósito`
}
