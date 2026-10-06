/**
 * Filtros de En vivo (transportista, estado, zona, con alertas, atrasados, jornadas puntuales y el
 * buscador) y las capas del mapa que se prenden y apagan. Se recuerdan en el navegador, pero lo que
 * es del momento (el estado, con alertas, atrasados, las jornadas elegidas y el buscador) vale sólo
 * el día en que se eligió: al otro día, o pasada la medianoche con la pantalla abierta, arranca sin
 * eso. El transportista y la zona se recuerdan de un día para el otro, y si hoy no tienen camiones
 * no se aplican: la pantalla no queda vacía a la mañana.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { JornadaVivo } from '@shared/chofer'
import type { EstadoSeguimiento } from '@shared/seguimiento'

export type GrupoEstado = 'sin_iniciar' | 'cargando' | 'en_ruta' | 'en_cliente' | 'detenido' | 'sin_senal' | 'termino'

export const GRUPOS: { id: GrupoEstado; texto: string; color: string }[] = [
  { id: 'cargando', texto: 'Cargando', color: '#00a8e2' },
  { id: 'en_ruta', texto: 'En ruta', color: '#41ab34' },
  { id: 'en_cliente', texto: 'En cliente', color: '#f08a01' },
  { id: 'detenido', texto: 'Detenido', color: '#eab308' },
  { id: 'sin_senal', texto: 'Sin señal', color: '#ef4444' },
  { id: 'sin_iniciar', texto: 'Sin iniciar', color: '#737688' },
  { id: 'termino', texto: 'Terminó', color: '#8a8193' },
]

export const colorGrupo = (g: GrupoEstado) => GRUPOS.find((x) => x.id === g)!.color

export function grupoDe(j: JornadaVivo): GrupoEstado {
  if (j.estado === 'terminada') return 'termino'
  const e = j.seguimiento?.estado
  if (!e || e === 'sin_datos') return j.estado === 'confirmada' ? 'sin_iniciar' : j.ultimaPosicion ? 'en_ruta' : 'sin_iniciar'
  return grupoDeEstado(e)
}

/** El grupo de un estado del seguimiento (también el de una hora pasada, al repetir el día). */
export function grupoDeEstado(e: EstadoSeguimiento): GrupoEstado {
  if (e === 'sin_datos') return 'sin_iniciar'
  if (e === 'en_deposito') return 'cargando'
  if (e === 'manejando') return 'en_ruta'
  if (e === 'en_cliente') return 'en_cliente'
  if (e === 'detenido') return 'detenido'
  if (e === 'terminada') return 'termino'
  return 'sin_senal'
}

export type Filtros = {
  texto: string
  transportistas: string[]
  estados: GrupoEstado[]
  zona: string | null
  conAlertas: boolean
  atrasados: boolean
  /** Sólo estas jornadas (vacío = todas). */
  jornadas: number[]
}

export const SIN_FILTROS: Filtros = { texto: '', transportistas: [], estados: [], zona: null, conAlertas: false, atrasados: false, jornadas: [] }

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')

/**
 * Las jornadas que pasan los filtros. `grupo`: el estado de cada una con el que se filtra (el de ahora,
 * o al repetir el día, el de la hora que se repite).
 */
export function filtrar(js: JornadaVivo[], f: Filtros, grupo: (j: JornadaVivo) => GrupoEstado = grupoDe): JornadaVivo[] {
  const q = norm(f.texto.trim())
  return js.filter((j) => {
    if (f.jornadas.length && !f.jornadas.includes(j.id)) return false
    if (f.transportistas.length && !f.transportistas.includes(j.transportista ?? '—')) return false
    if (f.estados.length && !f.estados.includes(grupo(j))) return false
    if (f.zona && j.zona !== f.zona) return false
    if (f.conAlertas && !j.alertas.length) return false
    if (f.atrasados && !((j.atrasoMin ?? 0) > 20 && j.estado !== 'terminada')) return false
    if (q) {
      const texto = norm([j.vehiculo, j.patente, j.chofer, j.transportista, j.codigo, j.zona, j.proximaVivo?.nombre, j.actual?.nombre].filter(Boolean).join(' '))
      if (!q.split(/\s+/).every((p) => texto.includes(p))) return false
    }
    return true
  })
}

/**
 * Los filtros que valen para las jornadas del día: lo que hoy no existe (una jornada de otro día, un
 * transportista o una zona sin camiones) no se aplica. Sin jornadas cargadas, quedan como están.
 */
export function sanearFiltros(f: Filtros, js: JornadaVivo[]): Filtros {
  if (!js.length) return f
  const ids = new Set(js.map((j) => j.id))
  const trans = new Set(js.map((j) => j.transportista ?? '—'))
  const zonas = new Set(js.map((j) => j.zona).filter(Boolean))
  const jornadas = f.jornadas.filter((id) => ids.has(id))
  const transportistas = f.transportistas.filter((t) => trans.has(t))
  const zona = f.zona && zonas.has(f.zona) ? f.zona : null
  if (jornadas.length === f.jornadas.length && transportistas.length === f.transportistas.length && zona === f.zona) return f
  return { ...f, jornadas, transportistas, zona }
}

export const hayFiltros = (f: Filtros) => !!(f.texto || f.transportistas.length || f.estados.length || f.zona || f.conAlertas || f.atrasados || f.jornadas.length)

