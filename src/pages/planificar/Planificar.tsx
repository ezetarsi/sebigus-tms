/**
 * Planificar: la pantalla principal. Mapa a pantalla completa con todo lo que hay que entregar y los
 * camiones del día; el analista elige un camión y va conectando puntos (o arrastra un lazo), o pide
 * un sugerido. Los tiempos y costos se recalculan en vivo con evaluarJornada en cada clic.
 *
 *  - Izquierda: Pendientes (por destino, con filtros) y Camiones (tarjetas).
 *  - Arriba: los números del día y las acciones (deshacer, sugerir, confirmar); sobre el mapa, los
 *    camiones del día para elegir con cuál se arma (todo se hace por vehículo desde el mapa).
 *  - Derecha: la ruta del camión elegido (ordenable).
 *  - Abajo: la línea de tiempo de todas las jornadas.
 *
 * En el mapa: clic suma o saca, Shift + arrastrar es un lazo, arrastrar una parada sobre otra la pone
 * en su lugar (también de otro camión, o un pendiente), soltarla sobre un camión de arriba la manda
 * al final de ese camión; clic derecho para fijar, partir la vuelta, mover o quitar.
 *
 * Atajos: 1–9 elige camión, N vuelta nueva, O optimizar el orden, F fijar / Supr quitar la parada
 * bajo el mouse, Esc sale del modo, Ctrl+Z / Ctrl+Y deshace y rehace.
 */
import type { Map as MapaML } from 'maplibre-gl'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronLeft, ChevronRight, CloudCheck, CloudOff, Crosshair, History, Loader2, Lock, RefreshCw, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { toast } from 'sonner'
import { useLocation, useParams } from 'wouter'
import { indiceNodos } from '@shared/planes/armar'
import { fechaBA, minutoBA } from '@shared/tiempo'
import type { ModoSugerir, PedidoPlan, PlanDia, Propuesta, ResultadoConfirmar } from '@shared/planes/tipos'
import { patch, post } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { ahora as ahoraPantalla, hoyBA } from '@/lib/reloj'
import { cn } from '@/lib/cn'
import { duracion, entero, fechaCorta } from '@/lib/formato'
import { CapaZona, useZona } from '@/mapa/CapaZona'
import { encuadrar, Mapa } from '@/mapa/Mapa'
import { Boton } from '@/ui/Boton'
import { confirmar as preguntar, Dialogo } from '@/ui/Dialogo'
import { Cargando, MensajeError } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { Panel } from '@/ui/Panel'
import { Pista } from '@/ui/Pista'
import { Barra } from './Barra'
import { AgregarCamion, Camiones } from './Camiones'
import { CapasPlan, type AccionesMapa } from './CapasPlan'
import { Confirmar } from './Confirmar'
import { BotonAgregar, Dock, type AccionesDock } from './Dock'
import { EditarJornada } from './EditarJornada'
import { Hojas } from './Hojas'
import { Leyenda } from './Leyenda'
import { LineaTiempo } from './LineaTiempo'
import { MenuParada, type AccionesMenu, type EstadoMenu } from './MenuParada'
import { alternarFija, fechaValida, filtrar, FILTROS_INICIALES, filtrosAlEntrar, iguales, indiceBusqueda, limpia, moverSobre, nuevaVuelta, ordenMasCorto, propuestaSinCambios, quitar, reemplazarVueltas, sumar, vaciar, vueltaDesde, type Filtros } from './modelo'
import { ANCHO_PROPUESTA, PanelPropuesta, tituloPropuesta } from './PanelPropuesta'
import { Pendientes } from './Pendientes'
import { Segmentado, Tecla, useEvento, useRecordado } from './piezas'
import { Ruta, type AccionesRuta } from './Ruta'
import { TarjetaMapa } from './TarjetaMapa'
import { pedir, usePlan, type EstadoMatriz } from './usePlan'
import { ElegirRastreador, useHayRastreadores, type CambioRastreador } from '../flota/rastreo'

/** Medición de rendimiento: en desarrollo, o en producción con localStorage tms:medir = 1. */
function medir(): boolean {
  if (import.meta.env.DEV) return true
  try {
    return localStorage.getItem('tms:medir') === '1'
  } catch {
    return false
  }
}

const IZQ = 372
const MARGEN = 12

/** Hoy; pasado el mediodía, el próximo día hábil (se planifica el día siguiente). Con el modo demo, el hoy de la demo. */
export function fechaPorDefecto(ahora = ahoraPantalla()): string {
  const hoy = fechaBA(ahora)
  if (minutoBA(ahora) < 13 * 60) return hoy
  return proximoHabil(hoy, 1)
}

function proximoHabil(fecha: string, paso: 1 | -1): string {
  const d = new Date(`${fecha}T12:00:00Z`)
  do d.setUTCDate(d.getUTCDate() + paso)
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6)
  return d.toISOString().slice(0, 10)
}

export function Planificar() {
  const params = useParams<{ fecha?: string }>()
  // Una fecha que no existe ("2026-13-45") o cualquier otra cosa en la URL: el día por defecto.
  const fecha = fechaValida(params.fecha) ? params.fecha : fechaPorDefecto()
  return <PantallaPlan key={fecha} fecha={fecha} />
}

