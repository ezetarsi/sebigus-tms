/**
 * Filtros de En vivo (transportista, estado, zona, con alertas, atrasados, jornadas puntuales y el
 * buscador) y las capas del mapa que se prenden y apagan. Se recuerdan en el navegador, salvo las
 * jornadas elegidas (son de un solo día). Un transportista o una zona recordados que hoy no tienen
 * camiones no se aplican: la pantalla no queda vacía al otro día.
 */
import { useCallback, useEffect, useState } from 'react'
import type { JornadaVivo } from '@shared/chofer'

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

export function filtrar(js: JornadaVivo[], f: Filtros): JornadaVivo[] {
  const q = norm(f.texto.trim())
  return js.filter((j) => {
    if (f.jornadas.length && !f.jornadas.includes(j.id)) return false
    if (f.transportistas.length && !f.transportistas.includes(j.transportista ?? '—')) return false
    if (f.estados.length && !f.estados.includes(grupoDe(j))) return false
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

/** Lo que se guarda en el navegador: sin las claves que no tienen que pasar de un día al otro. */
export function paraGuardar<T extends object>(v: T, sinGuardar: readonly (keyof T)[] = []): Partial<T> {
  const copia: Partial<T> = { ...v }
  for (const k of sinGuardar) delete copia[k]
  return copia
}

/** Lo guardado en el navegador sobre los valores iniciales (sin lo que no se guarda, por si quedó de antes). */
export function leerGuardado<T extends object>(texto: string | null, inicial: T, sinGuardar: readonly (keyof T)[] = []): T {
  try {
    return { ...inicial, ...paraGuardar(JSON.parse(texto ?? '{}') as T, sinGuardar) }
  } catch {
    return inicial
  }
}

function usePersistido<T extends object>(clave: string, inicial: T, sinGuardar: readonly (keyof T)[] = []): [T, (cambios: Partial<T>) => void, () => void] {
  const [v, setV] = useState<T>(() => {
    try {
      return leerGuardado(localStorage.getItem(clave), inicial, sinGuardar)
    } catch {
      return inicial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(clave, JSON.stringify(paraGuardar(v, sinGuardar)))
    } catch {
      /* sin almacenamiento */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave, v])
  const cambiar = useCallback((c: Partial<T>) => setV((x) => ({ ...x, ...c })), [])
  const limpiar = useCallback(() => setV(inicial), [inicial])
  return [v, cambiar, limpiar]
}

/** Las jornadas elegidas no se guardan: son ids de un solo día. */
const FILTROS_DEL_DIA: (keyof Filtros)[] = ['jornadas']
export const useFiltros = () => usePersistido<Filtros>('tms:vivo:filtros', SIN_FILTROS, FILTROS_DEL_DIA)

const CAPAS_INICIALES: Capas = { rutaViva: true, rastro: true, plan: true, paradas: true, alertas: true, chips: true }
export const useCapas = () => usePersistido<Capas>('tms:vivo:capas', CAPAS_INICIALES)
