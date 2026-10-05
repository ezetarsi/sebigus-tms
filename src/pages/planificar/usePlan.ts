/**
 * El estado de la pantalla Planificar para una fecha: el plan del servidor, la matriz, el dibujo por
 * calle, la asignación con deshacer/rehacer, el guardado automático (con control de versión) y lo
 * que llega en vivo (otro analista, el geocodificador, Odoo).
 *
 * La asignación es la verdad de la pantalla; el servidor la recibe completa (PUT) un rato después
 * de cada cambio. Los números se recalculan en el navegador con evaluarJornada (misma cuenta que el
 * servidor) en cada cambio.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { JornadaPlan } from '@shared/optimizador/tipos'
import { asignacionDeParadas, claveVuelta, contextoEvaluacion, evaluarAsignacionDia, resumir, vuelveAlDeposito } from '@shared/planes/armar'
import type { GeometriaVuelta, MatrizPlan, PlanDia, Propuesta, RespuestaAsignacion, ResumenPlan } from '@shared/planes/tipos'
import { api, ErrorApi } from '@/lib/api'
import { ID_PESTANA, useVivo } from '@/lib/vivo'
import { iguales, limpia, ubicaciones, type Asig, type Ubicacion } from './modelo'

export type EstadoGuardado = 'guardado' | 'pendiente' | 'guardando' | 'error' | 'conflicto'

type Historia = { pasado: Asig[]; presente: Asig; futuro: Asig[] }

const ESPERA_GUARDADO_MS = 700
const MAX_HISTORIA = 150

/** Pedido a la API con la pestaña (para que el servidor no nos rebote nuestro propio cambio). */
export function pedir<T>(ruta: string, metodo: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET', body?: unknown): Promise<T> {
  return api<T>(ruta, { method: metodo, body: metodo === 'GET' ? undefined : (body ?? {}), headers: { 'X-Pestana': ID_PESTANA } })
}

/** Deja la asignación alineada con las jornadas del plan (agrega las nuevas, saca las que no están). */
function alinear(a: Asig, jornadas: { id: number }[]): Asig {
  return jornadas.map((j) => a.find((x) => x.jornadaId === j.id) ?? { jornadaId: j.id, vueltas: [] })
}