function PantallaPlan({ fecha }: { fecha: string }) {
  const { puedeEditar } = useSesion()
  const plan = usePlan(fecha, { puedeEditar })
  const zona = useZona().datos?.zona
  const { dia, propuesta } = plan
  const [sugiriendo, setSugiriendo] = useState(false)
  const [infoPropuesta, setInfoPropuesta] = useState<{ p: Propuesta; titulo: string; sinCambios: boolean } | null>(null)
  // Mientras se piensa una propuesta o se la mira, la asignación no se toca (la propuesta es sobre lo que había).
  const editable = plan.editable && puedeEditar && !propuesta && !sugiriendo
  const [, navegar] = useLocation()

  const [tab, setTab] = useRecordado<'pendientes' | 'camiones'>('tms:planificar:tab', 'pendientes')
  // Se recuerdan los filtros, no la lista que se miraba (retiros / fuera de zona): se arranca por la del mapa.
  const [filtros, setFiltrosCrudo] = useRecordado<Filtros>('tms:planificar:filtros', FILTROS_INICIALES, filtrosAlEntrar)
  const setFiltros = useCallback((fn: (p: Filtros) => Filtros) => setFiltrosCrudo((p) => fn(p)), [setFiltrosCrudo])
  const [sel, setSel] = useState<number | null>(null)
  const [vueltaActiva, setVueltaActiva] = useState<Record<number, number>>({})
  const [hover, setHover] = useState<number | null>(null)
  const [ubicando, setUbicando] = useState<number | null>(null)
  const [arrastrando, setArrastrando] = useState(false)
  const [menu, setMenu] = useState<EstadoMenu | null>(null)
  const [editar, setEditar] = useState<number | null>(null)
  const [confirmar, setConfirmar] = useState<{ fase: 'revisar' | 'listo'; resultado?: ResultadoConfirmar } | null>(null)
  const [hojas, setHojas] = useState<{ ids: number[]; tipo: 'ruta' | 'carga' } | null>(null)
  const [optimizandoOrden, setOptimizandoOrden] = useState(false)
  const [altoTiempo, setAltoTiempo] = useState(150)
  // El aviso de conflicto se puede cerrar para mirar; el indicador de guardado lo vuelve a abrir.
  const [conflictoOculto, setConflictoOculto] = useState(false)
  useEffect(() => setConflictoOculto(false), [plan.conflicto])
  const mapaRef = useRef<MapaML | null>(null)

  // ── Derivados
  const indice = useMemo(() => indiceBusqueda(dia?.destinos ?? [], dia?.pedidos ?? []), [dia?.destinos, dia?.pedidos])
  const pendientesFiltrados = useMemo(() => filtrar(plan.pendientes, filtros, fecha, indice), [plan.pendientes, filtros, fecha, indice])
  const remitosPorDestino = useMemo(() => {
    const m = new Map<number, PedidoPlan[]>()
    for (const p of dia?.pedidos ?? []) m.set(p.destinoId, [...(m.get(p.destinoId) ?? []), p])
    return m
  }, [dia?.pedidos])
  const jornadaSel = dia?.jornadas.find((j) => j.id === sel) ?? null
  // El rastreador GPS de cada camión se elige al cargar (el día de la jornada): por la cola del plan, y se relee el plan.
  const hayRastreadores = useHayRastreadores()
  const cambiarRastreador = useEvento((jornadaId: number, c: CambioRastreador) =>
    plan.mutar(async () => {
      await pedir(`/api/rastreo/jornadas/${jornadaId}`, 'PUT', c)
      return pedir<PlanDia>(`/api/planes/${fecha}`)
    }),
  )
  const conRastreador = (fecha === hoyBA() && !!hayRastreadores) || !!jornadaSel?.rastreador
  const vueltasSel = useMemo(() => plan.vista.find((a) => a.jornadaId === sel)?.vueltas ?? [], [plan.vista, sel])
  const vueltaDe = useCallback(
    (jornadaId: number) => {
      const vs = plan.asignacion.find((a) => a.jornadaId === jornadaId)?.vueltas ?? []
      const v = vueltaActiva[jornadaId]
      return v != null && v < Math.max(vs.length, 1) ? v : Math.max(0, vs.length - 1)
    },
    [plan.asignacion, vueltaActiva],
  )

  // La tarjeta del mapa sigue lo que está bajo el mouse. Si eso desaparece sin un "mouseleave" (se cierra
  // la ruta con Esc o se elige otro camión con el mouse sobre una fila; se descarta o aplica la
  // propuesta), la tarjeta no puede quedar pegada.
  const hoverDeRuta = useRef(false)
  const setHoverRuta = useCallback((id: number | null) => {
    hoverDeRuta.current = id != null
    setHover(id)
  }, [])
  useEffect(() => {
    if (!hoverDeRuta.current) return
    hoverDeRuta.current = false
    setHover(null)
  }, [sel])
  useEffect(() => {
    hoverDeRuta.current = false
    setHover(null)
  }, [propuesta])

  // Si el camión elegido desaparece (lo sacaron), se suelta.
  useEffect(() => {
    if (sel != null && dia && !dia.jornadas.some((j) => j.id === sel)) setSel(null)
  }, [dia, sel])

  // ── Mapa: encuadre inicial y "volar a"
  const margenMapa = useCallback(() => ({ left: IZQ + MARGEN * 3, right: sel != null ? IZQ + MARGEN * 3 : 60, top: 110, bottom: altoTiempo + 40 }), [sel, altoTiempo])
  const encuadrado = useRef(false)
  useEffect(() => {
    const m = mapaRef.current
    if (!m || !dia || encuadrado.current) return
    encuadrado.current = true
    // Lo que está a más de ~70 km del depósito (algún expreso del interior mal ubicado) no manda en el encuadre.
    const cerca = (lat: number, lng: number) => Math.abs(lat - dia.deposito.lat) < 0.65 && Math.abs(lng - dia.deposito.lng) < 0.8
    const puntos: [number, number][] = [[dia.deposito.lng, dia.deposito.lat]]
    for (const d of dia.destinos)
      if (d.lat != null && d.lng != null && cerca(d.lat, d.lng) && (plan.ubic.has(d.id) || pendientesFiltrados.some((x) => x.id === d.id))) puntos.push([d.lng, d.lat])
    encuadrar(m, puntos, margenMapa())
  }, [dia, plan.ubic, pendientesFiltrados, margenMapa])

  const enfocar = useEvento((destinoId: number) => {
    const d = plan.destinosPorId.get(destinoId)
    const m = mapaRef.current
    if (!d || d.lat == null || !m) return
    m.easeTo({ center: [d.lng!, d.lat], zoom: Math.max(m.getZoom(), 13.5), padding: margenMapa(), duration: 500 })
    setHover(destinoId)
  })

  // ── Acciones sobre la asignación (estables: las listas memorizadas no se redibujan en cada clic)
  const { cambiar, deshacer, mutar, refrescar, asignacionActual } = plan

  const sumarA = useEvento((jornadaId: number, destinoIds: number[], vuelta?: number) => {
    const vi = vuelta ?? vueltaDe(jornadaId)
    cambiar((a) => {
      const r = sumar(a, jornadaId, vi, destinoIds)
      if (r.vuelta !== vi) setVueltaActiva((x) => ({ ...x, [jornadaId]: r.vuelta }))
      return r.asig
    })
  })

  const clicDestino = useEvento((destinoId: number, x: number, y: number) => {
    const u = plan.ubic.get(destinoId)
    if (editable && sel != null) {
      if (u?.jornadaId === sel) cambiar((a) => quitar(a, [destinoId]))
      else {
        if (u) {
          const otro = dia?.jornadas.find((j) => j.id === u.jornadaId)
          toast.message(`Pasó de ${otro?.vehiculo.nombre ?? 'otro camión'} a ${jornadaSel?.vehiculo.nombre}`)
        }
        sumarA(sel, [destinoId])
      }
      return
    }
    if (u) {
      setSel(u.jornadaId)
      setHover(destinoId)
    } else if (editable) setMenu({ destinoId, x, y })
  })

  const lazo = useEvento((ids: number[]) => {
    if (!editable || sel == null) {
      toast.message('Para tomar varios: elegí un camión (1–9) y arrastrá con Shift.')
      return
    }
    const nuevos = ids.filter((id) => !plan.ubic.has(id))
    if (!nuevos.length) return
    const m = plan.matriz
    let orden = nuevos
    if (m) {
      const nodos = indiceNodos(m)
      const vs = plan.asignacion.find((a) => a.jornadaId === sel)?.vueltas ?? []
      const ultima = vs[vueltaDe(sel)]?.at(-1)
      const desde = ultima ? (nodos.get(ultima.destinoId) ?? 0) : 0
      const conNodo = nuevos.filter((id) => nodos.has(id))
      const ordenados = ordenMasCorto(
        desde,
        conNodo.map((id) => nodos.get(id)!),
        m.duracion,
      )
      const deNodo = new Map(conNodo.map((id) => [nodos.get(id)!, id]))
      orden = [...ordenados.map((n) => deNodo.get(n)!), ...nuevos.filter((id) => !nodos.has(id))]
    }
    sumarA(sel, orden)
    toast.success(`${orden.length} destino${orden.length === 1 ? '' : 's'} sumado${orden.length === 1 ? '' : 's'} en el orden más corto`)
  })

  const ubicar = useEvento(async (lng: number, lat: number) => {
    if (ubicando == null) return
    const d = plan.destinosPorId.get(ubicando)
    try {
      await patch(`/api/destinos/${ubicando}`, { lat, lng })
      toast.success(`${d?.nombre ?? 'El destino'} quedó ubicado`)
      setUbicando(null)
      // Con el punto nuevo, la matriz y el dibujo se vuelven a pedir solos.
      await refrescar()
    } catch (e) {
      toast.error((e as Error).message)
    }
  })

  const abrirMenu = useEvento((destinoId: number, x: number, y: number) => {
    if (editable) setMenu({ destinoId, x, y })
  })

  /** Soltó en el mapa un punto arrastrado: sobre una parada toma su lugar; sobre un camión, va al final. */
  const soltar = useEvento((destinoId: number, sobre: { destinoId: number } | { jornadaId: number }) => {
    if (!editable) return
    if ('jornadaId' in sobre) {
      sumarA(sobre.jornadaId, [destinoId])
      return
    }
    if (!plan.ubic.has(sobre.destinoId)) return
    cambiar((a) => moverSobre(a, destinoId, sobre.destinoId))
  })

  const textoSoltar = useEvento((destinoId: number, sobre: { destinoId: number } | { jornadaId: number } | null): string => {
    const nombre = (id: number) => dia?.jornadas.find((j) => j.id === id)?.vehiculo.nombre ?? 'el camión'
    if (!sobre) return plan.ubic.has(destinoId) ? 'Soltala sobre otra parada o sobre un camión de arriba' : 'Soltalo sobre una parada o sobre un camión de arriba'
    if ('jornadaId' in sobre) return `Al final de ${nombre(sobre.jornadaId)}`
    const o = plan.ubic.get(sobre.destinoId)
    return o ? `En el lugar de la parada ${o.numero} de ${nombre(o.jornadaId)}` : 'Ahí no: soltala sobre una parada'
  })

  const accionesMapa = useMemo<AccionesMapa>(
    () => ({ alClic: clicDestino, alMenu: abrirMenu, alLazo: lazo, alUbicar: (lng, lat) => void ubicar(lng, lat), alHover: setHover, alSoltar: soltar, textoSoltar, alArrastre: setArrastrando }),
    [clicDestino, abrirMenu, lazo, ubicar, soltar, textoSoltar],
  )

  const accionesMenu = useMemo<AccionesMenu>(
    () => ({
      alFijar: (id, campo) => cambiar((a) => alternarFija(a, id, campo)),
      alMover: (id, jornadaId) => sumarA(jornadaId, [id]),
      alVueltaDesde: (id) => cambiar((a) => vueltaDesde(a, id)),
      alQuitar: (id) => cambiar((a) => quitar(a, [id])),
      alEnfocar: enfocar,
    }),
    [cambiar, sumarA, enfocar],
  )

  const elegirPendiente = useEvento((id: number) => {
    if (sel != null) sumarA(sel, [id])
  })

  const optimizarOrden = useEvento(async () => {
    if (sel == null) return
    setOptimizandoOrden(true)
    try {
      const base = asignacionActual()
      const antes = base.find((a) => a.jornadaId === sel)
      const p = await pedir<Propuesta>(`/api/planes/${fecha}/sugerir`, 'POST', { modo: 'orden', jornadaIds: [sel], asignacion: limpia(base) })
      const nueva = p.asignacion.find((a) => a.jornadaId === sel)
      if (!nueva) return
      // Si el camión cambió mientras se optimizaba, el orden nuevo es de otra ruta: no se aplica.
      const ahora = asignacionActual().find((a) => a.jornadaId === sel)
      if (!antes || !ahora || !iguales([antes], [ahora])) {
        toast.message('Cambiaste la ruta mientras se optimizaba el orden: probá de nuevo.')
        return
      }
      cambiar((a) => reemplazarVueltas(a, sel, nueva.vueltas))
      const ahorro = p.antes.metros - p.despues.metros
      const minutos = p.antes.pagoMin + p.antes.extraMin - (p.despues.pagoMin + p.despues.extraMin)
      toast.success(ahorro > 50 ? `Orden optimizado: ${(ahorro / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} km menos` : 'Ya estaba en el mejor orden', {
        description: minutos > 0.5 ? `Termina ${duracion(minutos)} antes.` : undefined,
        action: ahorro > 50 ? { label: 'Deshacer', onClick: () => deshacer() } : undefined,
      })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setOptimizandoOrden(false)
    }
  })

  const quitarCamion = useEvento(async () => {
    const j = dia?.jornadas.find((x) => x.id === sel)
    if (!j || !(await preguntar({ titulo: `¿Sacar ${j.vehiculo.nombre} del plan?`, descripcion: 'Sus paradas vuelven a pendientes.', aceptar: 'Sacar del plan', peligro: true }))) return
    try {
      // Lo que no se guardó de los otros camiones se conserva (y se guarda después).
      await mutar(() => pedir<PlanDia>(`/api/planes/${fecha}/jornadas/${j.id}`, 'DELETE'))
      setSel(null)
    } catch (e) {
      toast.error((e as Error).message)
    }
  })

  const accionesRuta = useMemo<AccionesRuta | null>(
    () =>
      sel == null
        ? null
        : {
            alReordenar: (vs) => cambiar((a) => reemplazarVueltas(a, sel, vs)),
            alElegirVuelta: (vi) => setVueltaActiva((x) => ({ ...x, [sel]: vi })),
            alNuevaVuelta: () =>
              cambiar((a) => {
                const r = nuevaVuelta(a, sel)
                setVueltaActiva((x) => ({ ...x, [sel]: r.vuelta }))
                return r.asig
              }),
            alOptimizarOrden: () => void optimizarOrden(),
            alEditar: () => setEditar(sel),
            alVaciar: () => cambiar((a) => vaciar(a, sel)),
            alQuitarCamion: () => void quitarCamion(),
            alCerrar: () => setSel(null),
            alMenu: (destinoId, x, y) => setMenu({ destinoId, x, y }),
            alFijar: (id) => cambiar((a) => alternarFija(a, id, 'fija')),
            alEnfocar: enfocar,
            setHover: setHoverRuta,
          },
    [sel, cambiar, optimizarOrden, quitarCamion, enfocar, setHoverRuta],
  )

  const nuevaVueltaSel = useEvento(() => {
    if (sel == null || !editable) return
    cambiar((a) => {
      const r = nuevaVuelta(a, sel)
      setVueltaActiva((x) => ({ ...x, [sel]: r.vuelta }))
      return r.asig
    })
  })

  const accionesDock = useMemo<AccionesDock>(
    () => ({
      alElegir: setSel,
      alNuevaVuelta: nuevaVueltaSel,
      alOptimizar: () => void optimizarOrden(),
      alEditar: () => sel != null && setEditar(sel),
    }),
    [nuevaVueltaSel, optimizarOrden, sel],
  )

  const sugerir = useEvento(async (modo: ModoSugerir, soloElegido: boolean) => {
    setSugiriendo(true)
    setSel((s) => (soloElegido ? s : null))
    const solo = soloElegido && sel != null ? (jornadaSel?.vehiculo.nombre ?? null) : null
    try {
      // La propuesta es sobre lo que hay ahora: si cambia antes de aplicarla, no sirve.
      const base = asignacionActual()
      const p = await pedir<Propuesta>(`/api/planes/${fecha}/sugerir`, 'POST', {
        modo,
        jornadaIds: soloElegido && sel != null ? [sel] : undefined,
        destinoIds: pendientesFiltrados.filter((d) => d.lat != null).map((d) => d.id),
        asignacion: limpia(base),
      })
      // El título dice para qué se pidió (sólo un camión) y si no cambia nada, no se ofrece aplicarla.
      if (plan.proponer(p, base)) setInfoPropuesta({ p, titulo: tituloPropuesta(p.modo, solo), sinCambios: propuestaSinCambios(p, base) })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSugiriendo(false)
    }
  })

  const aplicarPropuesta = useEvento(() => {
    if (plan.aplicarPropuesta()) toast.success('Propuesta aplicada', { action: { label: 'Deshacer', onClick: () => deshacer() } })
  })

  const volverABorrador = useEvento(async () => {
    if (!(await preguntar({ titulo: '¿Volver el plan a borrador?', descripcion: 'Los códigos de los choferes se conservan.', aceptar: 'Volver a borrador' }))) return
    try {
      await mutar(() => pedir<PlanDia>(`/api/planes/${fecha}/borrador`, 'POST'), (d) => d, 'forzar')
      toast.success('El plan volvió a borrador')
    } catch (e) {
      toast.error((e as Error).message)
    }
  })

  const leerOdoo = useEvento(async () => {
    try {
      await post('/api/sistema/sincronizar')
      toast.success('Odoo leído')
      await refrescar()
    } catch (e) {
      toast.error((e as Error).message)
    }
  })

  // ── Teclado
  useEffect(() => {
    // Mientras se arrastra una parada (dnd-kit le pone aria-pressed al asa), las teclas son del arrastre: Escape lo
    // cancela y nada más, sin soltar el camión elegido. Se mira al arrancar la tecla, porque cuando llega a window
    // dnd-kit ya la atendió en el documento y el arrastre terminó.
    let delArrastre = false
    const antes = () => {
      delArrastre = !!document.querySelector('[aria-roledescription][aria-pressed="true"]')
    }
    const f = (e: KeyboardEvent) => {
      if (e.defaultPrevented || delArrastre) return
      const t = e.target as HTMLElement | null
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (document.querySelector('[role="dialog"]')) return
      const k = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) {
        e.preventDefault()
        if (!propuesta) plan.deshacer()
      } else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) {
        e.preventDefault()
        if (!propuesta) plan.rehacer()
      } else if (e.key === 'Escape') {
        if (menu) setMenu(null)
        else if (ubicando != null) setUbicando(null)
        else if (propuesta) plan.descartarPropuesta()
        else setSel(null)
      } else if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const j = dia?.jornadas[Number(e.key) - 1]
        if (j) setSel((s) => (s === j.id ? null : j.id))
      } else if (!e.ctrlKey && !e.altKey && !e.metaKey && editable) {
        const bajoMouse = hover != null && plan.ubic.has(hover) ? hover : null
        if (k === 'n' && sel != null) nuevaVueltaSel()
        else if (k === 'o' && sel != null) void optimizarOrden()
        else if (k === 'f' && bajoMouse != null) cambiar((a) => alternarFija(a, bajoMouse, 'fija'))
        else if ((e.key === 'Delete' || e.key === 'Backspace') && bajoMouse != null) {
          e.preventDefault()
          cambiar((a) => quitar(a, [bajoMouse]))
        }
      }
    }
    window.addEventListener('keydown', antes, true)
    window.addEventListener('keydown', f)
    return () => {
      window.removeEventListener('keydown', antes, true)
      window.removeEventListener('keydown', f)
    }
  }, [plan, propuesta, menu, ubicando, dia, editable, hover, sel, nuevaVueltaSel, optimizarOrden, cambiar])

  // Para medir en desarrollo cuánto tarda la pantalla en reflejar un clic (ver data/pruebas).
  useLayoutEffect(() => {
    if (medir()) ((window as unknown as { __commits?: number[] }).__commits ??= []).push(performance.now())
  })

  // ── Render
  const derecha = jornadaSel && accionesRuta
  // Lo que tapa el panel de la derecha (la ruta o la propuesta): los +/− del mapa y la tarjeta quedan a su izquierda.
  const ocupadoDerecha = propuesta ? ANCHO_PROPUESTA + MARGEN * 2 : derecha ? IZQ + MARGEN * 2 : MARGEN
  const estiloMapa = {
    '--abajo': `${altoTiempo + MARGEN * 2}px`,
    '--derecha': `${ocupadoDerecha}px`,
  } as CSSProperties
  const hoverDestino = hover != null ? plan.destinosPorId.get(hover) : undefined
  const hoverUbic = hover != null ? plan.ubic.get(hover) : undefined
  const pista =
    // Con una propuesta abierta (o pensándose) no se edita: sin pista de "Clic: sacarlo de este camión".
    hover == null || !editable
      ? null
      : sel != null && jornadaSel
        ? hoverUbic?.jornadaId === sel
          ? 'Clic: sacarlo de este camión · clic derecho: más opciones'
          : `Clic: sumarlo a ${jornadaSel.vehiculo.nombre}`
        : hoverUbic
          ? 'Clic: ver su camión · clic derecho: más opciones'
          : 'Clic: elegir a qué camión va'

  // Los +/− y la atribución del mapa van arriba de la línea de tiempo (y a la izquierda de la ruta). Con
  // `!`: el CSS de MapLibre entra sin capa y, si no, le gana a las utilidades de Tailwind.
  return (
    <div
      className="relative h-full w-full overflow-hidden [&_.maplibregl-ctrl-bottom-right]:right-[var(--derecha)]! [&_.maplibregl-ctrl-bottom-right]:bottom-[var(--abajo)]! [&_.maplibregl-ctrl-bottom-right]:transition-all"
      style={estiloMapa}
    >
      <Mapa
        alCrear={(m) => {
          mapaRef.current = m
          // Para probar desde la consola (en desarrollo o con localStorage tms:medir = 1).
          if (medir()) (window as unknown as { __mapa?: MapaML }).__mapa = m
        }}
      >
        {dia && (
          <>
            <CapaZona poligonos={zona?.poligonos} />
            <CapasPlan plan={plan} pendientesVisibles={pendientesFiltrados} sel={sel} hover={hover} ubicando={ubicando} acciones={accionesMapa} arrastrable={editable} />
            {!menu && !arrastrando && (
              <TarjetaMapa
                destino={hoverDestino}
                ubicacion={hoverUbic}
                jornadas={dia.jornadas}
                planes={plan.planes}
                remitos={hover != null ? (remitosPorDestino.get(hover) ?? []) : []}
                pista={pista}
                margen={{ left: IZQ + MARGEN * 2, right: ocupadoDerecha, top: sel != null ? 178 : 140, bottom: altoTiempo + MARGEN * 2 }}
              />
            )}
          </>
        )}
      </Mapa>

      {/* Izquierda */}
      <Panel className="absolute z-10 flex flex-col overflow-hidden" style={{ top: MARGEN, bottom: MARGEN, left: MARGEN, width: IZQ }}>
        <Encabezado
          fecha={fecha}
          dia={dia}
          plan={plan}
          alNavegar={(f) => navegar(`/planificar/${f}`)}
          alLeerOdoo={puedeEditar ? () => void leerOdoo() : undefined}
          alVerConflicto={() => setConflictoOculto(false)}
        />
        {plan.error && (
          <div className="p-3">
            <MensajeError>{plan.error}</MensajeError>
          </div>
        )}
        {!dia && !plan.error && <Cargando texto="Cargando el plan…" />}
        {dia && (
          <>
            <div className="px-3 pt-2.5">
              <Segmentado
                className="flex w-full [&>button]:flex-1"
                valor={tab}
                alCambiar={setTab}
                opciones={[
                  { valor: 'pendientes', texto: `Pendientes · ${entero(plan.pendientes.length)}` },
                  { valor: 'camiones', texto: `Camiones · ${dia.jornadas.length}` },
                ]}
              />
            </div>
            {tab === 'pendientes' ? (
              <Pendientes
                fecha={fecha}
                todos={plan.pendientes}
                visibles={pendientesFiltrados}
                filtros={filtros}
                setFiltros={setFiltros}
                hover={hover}
                setHover={setHover}
                conectando={editable && jornadaSel ? { color: jornadaSel.color, nombre: jornadaSel.vehiculo.nombre } : null}
                editable={editable}
                alElegir={elegirPendiente}
                alEnfocar={enfocar}
                ubicando={ubicando}
                alUbicar={setUbicando}
                fuera={dia.fueraDelMapa}
                alCorregir={(id) => navegar(`/destinos?d=${id}`)}
              />
            ) : (
              <Camiones dia={dia} vista={plan.vista} planes={plan.planes} sel={sel} editable={plan.editable && puedeEditar} alElegir={setSel} mutar={plan.mutar} />
            )}
          </>
        )}
      </Panel>

      {/* Arriba */}
      {dia && (
        <Barra
          className="absolute z-10"
          resumen={plan.resumen}
          jornadas={dia.jornadas.length}
          editable={plan.editable}
          puedeEditar={puedeEditar}
          estado={dia.plan.estado}
          puedeDeshacer={plan.puedeDeshacer}
          puedeRehacer={plan.puedeRehacer}
          alDeshacer={plan.deshacer}
          alRehacer={plan.rehacer}
          sugiriendo={sugiriendo}
          alSugerir={(m, solo) => void sugerir(m, solo)}
          selNombre={jornadaSel?.vehiculo.nombre ?? null}
          pendientesVisibles={pendientesFiltrados.filter((d) => d.lat != null).length}
          alConfirmar={() => setConfirmar({ fase: 'revisar' })}
          alCodigos={() => setConfirmar({ fase: 'listo' })}
          alBorrador={() => void volverABorrador()}
          hayPropuesta={!!propuesta}
          style={{ top: MARGEN, left: IZQ + MARGEN * 2, right: MARGEN }}
        />
      )}

      {/* Los camiones sobre el mapa */}
      {dia && ubicando == null && !propuesta && (
        <Dock
          className="absolute z-10"
          style={{ top: 92, left: IZQ + MARGEN * 2, right: derecha ? IZQ + MARGEN * 2 : MARGEN }}
          jornadas={dia.jornadas}
          planes={plan.planes}
          sel={sel}
          vueltaActiva={sel != null ? Math.min(vueltaDe(sel), Math.max(0, vueltasSel.length - 1)) + 1 : 1}
          editable={editable}
          optimizando={optimizandoOrden}
          acciones={accionesDock}
          agregar={plan.editable && puedeEditar ? <AgregarCamion dia={dia} mutar={plan.mutar} lado="bottom" disparador={<BotonAgregar />} /> : undefined}
        />
      )}

      {/* Aviso del modo: entre los paneles (el de la propuesta ocupa la derecha); si no entra, en dos renglones. */}
      <AnimatePresence>
        {(ubicando != null || propuesta) && (
          <motion.div
            key={ubicando != null ? 'ubicar' : 'propuesta'}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className="pointer-events-none absolute z-10 flex justify-center"
            style={{ top: 92, left: IZQ + MARGEN * 2, right: propuesta ? ANCHO_PROPUESTA + MARGEN * 2 : derecha ? IZQ + MARGEN * 2 : MARGEN }}
          >
            <div className="vidrio pointer-events-auto flex max-w-full items-center gap-2 rounded-[18px] px-3.5 py-1.5 text-xs leading-snug shadow-flota">
              {ubicando != null ? (
                <>
                  <Crosshair className="size-3.5 shrink-0 text-naranja" />
                  <span className="min-w-0">
                    Tocá el mapa donde queda <b>{plan.destinosPorId.get(ubicando)?.nombre}</b>
                  </span>
                  <Tecla className="shrink-0">Esc</Tecla>
                </>
              ) : (
                <>
                  <span className="size-2 shrink-0 animate-pulse rounded-full bg-celeste" />
                  <span className="min-w-0">Vista previa de la propuesta: nada se guarda hasta que la apliques</span>
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Propuesta */}
      {propuesta && (
        <PanelPropuesta
          className="absolute z-20"
          propuesta={propuesta}
          titulo={infoPropuesta?.p === propuesta ? infoPropuesta.titulo : tituloPropuesta(propuesta.modo, null)}
          sinCambios={infoPropuesta?.p === propuesta && infoPropuesta.sinCambios}
          destinos={plan.destinosPorId}
          alAplicar={aplicarPropuesta}
          alDescartar={plan.descartarPropuesta}
          style={{ top: 92, right: MARGEN }}
        />
      )}

      {/* Derecha */}
      {derecha && !propuesta && (
        <Ruta
          className="absolute z-10"
          jornada={jornadaSel}
          vueltas={vueltasSel}
          plan={plan.planes.get(jornadaSel.id)}
          destinos={plan.destinosPorId}
          remitos={remitosPorDestino}
          vueltaActiva={vueltaDe(jornadaSel.id)}
          editable={editable}
          hover={hover}
          optimizando={optimizandoOrden}
          acciones={accionesRuta}
          rastreador={
            conRastreador ? (
              <ElegirRastreador
                actual={jornadaSel.rastreador ?? null}
                vehiculo={jornadaSel.vehiculo.nombre}
                deshabilitado={!puedeEditar || fecha !== hoyBA()}
                cambiar={(c) => cambiarRastreador(jornadaSel.id, c)}
              />
            ) : undefined
          }
          style={{ top: 92, right: MARGEN, width: IZQ, bottom: altoTiempo + MARGEN * 2 }}
        />
      )}

      {/* Abajo: qué es cada punto (arriba de la línea de tiempo, a la izquierda) y la línea de tiempo */}
      {dia && !arrastrando && <Leyenda className="absolute z-10" style={{ left: IZQ + MARGEN * 2, bottom: altoTiempo + MARGEN * 2 }} />}
      {dia && (
        <LineaTiempo
          className="absolute z-10"
          style={{ left: IZQ + MARGEN * 2, right: MARGEN, bottom: MARGEN }}
          fecha={fecha}
          jornadas={dia.jornadas}
          referencia={dia.referencia}
          planes={plan.planes}
          destinos={plan.destinosPorId}
          sel={sel}
          alElegir={(id) => setSel(id)}
          alEnfocar={enfocar}
          alMedir={setAltoTiempo}
        />
      )}

      {/* Menús y diálogos */}
      {menu && dia && (
        <MenuParada menu={menu} destino={plan.destinosPorId.get(menu.destinoId)} ubicacion={plan.ubic.get(menu.destinoId)} jornadas={dia.jornadas} acciones={accionesMenu} alCerrar={() => setMenu(null)} />
      )}
      {editar != null && dia && dia.jornadas.some((j) => j.id === editar) && (
        <EditarJornada
          jornada={dia.jornadas.find((j) => j.id === editar)!}
          fecha={fecha}
          editable={plan.editable}
          alCerrar={() => setEditar(null)}
          mutar={plan.mutar}
        />
      )}
      {confirmar && dia && (
        <Confirmar
          dia={dia}
          planes={plan.planes}
          fase={confirmar.fase}
          resultado={confirmar.resultado}
          puedeEditar={puedeEditar}
          antesDeConfirmar={plan.guardarYa}
          confirmarPlan={plan.confirmar}
          alConfirmado={async () => {
            await plan.cargar()
          }}
          mutar={plan.mutar}
          rastreadores={fecha === hoyBA() && !!hayRastreadores}
          cambiarRastreador={cambiarRastreador}
          alHojas={(ids, tipo) => setHojas({ ids, tipo })}
          alCerrar={() => setConfirmar(null)}
        />
      )}
      {hojas && <Hojas fecha={fecha} jornadaIds={hojas.ids} tipo={hojas.tipo} alCerrar={() => setHojas(null)} />}
      {plan.conflicto && !conflictoOculto && (
        <Dialogo
          abierto
          alCambiar={(v) => !v && setConflictoOculto(true)}
          titulo={
            <span className="flex items-center gap-2">
              <TriangleAlert className="size-5 text-naranja" /> {plan.conflicto.por ?? 'Otro analista'} cambió el plan
            </span>
          }
          descripcion="Mientras editabas, se guardó otra versión de este plan. ¿Con cuál te quedás?"
          pie={
            <>
              <Boton variante="secundario" onClick={() => void plan.resolverConflicto('suyo')}>
                Ver lo suyo (descarto lo mío)
              </Boton>
              <Boton variante="primario" onClick={() => void plan.resolverConflicto('mio')}>
                Guardar lo mío encima
              </Boton>
            </>
          }
        >
          <p className="text-sm text-suave">Si guardás lo tuyo, se pisa lo que hizo la otra persona en la asignación (los camiones que sumó se mantienen).</p>
        </Dialogo>
      )}
    </div>
  )
}

/**
 * Cómo están los tiempos de viaje: calculándose (se ve lo guardado), estimados en línea recta (el mapa
 * vial no respondió) o sin calcular. En los dos últimos se vuelven a pedir solos; el botón, ya.
 */
function AvisoTiempos({ estado, hayMatriz, alReintentar }: { estado: EstadoMatriz; hayMatriz: boolean; alReintentar: () => void }) {
  if (estado === 'lista' || (estado === 'cargando' && hayMatriz)) return null
  if (estado === 'cargando')
    return (
      <div className="mt-2 flex items-center gap-1.5 text-[11px] text-tenue" aria-live="polite">
        <Loader2 className="size-3 animate-spin" /> Calculando los tiempos de viaje: los números son los del último guardado.
      </div>
    )
  const texto =
    estado === 'estimada'
      ? 'Tiempos estimados en línea recta: el mapa vial no responde. Los vuelvo a pedir solos.'
      : hayMatriz
        ? 'No pude calcular los tiempos de los puntos nuevos: los vuelvo a pedir solos.'
        : 'Sin tiempos de viaje: los números son los del último guardado. Los vuelvo a pedir solos.'
  return (
    <div className="mt-2 flex items-start gap-1.5 rounded-lg bg-naranja/10 px-2.5 py-1.5 text-[11px] text-naranja" aria-live="polite">
      <TriangleAlert className="mt-px size-3.5 shrink-0" />
      <span className="flex-1">{texto}</span>
      <button type="button" className="shrink-0 font-semibold underline-offset-2 hover:underline" onClick={alReintentar}>
        Reintentar
      </button>
    </div>
  )
}

function Encabezado({
  fecha,
  dia,
  plan,
  alNavegar,
  alLeerOdoo,
  alVerConflicto,
}: {
  fecha: string
  dia: PlanDia | null
  plan: ReturnType<typeof usePlan>
  alNavegar: (f: string) => void
  alLeerOdoo?: () => void
  alVerConflicto: () => void
}) {
  const hoy = hoyBA()
  const relativo = fecha === hoy ? 'hoy' : fecha === proximoHabil(hoy, 1) ? 'próximo hábil' : fecha < hoy ? 'pasado' : null
  const estado = dia?.plan.estado
  return (
    <div className="border-b border-borde px-3 pt-3 pb-2.5">
      <div className="flex items-center gap-2">
        <h1 className="font-display text-base font-bold">Planificar</h1>
        {estado && (
          <Insignia tono={estado === 'borrador' ? 'neutro' : estado === 'confirmado' ? 'verde' : 'celeste'}>
            {estado === 'confirmado' && <Lock className="size-3" />}
            {estado === 'borrador' ? 'Borrador' : estado === 'confirmado' ? 'Confirmado' : estado === 'en_curso' ? 'En curso' : 'Cerrado'}
          </Insignia>
        )}
        <div className="flex-1" />
        <IndicadorGuardado estado={plan.guardado} editable={plan.editable} alVerConflicto={alVerConflicto} />
        {alLeerOdoo && (
          <Pista texto="Leer Odoo ahora">
            <Boton tamano="icono" variante="fantasma" className="size-7" onClick={alLeerOdoo} aria-label="Leer Odoo">
              <RefreshCw className="size-3.5" />
            </Boton>
          </Pista>
        )}
      </div>
      <div className="mt-2 flex items-center gap-1">
        <Boton tamano="icono" variante="fantasma" className="size-8" onClick={() => alNavegar(proximoHabil(fecha, -1))} aria-label="Día hábil anterior">
          <ChevronLeft className="size-4" />
        </Boton>
        <label className="relative flex h-8 flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border border-borde bg-superficie-2/60 text-sm font-semibold hover:bg-superficie-2">
          <span className="font-display capitalize">{fechaCorta(fecha)}</span>
          {relativo && <span className="text-[11px] font-normal text-tenue">{relativo}</span>}
          <input
            type="date"
            value={fecha}
            onChange={(e) => e.target.value && alNavegar(e.target.value)}
            className="absolute inset-0 cursor-pointer opacity-0"
            aria-label="Elegir fecha"
          />
        </label>
        <Boton tamano="icono" variante="fantasma" className="size-8" onClick={() => alNavegar(proximoHabil(fecha, 1))} aria-label="Próximo día hábil">
          <ChevronRight className="size-4" />
        </Boton>
      </div>
      {dia && <AvisoTiempos estado={plan.estadoMatriz} hayMatriz={!!plan.matriz} alReintentar={() => void plan.cargarMatriz()} />}
      {dia?.plan.historico && dia.referencia.length > 0 && (
        <div className="mt-2 flex gap-1.5 rounded-lg bg-celeste/10 px-2.5 py-1.5 text-[11px] text-celeste">
          <History className="mt-px size-3.5 shrink-0" />
          <span>
            Este día ya tiene {dia.referencia.length} {dia.referencia.length === 1 ? 'citación' : 'citaciones'} en Odoo: las ves de referencia en Camiones y en la línea de tiempo. Podés armar el plan igual.
          </span>
        </div>
      )}
      {estado && estado !== 'borrador' && (
        <div className="mt-2 rounded-lg bg-verde/10 px-2.5 py-1.5 text-[11px] text-verde">
          {dia?.plan.confirmadoPor ? `Confirmado por ${dia.plan.confirmadoPor}. ` : ''}Para cambiarlo, volvelo a borrador.
        </div>
      )}
    </div>
  )
}

function IndicadorGuardado({ estado, editable, alVerConflicto }: { estado: string; editable: boolean; alVerConflicto: () => void }) {
  if (!editable) return null
  const cfg: Record<string, { icono: React.ReactNode; texto: string; clase: string }> = {
    guardado: { icono: <CloudCheck className="size-3.5" />, texto: 'Guardado', clase: 'text-tenue' },
    pendiente: { icono: <Loader2 className="size-3.5 animate-spin" />, texto: 'Guardando…', clase: 'text-tenue' },
    guardando: { icono: <Loader2 className="size-3.5 animate-spin" />, texto: 'Guardando…', clase: 'text-tenue' },
    error: { icono: <CloudOff className="size-3.5" />, texto: 'Sin guardar', clase: 'text-rojo' },
    conflicto: { icono: <TriangleAlert className="size-3.5" />, texto: 'Conflicto', clase: 'text-naranja' },
  }
  const c = cfg[estado] ?? cfg.guardado
  if (estado === 'conflicto')
    return (
      <button onClick={alVerConflicto} className={cn('inline-flex items-center gap-1 text-[11px] font-medium hover:underline', c.clase)}>
        {c.icono}
        Conflicto: resolver
      </button>
    )
  return (
    <span className={cn('inline-flex items-center gap-1 text-[11px]', c.clase)} aria-live="polite">
      {c.icono}
      {c.texto}
    </span>
  )
}
