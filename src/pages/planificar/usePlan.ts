/**
 * El estado de la pantalla Planificar para una fecha: el plan y su sincronización con el servidor
 * (SincroPlan: asignación con deshacer/rehacer, guardado automático con control de versión, camiones,
 * conflicto, propuesta), la matriz, el dibujo por calle y lo que llega en vivo (otro analista, el
 * geocodificador, Odoo).
 *
 * La asignación es la verdad de la pantalla; el servidor la recibe completa (PUT) un rato después
 * de cada cambio. Los números se recalculan en el navegador con evaluarJornada (misma cuenta que el
 * servidor) en cada cambio.
 *
 * La matriz y el dibujo por calle valen para las COORDENADAS con las que se pidieron: si se corrige
 * un pin o se mueve el depósito, se vuelven a pedir solos. Si la matriz es una estimación en línea
 * recta (el mapa vial no respondió) o no se pudo calcular, se dice y se vuelve a pedir sola.
 *
 * Si lo guardado (las ETAs que imprime la hoja de ruta) ya no da lo mismo que la cuenta de ahora, el
 * borrador se vuelve a guardar para que el servidor lo recalcule.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { JornadaPlan } from '@shared/optimizador/tipos'
import { contextoEvaluacion, evaluarAsignacionDia, resumir, vuelveAlDeposito } from '@shared/planes/armar'
import type { GeometriaVuelta, MatrizPlan, ResumenPlan } from '@shared/planes/tipos'
import { fechaBA } from '@shared/tiempo'
import { api } from '@/lib/api'
import { ID_PESTANA, useVivo } from '@/lib/vivo'
import { claveDibujo, estadoTiempos, firmaPuntos, leerClaveVuelta, matrizVigente, planesDesactualizados, planesGuardados, reintentarTiempos, ubicaciones, type EstadoMatriz, type FirmaPuntos, type Ubicacion } from './modelo'
import { SincroPlan, type Metodo } from './sincro'

export type { EstadoGuardado } from './sincro'
export type { EstadoMatriz } from './modelo'

/** Cada cuánto se vuelve a pedir un dibujo por calle que no salió (OSRM caído, destino sin punto). */
const REINTENTO_DIBUJO_MS = 30_000

/** Cada cuánto se vuelve a pedir la matriz mientras es una estimación o no se pudo calcular. */
const REINTENTO_MATRIZ_MS = 45_000

/** Cuánto se espera a que se asiente la pantalla antes de volver a guardar un plan con ETAs viejas. */
const ESPERA_RECALCULO_MS = 1500

/**
 * Lo que todavía escribe la pantalla anterior de cada fecha (al irse, guarda lo pendiente). Una
 * pantalla nueva de la misma fecha carga recién cuando eso termina: si no, ese guardado llegaría
 * después con la versión de esta misma pestaña (su aviso se ignora) y el próximo guardado daría un
 * conflicto falso.
 */
const escribiendo = new Map<string, Promise<void>>()

/** Lo más que se espera a la pantalla anterior antes de cargar igual (por si la red quedó colgada). */
const ESPERA_ANTERIOR_MS = 10_000

/** Pedido a la API con la pestaña (para que el servidor no nos rebote nuestro propio cambio). */
export function pedir<T>(ruta: string, metodo: Metodo = 'GET', body?: unknown): Promise<T> {
  return api<T>(ruta, { method: metodo, body: metodo === 'GET' ? undefined : (body ?? {}), headers: { 'X-Pestana': ID_PESTANA } })
}

const avisos = { info: (t: string) => toast.info(t), aviso: (t: string) => toast.warning(t), error: (t: string) => toast.error(t) }