export function usePlan(fecha: string) {
  const [dia, setDia] = useState<PlanDia | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [matriz, setMatriz] = useState<MatrizPlan | null>(null)
  const [geoms, setGeoms] = useState<Map<string, [number, number][]>>(() => new Map())
  const [hist, setHist] = useState<Historia>({ pasado: [], presente: [], futuro: [] })
  const [guardado, setGuardado] = useState<EstadoGuardado>('guardado')
  const [propuesta, setPropuesta] = useState<Propuesta | null>(null)
  const [conflicto, setConflicto] = useState<{ version: number | null; por?: string } | null>(null)

  const version = useRef(0)
  const ultimoGuardado = useRef<Asig>([])
  const presente = useRef<Asig>([])
  presente.current = hist.presente
  const diaRef = useRef<PlanDia | null>(null)
  diaRef.current = dia
  const matrizRef = useRef<MatrizPlan | null>(null)
  matrizRef.current = matriz
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const enVuelo = useRef<Promise<void> | null>(null)
  const vivo = useRef(true)

  const sucio = useCallback(() => !iguales(presente.current, ultimoGuardado.current), [])

  // ── Carga
  const cargarMatriz = useCallback(async () => {
    try {
      const m = await pedir<MatrizPlan>(`/api/planes/${fecha}/matriz`)
      if (vivo.current) setMatriz(m)
    } catch (e) {
      toast.error(`No pude calcular los tiempos de viaje: ${(e as Error).message}`)
    }
  }, [fecha])

  const cargarGeometria = useCallback(async () => {
    try {
      const gs = await pedir<GeometriaVuelta[]>(`/api/planes/${fecha}/geometria`)
      if (!vivo.current || !gs.length) return
      setGeoms((prev) => {
        let cambio = false
        const m = new Map(prev)
        for (const g of gs)
          if (!m.has(g.clave)) {
            m.set(g.clave, g.coords)
            cambio = true
          }
        return cambio ? m : prev
      })
    } catch {
      /* el dibujo por calle es un lujo: sin él, líneas rectas */
    }
  }, [fecha])

  /** Pone lo que vino del servidor. Si la asignación del servidor es la misma que la de pantalla, se conserva el historial. */
  const aplicarServidor = useCallback((d: PlanDia, forzar = false) => {
    setDia(d)
    version.current = d.plan.version
    const delServidor = asignacionDeParadas(d.jornadas, d.paradas)
    ultimoGuardado.current = limpia(delServidor)
    setHist((h) => {
      const alineada = alinear(h.presente, d.jornadas)
      if (!forzar && iguales(alineada, delServidor)) {
        return { pasado: h.pasado.map((x) => alinear(x, d.jornadas)), presente: alineada, futuro: h.futuro.map((x) => alinear(x, d.jornadas)) }
      }
      return { pasado: [], presente: delServidor, futuro: [] }
    })
    setGuardado('guardado')
  }, [])

  const cargar = useCallback(
    async (forzar = true) => {
      try {
        const d = await pedir<PlanDia>(`/api/planes/${fecha}`)
        if (!vivo.current) return
        aplicarServidor(d, forzar)
        setError(null)
        return d
      } catch (e) {
        if (vivo.current) setError((e as Error).message)
      }
    },
    [fecha, aplicarServidor],
  )

  /** Datos nuevos (destinos, remitos) sin tocar la asignación de pantalla. */
  const refrescar = useCallback(async () => {
    try {
      const d = await pedir<PlanDia>(`/api/planes/${fecha}`)
      if (!vivo.current) return
      if (d.plan.version !== version.current && !sucio()) {
        aplicarServidor(d, true)
      } else {
        setDia((prev) => (prev ? { ...d, plan: { ...d.plan, version: version.current }, paradas: prev.paradas } : d))
      }
      return d
    } catch {
      /* se reintenta con el próximo aviso */
    }
  }, [fecha, aplicarServidor, sucio])

  useEffect(() => {
    vivo.current = true
    void cargar().then(() => {
      void cargarMatriz()
      void cargarGeometria()
    })
    return () => {
      vivo.current = false
    }
  }, [cargar, cargarMatriz, cargarGeometria])

  // ── Guardado automático
  const guardar = useCallback(async (): Promise<void> => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    if (enVuelo.current) await enVuelo.current
    if (diaRef.current?.plan.estado !== 'borrador') return
    const asig = limpia(presente.current)
    if (iguales(asig, ultimoGuardado.current)) {
      setGuardado((g) => (g === 'conflicto' ? g : 'guardado'))
      return
    }
    setGuardado('guardando')
    const tarea = (async () => {
      try {
        const r = await pedir<RespuestaAsignacion>(`/api/planes/${fecha}/asignacion`, 'PUT', { version: version.current, jornadas: asig })
        version.current = r.version
        ultimoGuardado.current = asig
        setDia((d) => (d ? { ...d, plan: { ...d.plan, version: r.version }, paradas: r.paradas } : d))
        if (r.descartados.length) toast.warning(`${r.descartados.length} destino(s) ya no se pueden planificar (entregados, anulados o sin punto): los saqué.`)
        setGuardado(iguales(limpia(presente.current), asig) ? 'guardado' : 'pendiente')
      } catch (e) {
        if (e instanceof ErrorApi && e.status === 409) {
          const v = (e.detalle as { version?: number } | undefined)?.version ?? null
          setConflicto((c) => ({ version: v, por: c?.por }))
          setGuardado('conflicto')
        } else {
          setGuardado('error')
          toast.error(`No pude guardar: ${(e as Error).message}. Reintento en unos segundos.`)
          timer.current = setTimeout(() => void guardar(), 5000)
        }
      }
    })()
    enVuelo.current = tarea
    await tarea
    enVuelo.current = null
    if (!iguales(limpia(presente.current), ultimoGuardado.current) && vivo.current) {
      setGuardado((g) => {
        if (g === 'pendiente' && !timer.current) timer.current = setTimeout(() => void guardar(), ESPERA_GUARDADO_MS)
        return g
      })
    }
  }, [fecha])

  const programar = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    setGuardado((g) => (g === 'conflicto' ? g : 'pendiente'))
    timer.current = setTimeout(() => void guardar(), ESPERA_GUARDADO_MS)
  }, [guardar])

  /** Guarda ya lo pendiente (antes de sugerir, confirmar, cambiar de camión…). Falla si hay conflicto. */
  const guardarYa = useCallback(async () => {
    await guardar()
    if (sucio() && diaRef.current?.plan.estado === 'borrador') throw new Error('Hay cambios sin guardar: resolvé el aviso de arriba primero.')
  }, [guardar, sucio])

  // Al irse (otra fecha, otra sección, cerrar la pestaña) se manda lo pendiente.
  useEffect(() => {
    const alSalir = (e: BeforeUnloadEvent) => {
      if (!sucio()) return
      void fetch(`/api/planes/${fecha}/asignacion`, {
        method: 'PUT',
        keepalive: true,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Pestana': ID_PESTANA },
        body: JSON.stringify({ version: version.current, jornadas: limpia(presente.current) }),
      })
      e.preventDefault()
    }
    window.addEventListener('beforeunload', alSalir)
    return () => {
      window.removeEventListener('beforeunload', alSalir)
      if (timer.current) clearTimeout(timer.current)
      if (sucio() && diaRef.current?.plan.estado === 'borrador') {
        void pedir(`/api/planes/${fecha}/asignacion`, 'PUT', { version: version.current, jornadas: limpia(presente.current) }).catch(() => {})
      }
    }
  }, [fecha, sucio])

  // ── Cambios de la asignación (con historial)
  const cambiar = useCallback(
    (fn: (a: Asig) => Asig) => {
      if (diaRef.current?.plan.estado !== 'borrador') return
      setHist((h) => {
        const nuevo = fn(h.presente)
        if (nuevo === h.presente || JSON.stringify(nuevo) === JSON.stringify(h.presente)) return h
        return { pasado: [...h.pasado.slice(-MAX_HISTORIA), h.presente], presente: nuevo, futuro: [] }
      })
      programar()
    },
    [programar],
  )

  const deshacer = useCallback(() => {
    if (diaRef.current?.plan.estado !== 'borrador') return
    setHist((h) => (h.pasado.length ? { pasado: h.pasado.slice(0, -1), presente: h.pasado[h.pasado.length - 1], futuro: [h.presente, ...h.futuro] } : h))
    programar()
  }, [programar])

  const rehacer = useCallback(() => {
    if (diaRef.current?.plan.estado !== 'borrador') return
    setHist((h) => (h.futuro.length ? { pasado: [...h.pasado, h.presente], presente: h.futuro[0], futuro: h.futuro.slice(1) } : h))
    programar()
  }, [programar])

  // ── Conflicto: traer lo del otro o pisar con lo mío
  const resolverConflicto = useCallback(
    async (como: 'suyo' | 'mio') => {
      setConflicto(null)
      if (como === 'suyo') {
        await cargar(true)
        void cargarMatriz()
        return
      }
      const d = await pedir<PlanDia>(`/api/planes/${fecha}`)
      setDia({ ...d, paradas: diaRef.current?.paradas ?? d.paradas })
      version.current = d.plan.version
      setHist((h) => ({ ...h, presente: alinear(h.presente, d.jornadas) }))
      setGuardado('pendiente')
      setTimeout(() => void guardar(), 0)
    },
    [cargar, cargarMatriz, fecha, guardar],
  )

  // ── En vivo
  const refrescoPendiente = useRef<ReturnType<typeof setTimeout> | null>(null)
  useVivo([`plan:${fecha}`, 'pedidos'], (e) => {
    if (e.canal === `plan:${fecha}`) {
      if (e.tipo === 'plan-geometria') void cargarGeometria()
      if (e.origen === ID_PESTANA) return
      const datos = e.datos as { version?: number; por?: string }
      if (e.tipo === 'plan-actualizado' && (datos.version ?? 0) > version.current) {
        if (sucio() || guardado === 'guardando') {
          setConflicto({ version: datos.version ?? null, por: datos.por })
        } else {
          void cargar(true).then(() => void cargarMatriz())
          toast.info(`${datos.por ?? 'Otro analista'} actualizó el plan.`)
        }
      }
      if (e.tipo === 'plan-optimizando') toast.info(`${datos.por ?? 'Otro analista'} está pidiendo un sugerido…`)
      return
    }
    // Odoo o el geocodificador: datos nuevos. Se agrupan los avisos.
    if (refrescoPendiente.current) clearTimeout(refrescoPendiente.current)
    refrescoPendiente.current = setTimeout(() => {
      void refrescar().then((d) => {
        if (!d) return
        const m = matrizRef.current
        const conPunto = d.destinos.filter((x) => x.lat != null).map((x) => x.id)
        if (!m || conPunto.some((id) => !m.nodos.includes(id)) || e.tipo === 'destino-editado') void cargarMatriz()
      })
    }, 1200)
  })

  // ── Lo que se muestra: la propuesta (vista previa) o la asignación
  const vista = propuesta?.asignacion ?? hist.presente

  // Dibujo por calle de lo que se ve, apenas cambia (sin esperar a que se guarde): cada vuelta nueva
  // se pide aparte y se dibuja en cuanto llega; mientras tanto, línea recta punteada.
  const pidiendo = useRef(new Set<string>())
  const sinDibujo = useRef(new Set<string>())
  useEffect(() => {
    if (!dia) return
    const t = setTimeout(() => {
      for (const a of vista) {
        const j = dia.jornadas.find((x) => x.id === a.jornadaId)
        if (!j) continue
        const vs = a.vueltas.filter((v) => v.length)
        vs.forEach((v, i) => {
          const destinoIds = v.map((it) => it.destinoId)
          const vuelve = vuelveAlDeposito(j, i, vs.length)
          const clave = claveVuelta(destinoIds, vuelve)
          if (geoms.has(clave) || pidiendo.current.has(clave) || sinDibujo.current.has(clave)) return
          pidiendo.current.add(clave)
          pedir<GeometriaVuelta | null>(`/api/planes/${fecha}/geometria`, 'POST', { destinoIds, vuelve })
            .then((g) => {
              if (!g) {
                sinDibujo.current.add(clave)
                return
              }
              if (vivo.current) setGeoms((prev) => (prev.has(g.clave) ? prev : new Map(prev).set(g.clave, g.coords)))
            })
            .catch(() => sinDibujo.current.add(clave))
            .finally(() => pidiendo.current.delete(clave))
        })
      }
    }, 200)
    return () => clearTimeout(t)
  }, [vista, dia, geoms, fecha])

  const cx = useMemo(() => (dia && matriz ? contextoEvaluacion(dia.jornadas, dia.destinos, matriz, dia.parametros) : null), [dia, matriz])
  const ultimaMedicion = useRef(0)
  const planes = useMemo<Map<number, JornadaPlan>>(() => {
    if (!dia) return new Map()
    if (!cx) return new Map(dia.jornadas.filter((j) => j.plan).map((j) => [j.id, j.plan!]))
    const t0 = performance.now()
    const r = evaluarAsignacionDia(cx, vista)
    ultimaMedicion.current = performance.now() - t0
    return r
  }, [cx, vista, dia])

  const ubic = useMemo<Map<number, Ubicacion>>(() => ubicaciones(vista), [vista])
  const destinosPorId = useMemo(() => new Map((dia?.destinos ?? []).map((d) => [d.id, d])), [dia?.destinos])
  const pendientes = useMemo(() => (dia?.destinos ?? []).filter((d) => !ubic.has(d.id) && d.remitos > 0), [dia?.destinos, ubic])
  const resumen = useMemo<ResumenPlan | null>(() => {
    if (!dia) return null
    const pagas = (id: string) => dia.jornadas.find((j) => String(j.id) === id)?.pagasMin ?? dia.parametros.pagasMin
    return resumir(planes.values(), pendientes.filter((d) => d.lat != null).length, pagas)
  }, [dia, planes, pendientes])

  // Para medir el rendimiento desde la consola: window.__planificar
  useEffect(() => {
    ;(window as unknown as { __planificar?: unknown }).__planificar = { evaluarMs: () => ultimaMedicion.current, paradas: ubic.size }
  }, [ubic])

  return {
    fecha,
    dia,
    error,
    matriz,
    geoms,
    asignacion: hist.presente,
    vista,
    puedeDeshacer: hist.pasado.length > 0,
    puedeRehacer: hist.futuro.length > 0,
    guardado,
    conflicto,
    propuesta,
    setPropuesta,
    planes,
    ubic,
    destinosPorId,
    pendientes,
    resumen,
    editable: dia?.plan.estado === 'borrador',
    cambiar,
    deshacer,
    rehacer,
    guardarYa,
    cargar,
    refrescar,
    cargarMatriz,
    cargarGeometria,
    aplicarServidor,
    resolverConflicto,
    medicion: ultimaMedicion,
  }
}

export type Plan = ReturnType<typeof usePlan>