export type Capas = { rutaViva: boolean; rastro: boolean; plan: boolean; paradas: boolean; alertas: boolean; chips: boolean }

export const CAPAS: { id: keyof Capas; texto: string }[] = [
  { id: 'rutaViva', texto: 'A dónde va (por las calles)' },
  { id: 'rastro', texto: 'Lo recorrido (GPS)' },
  { id: 'plan', texto: 'Ruta planificada' },
  { id: 'paradas', texto: 'Paradas' },
  { id: 'alertas', texto: 'Alertas en el mapa' },
  { id: 'chips', texto: 'Temporizador de cada camión' },
]

/** Lo guardado en el navegador sobre los valores iniciales. */
export function leerGuardado<T extends object>(texto: string | null, inicial: T): T {
  try {
    return { ...inicial, ...(JSON.parse(texto ?? '{}') as Partial<T>) }
  } catch {
    return inicial
  }
}

function usePersistido<T extends object>(clave: string, inicial: T): [T, (cambios: Partial<T>) => void, () => void] {
  const [v, setV] = useState<T>(() => {
    try {
      return leerGuardado(localStorage.getItem(clave), inicial)
    } catch {
      return inicial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(clave, JSON.stringify(v))
    } catch {
      /* sin almacenamiento */
    }
  }, [clave, v])
  const cambiar = useCallback((c: Partial<T>) => setV((x) => ({ ...x, ...c })), [])
  const limpiar = useCallback(() => setV(inicial), [inicial])
  return [v, cambiar, limpiar]
}

/**
 * Los filtros sin lo que vale sólo el día en que se eligió (el estado, con alertas, atrasados, las
 * jornadas, la búsqueda): "Terminó" elegido a la tarde dejaría vacía la pantalla de control a la mañana.
 * Quedan el transportista y la zona, que son de quien mira.
 */
export function sinLoDelDia(f: Filtros): Filtros {
  return { ...SIN_FILTROS, transportistas: f.transportistas, zona: f.zona }
}

/** Los filtros elegidos y el día (real, en Buenos Aires) en que se eligieron. */
export type FiltrosDelDia = { dia: string; f: Filtros }

/** Los que valen hoy: si se eligieron otro día, sin lo que era de ese día. */
export const filtrosDeHoy = (v: FiltrosDelDia, hoy: string): Filtros => (v.dia === hoy ? v.f : sinLoDelDia(v.f))

/** Lo guardado en el navegador (lo que no tiene la forma esperada no se usa). Sin el día, se toma como de otro día. */
export function leerFiltros(texto: string | null, hoy: string): FiltrosDelDia {
  let g: Record<string, unknown> | null = null
  try {
    g = JSON.parse(texto ?? 'null') as Record<string, unknown> | null
  } catch {
    /* guardado roto */
  }
  if (!g || typeof g !== 'object') return { dia: hoy, f: SIN_FILTROS }
  const textos = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const f: Filtros = {
    texto: typeof g.texto === 'string' ? g.texto : '',
    transportistas: textos(g.transportistas),
    estados: textos(g.estados).filter((e): e is GrupoEstado => GRUPOS.some((x) => x.id === e)),
    zona: typeof g.zona === 'string' ? g.zona : null,
    conAlertas: g.conAlertas === true,
    atrasados: g.atrasados === true,
    jornadas: Array.isArray(g.jornadas) ? g.jornadas.filter((x): x is number => Number.isInteger(x)) : [],
  }
  return { dia: hoy, f: filtrosDeHoy({ dia: typeof g.dia === 'string' ? g.dia : '', f }, hoy) }
}

/** Lo que se guarda en el navegador: los filtros con el día en que se eligieron. */
export const guardarFiltros = (v: FiltrosDelDia) => JSON.stringify({ ...v.f, dia: v.dia })

const CLAVE_FILTROS = 'tms:vivo:filtros'

/** `hoy`: el día real (`useHoy`). Al pasar la medianoche, lo que era del día anterior deja de aplicarse. */
export function useFiltros(hoy: string): [Filtros, (cambios: Partial<Filtros>) => void, () => void] {
  const [v, setV] = useState<FiltrosDelDia>(() => {
    try {
      return leerFiltros(localStorage.getItem(CLAVE_FILTROS), hoy)
    } catch {
      return { dia: hoy, f: SIN_FILTROS }
    }
  })
  const f = useMemo(() => filtrosDeHoy(v, hoy), [v, hoy])
  useEffect(() => {
    try {
      localStorage.setItem(CLAVE_FILTROS, guardarFiltros(v))
    } catch {
      /* sin almacenamiento */
    }
  }, [v])
  const cambiar = useCallback((c: Partial<Filtros>) => setV((x) => ({ dia: hoy, f: { ...filtrosDeHoy(x, hoy), ...c } })), [hoy])
  const limpiar = useCallback(() => setV({ dia: hoy, f: SIN_FILTROS }), [hoy])
  return [f, cambiar, limpiar]
}

const CAPAS_INICIALES: Capas = { rutaViva: true, rastro: true, plan: true, paradas: true, alertas: true, chips: true }
export const useCapas = () => usePersistido<Capas>('tms:vivo:capas', CAPAS_INICIALES)