export function usePlan(fecha: string, { puedeEditar = false }: { puedeEditar?: boolean } = {}) {
  const [sincro] = useState(() => {
    const anterior = escribiendo.get(fecha)
    const despuesDe = anterior && Promise.race([anterior, new Promise<void>((listo) => setTimeout(listo, ESPERA_ANTERIOR_MS))])
    return new SincroPlan(fecha, { pedir, avisos, despuesDe })
  })
  const { dia, error, hist, guardado, conflicto, propuesta } = useSyncExternalStore(sincro.suscribir, sincro.obtener)
  const [matriz, setMatriz] = useState<MatrizPlan | null>(null)
  /** Cómo están los tiempos de viaje (`vez` cambia con cada respuesta: reprograma el reintento). */
  const [estadoMatriz, setEstadoMatriz] = useState<{ estado: EstadoMatriz; vez: number }>({ estado: 'cargando', vez: 0 })
  const [geoms, setGeoms] = useState<Map<string, [number, number][]>>(() => new Map())

  const vivo = useRef(true)
  const diaActual = () => sincro.obtener().dia

  // ── Dibujo por calle de las vueltas guardadas (lo que el servidor ya tiene dibujado)
  const cargarGeometria = useCallback(async () => {
    try {
      const gs = await pedir<GeometriaVuelta[]>(`/api/planes/${fecha}/geometria`)
      const d = diaActual()
      if (!vivo.current || !gs.length || !d) return
      const destinos = new Map(d.destinos.map((x) => [x.id, x]))
      setGeoms((prev) => {
        const m = new Map(prev)
        for (const g of gs) {
          const { destinoIds, vuelve } = leerClaveVuelta(g.clave)
          m.set(claveDibujo(d, destinos, destinoIds, vuelve), g.coords)
        }
        return m
      })
    } catch {
      /* el dibujo por calle es un lujo: sin él, líneas rectas */
    }
  }, [fecha])

  // ── Matriz: la última que se pidió manda (una respuesta vieja que llega tarde no pisa a la nueva)
  const pedidosMatriz = useRef(0)
  const firmaMatriz = useRef<FirmaPuntos | null>(null)
  const pidiendoMatriz = useRef<FirmaPuntos | null>(null)
  const matrizActual = useRef<MatrizPlan | null>(null)
  /** Ya se avisó que no se pudieron calcular (los reintentos solos no vuelven a avisar). */
  const errorAvisado = useRef(false)
  const cargarMatriz = useCallback(async () => {
    const d = diaActual()
    if (!d) return
    const n = ++pedidosMatriz.current
    const firma = firmaPuntos(d)
    pidiendoMatriz.current = firma
    // Después de un error, mientras se reintenta se ve «Calculando…».
    setEstadoMatriz((e) => (e.estado === 'error' ? { estado: 'cargando', vez: e.vez } : e))
    try {
      const m = await pedir<MatrizPlan>(`/api/planes/${fecha}/matriz`)
      if (!vivo.current || n !== pedidosMatriz.current) return
      firmaMatriz.current = firma
      matrizActual.current = m
      errorAvisado.current = false
      setMatriz(m)
      setEstadoMatriz((e) => ({ estado: estadoTiempos(m, null), vez: e.vez + 1 }))
    } catch (e) {
      if (!vivo.current || n !== pedidosMatriz.current) return
      // Si la que hay sigue sirviendo para estos puntos (un reintento de una estimada), se queda esa.
      const actual = matrizActual.current
      const estado = estadoTiempos(null, matrizVigente(actual, firmaMatriz.current, firma) ? actual : null)
      if (estado === 'error' && !errorAvisado.current) toast.error(`No pude calcular los tiempos de viaje: ${(e as Error).message}`)
      errorAvisado.current ||= estado === 'error'
      setEstadoMatriz((x) => ({ estado, vez: x.vez + 1 }))
    } finally {
      if (n === pedidosMatriz.current) pidiendoMatriz.current = null
    }
  }, [fecha])

  // Si cambian los puntos (un destino ubicado o corregido, el depósito movido) y la matriz ya no
  // sirve, se vuelve a pedir: no depende de qué aviso llegó. Y el dibujo guardado del plan también
  // (el servidor rehace y guarda el de los puntos nuevos, que es el que ve el chofer).
  const firma = useMemo(() => (dia ? firmaPuntos(dia) : null), [dia?.deposito, dia?.destinos])
  useEffect(() => {
    if (!firma) return
    if (matrizVigente(matriz, firmaMatriz.current, firma)) return
    if (pidiendoMatriz.current && matrizVigente({ nodos: [...pidiendoMatriz.current.destinos.keys()] }, pidiendoMatriz.current, firma)) return
    const t = setTimeout(() => {
      void cargarMatriz()
      if (matriz) void cargarGeometria()
    }, matriz ? 250 : 0)
    return () => clearTimeout(t)
  }, [firma, matriz, cargarMatriz, cargarGeometria])

  // Estimada en línea recta o con error: se vuelve a pedir sola en un rato (cuando OSRM vuelve, los
  // números de la pantalla pasan a ser los de verdad, los mismos con los que guarda el servidor).
  useEffect(() => {
    if (!reintentarTiempos(estadoMatriz.estado)) return
    const t = setTimeout(() => void cargarMatriz(), REINTENTO_MATRIZ_MS)
    return () => clearTimeout(t)
  }, [estadoMatriz, cargarMatriz])

  useEffect(() => {
    vivo.current = true
    void sincro.abrir().then(() => {
      if (!vivo.current) return
      void cargarGeometria()
    })
    // Al cerrar la pestaña: avisar si queda algo sin guardar, y mandarlo recién cuando la salida es
    // segura (si el analista elige quedarse, no sale nada que después dé un conflicto falso).
    const alAntesDeSalir = (e: BeforeUnloadEvent) => {
      if (sincro.hayPendiente()) e.preventDefault()
    }
    const alSalir = () => {
      const cuerpo = sincro.cuerpoParaSalir()
      if (!cuerpo) return
      void fetch(`/api/planes/${fecha}/asignacion`, {
        method: 'PUT',
        keepalive: true,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Pestana': ID_PESTANA },
        body: JSON.stringify(cuerpo),
      }).catch(() => {})
    }
    window.addEventListener('beforeunload', alAntesDeSalir)
    window.addEventListener('pagehide', alSalir)
    return () => {
      vivo.current = false
      window.removeEventListener('beforeunload', alAntesDeSalir)
      window.removeEventListener('pagehide', alSalir)
      // A otra fecha u otra sección: se guarda lo pendiente (un solo intento) y, si se vuelve a esta
      // fecha, la pantalla nueva carga después de eso.
      const fin = sincro.cerrar()
      escribiendo.set(fecha, fin)
      void fin.then(() => {
        if (escribiendo.get(fecha) === fin) escribiendo.delete(fecha)
      })
    }
  }, [sincro, fecha, cargarGeometria])

  // ── En vivo
  const refrescoPendiente = useRef<ReturnType<typeof setTimeout> | null>(null)
  useVivo([`plan:${fecha}`, 'pedidos'], (e) => {
    if (e.canal === `plan:${fecha}`) {
      if (e.tipo === 'plan-geometria') void cargarGeometria()
      if (e.origen === ID_PESTANA) return
      const datos = e.datos as { version?: number; por?: string }
      if (e.tipo === 'plan-actualizado' && datos.version != null) sincro.avisoDeOtro(datos.version, datos.por)
      if (e.tipo === 'plan-optimizando') toast.info(`${datos.por ?? 'Otro analista'} está pidiendo un sugerido…`)
      return
    }
    // Odoo o el geocodificador: datos nuevos. Se agrupan los avisos; si cambiaron los puntos, la
    // matriz y el dibujo se vuelven a pedir solos (ver arriba).
    if (refrescoPendiente.current) clearTimeout(refrescoPendiente.current)
    refrescoPendiente.current = setTimeout(() => void sincro.refrescar(), 1200)
  })
  useEffect(() => () => void (refrescoPendiente.current && clearTimeout(refrescoPendiente.current)), [])

  // ── Lo que se muestra: la propuesta (vista previa) o la asignación
  const vista = propuesta?.asignacion ?? hist.presente
  const destinosPorId = useMemo(() => new Map((dia?.destinos ?? []).map((d) => [d.id, d])), [dia?.destinos])

  // Dibujo por calle de lo que se ve, apenas cambia (sin esperar a que se guarde): cada vuelta nueva
  // se pide aparte y se dibuja en cuanto llega; mientras tanto, línea recta punteada. La clave lleva
  // las coordenadas: si se mueve un pin o el depósito, se pide de nuevo.
  const pidiendo = useRef(new Set<string>())
  const sinDibujo = useRef(new Map<string, number>())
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
          const clave = claveDibujo(dia, destinosPorId, destinoIds, vuelve)
          const fallo = sinDibujo.current.get(clave)
          if (geoms.has(clave) || pidiendo.current.has(clave) || (fallo != null && Date.now() - fallo < REINTENTO_DIBUJO_MS)) return
          pidiendo.current.add(clave)
          pedir<GeometriaVuelta | null>(`/api/planes/${fecha}/geometria`, 'POST', { destinoIds, vuelve })
            .then((g) => {
              if (!g?.coords.length) {
                sinDibujo.current.set(clave, Date.now())
                return
              }
              sinDibujo.current.delete(clave)
              if (vivo.current) setGeoms((prev) => new Map(prev).set(clave, g.coords))
            })
            .catch(() => sinDibujo.current.set(clave, Date.now()))
            .finally(() => pidiendo.current.delete(clave))
        })
      }
    }, 200)
    return () => clearTimeout(t)
  }, [vista, dia, destinosPorId, geoms, fecha])

  const cx = useMemo(() => (dia && matriz ? contextoEvaluacion(dia.jornadas, dia.destinos, matriz, dia.parametros) : null), [dia, matriz])
  const ultimaMedicion = useRef(0)
  const planes = useMemo<Map<number, JornadaPlan>>(() => {
    if (!dia) return new Map()
    // Sin matriz todavía: lo guardado (con los ids de destino), de los camiones que siguen igual.
    if (!cx) return planesGuardados(dia, vista)
    const t0 = performance.now()
    const r = evaluarAsignacionDia(cx, vista)
    ultimaMedicion.current = performance.now() - t0
    return r
  }, [cx, vista, dia])

  // Lo guardado (las ETAs que imprime la hoja de ruta, el fin, los km) ya no da lo mismo que la cuenta
  // de ahora: se movió el depósito o un pin, cambiaron los parámetros, o se guardó con el mapa vial
  // caído. Se vuelve a guardar el borrador para que el servidor lo recalcule. Sólo con tiempos de
  // verdad para estos mismos puntos, sin nada pendiente, y una vez por matriz (si igual no
  // coincidiera, no insiste).
  const recalculadoCon = useRef<MatrizPlan | null>(null)
  useEffect(() => {
    if (!puedeEditar || !dia || dia.plan.estado !== 'borrador' || dia.plan.fecha < fechaBA()) return
    if (!matriz || matriz.estimada || recalculadoCon.current === matriz || !matrizVigente(matriz, firmaMatriz.current, firmaPuntos(dia))) return
    if (propuesta || conflicto || guardado !== 'guardado') return
    if (!planesDesactualizados(planesGuardados(dia, vista), planes).length) return
    const t = setTimeout(() => {
      recalculadoCon.current = matriz
      void sincro.recalcular()
    }, ESPERA_RECALCULO_MS)
    return () => clearTimeout(t)
  }, [puedeEditar, dia, matriz, propuesta, conflicto, guardado, vista, planes, sincro])

  const ubic = useMemo<Map<number, Ubicacion>>(() => ubicaciones(vista), [vista])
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

  // Acciones estables (no cambian entre renders).
  const acciones = useMemo(
    () => ({
      cambiar: (fn: Parameters<SincroPlan['cambiar']>[0]) => sincro.cambiar(fn),
      deshacer: () => sincro.deshacer(),
      rehacer: () => sincro.rehacer(),
      guardarYa: () => sincro.guardarYa(),
      cargar: () => sincro.cargar(),
      refrescar: () => sincro.refrescar(),
      mutar: sincro.mutar.bind(sincro) as SincroPlan['mutar'],
      confirmar: () => sincro.confirmar(),
      resolverConflicto: async (como: 'suyo' | 'mio') => {
        await sincro.resolverConflicto(como)
        if (como === 'suyo') void cargarGeometria()
      },
      proponer: (p: Parameters<SincroPlan['proponer']>[0], base: Parameters<SincroPlan['proponer']>[1]) => sincro.proponer(p, base),
      descartarPropuesta: () => sincro.descartarPropuesta(),
      aplicarPropuesta: () => sincro.aplicarPropuesta(),
      asignacionActual: () => sincro.asignacionActual(),
    }),
    [sincro, cargarGeometria],
  )

  return {
    fecha,
    dia,
    error,
    matriz,
    estadoMatriz: estadoMatriz.estado,
    geoms,
    asignacion: hist.presente,
    vista,
    puedeDeshacer: hist.pasado.length > 0,
    puedeRehacer: hist.futuro.length > 0,
    guardado,
    conflicto,
    propuesta,
    planes,
    ubic,
    destinosPorId,
    pendientes,
    resumen,
    editable: dia?.plan.estado === 'borrador',
    ...acciones,
    cargarMatriz,
    cargarGeometria,
    medicion: ultimaMedicion,
  }
}

export type Plan = ReturnType<typeof usePlan>
