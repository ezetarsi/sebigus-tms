/**
 * El corazón de En vivo (/api/vivo, Server-Sent Events), sin React ni la página: lo usa la pestaña
 * (src/lib/vivo.ts) y también el SharedWorker que comparten todas las pestañas (src/lib/vivo.worker.ts).
 *
 * Tres piezas:
 *   - conectarVivo: UNA conexión (EventSource) a unos canales; se reconecta sola y se reabre si queda colgada.
 *   - crearCentralVivo: junta los canales que piden muchos suscriptores en UNA conexión (cuenta cuántos
 *     piden cada canal y la reabre cuando cambia el conjunto, sin perder ni repetir lo que llega en el cambio).
 *   - crearConcentrador + crearClienteVivo: cada pestaña junta lo que piden sus pantallas y se lo pide a la
 *     central (la del SharedWorker, una para todas las pestañas; o una propia si el navegador no tiene).
 *
 * Por qué: con HTTP/1.1 el navegador abre a lo sumo 6 conexiones por servidor, compartidas por TODAS las
 * pestañas. Con un stream por pieza, Planificar + Destinos + En vivo ya las agotaban; con uno por pestaña,
 * 6 pestañas. Con el SharedWorker es uno para todo el navegador, abra las pestañas que abra.
 */

export type EventoVivo = { canal: string; tipo: string; datos: unknown; origen?: string }

/** Cuánto esperar antes del reintento número `n` (0, 1, 2…). */
export function esperaReintento(n: number): number {
  return Math.min(60_000, 3_000 * 2 ** Math.max(0, n))
}

/** El servidor manda un latido cada 25 s: si en 60 s no llegó nada, la conexión quedó colgada (sin avisar) y se reabre. */
export const CONEXION_COLGADA_MS = 60_000

/** El servidor atiende hasta 10 canales por conexión (server/rutas/vivo.ts). */
export const MAX_CANALES = 10

/**
 * `conexion` (opcional): true cada vez que el servidor da señales de vida (al conectar, con cada evento y
 * con el latido de cada 25 s); false cuando se corta. Para mostrar si de verdad está "en directo".
 */
export type AlVivo = { recibir: (e: EventoVivo) => void; conexion?: (abierta: boolean) => void }

/**
 * La conexión en sí: abre el stream, lo reabre si se corta (3 s, 6 s, 12 s… hasta 1 min) o si se cuelga
 * sin avisar, y devuelve cómo cerrarlo. EventSource no dice por qué falló: si la sesión se cerró, quien
 * escucha `conexion(false)` lo averigua (la pestaña pregunta /api/auth/yo, ver crearClienteVivo).
 */
export function conectarVivo(clave: string, al: AlVivo): () => void {
  let es: EventSource | null = null
  let reintento: ReturnType<typeof setTimeout> | null = null
  let cerrado = false
  let fallos = 0
  let ultimaSenal = Date.now()
  const vida = () => {
    ultimaSenal = Date.now()
    al.conexion?.(true)
  }
  const abrir = () => {
    reintento = null
    ultimaSenal = Date.now()
    es = new EventSource(`/api/vivo?canales=${encodeURIComponent(clave)}`)
    es.addEventListener('hola', () => {
      fallos = 0
      vida()
    })
    es.addEventListener('latido', vida)
    es.addEventListener('evento', (m) => {
      vida()
      try {
        al.recibir(JSON.parse((m as MessageEvent).data))
      } catch {
        /* evento mal formado */
      }
    })
    es.onerror = () => {
      al.conexion?.(false)
      es?.close()
      if (cerrado) return
      reintento = setTimeout(abrir, esperaReintento(fallos++))
    }
  }
  abrir()
  // Un corte que no llega como error (un proxy que deja la conexión abierta, la red que se cae a medias): se reabre.
  const vigia = setInterval(() => {
    if (cerrado || reintento || Date.now() - ultimaSenal < CONEXION_COLGADA_MS) return
    al.conexion?.(false)
    es?.close()
    abrir()
  }, 10_000)
  return () => {
    cerrado = true
    clearInterval(vigia)
    if (reintento) clearTimeout(reintento)
    es?.close()
  }
}

/**
 * Más de MAX_CANALES canales (muchas pestañas de Planificar con días distintos, por ejemplo): el servidor
 * descartaría los que sobran sin avisar, así que se reparten en tandas de a MAX_CANALES, una conexión cada
 * una. Para quien escucha es una sola: está abierta cuando todas lo están, y se cortó si se corta alguna.
 * Con MAX_CANALES o menos (lo de siempre) es la conexión de `conectar`, sin nada en el medio.
 */
export function conectarEnTandas(conectar: typeof conectarVivo, max = MAX_CANALES): typeof conectarVivo {
  return (clave, al) => {
    const canales = clave.split(',')
    if (canales.length <= max) return conectar(clave, al)
    const tandas: string[] = []
    for (let i = 0; i < canales.length; i += max) tandas.push(canales.slice(i, i + max).join(','))
    const abiertas = tandas.map(() => false)
    const cerrar = tandas.map((t, i) =>
      conectar(t, {
        recibir: al.recibir,
        conexion: (a) => {
          abiertas[i] = a
          if (!a) al.conexion?.(false)
          else if (abiertas.every(Boolean)) al.conexion?.(true)
        },
      }),
    )
    return () => cerrar.forEach((c) => c())
  }
}

// ── La central: muchos suscriptores, una conexión ────────────────────────────────────────────────

/** Cuánto se espera para juntar los cambios de suscripciones (al cambiar de pantalla se van unas piezas y vienen otras). */
export const DEMORA_JUNTAR_MS = 40
/** Después de cambiar de conexión, durante cuánto se descarta lo que llega repetido por la vieja y la nueva. */
export const VENTANA_REPETIDOS_MS = 3_000
/** Cuánto se espera a que la conexión nueva salude antes de cerrar la vieja de todos modos. */
export const PLAZO_TRASPASO_MS = 1_500
/**
 * Cuando ya nadie pide nada, cuánto queda abierta la conexión antes de cerrarse: al cambiar de pantalla la
 * nueva tarda un poco en montarse (se baja su código) y casi siempre vuelve a pedir lo mismo ("pedidos").
 * Al salir de la página (pagehide) se cierra ya, sin esperar.
 */
export const ESPERA_SIN_PEDIDOS_MS = 2_000

type Fuente = { id: number; clave: string; canales: ReadonlySet<string>; cerrar: () => void; saludo: boolean; abierta: boolean }
type Suscriptor = { canales: ReadonlySet<string>; al: AlVivo }

export type CentralVivo = {
  /** Se suscribe a esos canales; devuelve cómo desuscribirse. */
  suscribir: (canales: string[], al: AlVivo) => () => void
  /** Cierra la conexión (la página se va o queda guardada en el bfcache). */
  pausar: () => void
  /** La vuelve a abrir (la página volvió). */
  reanudar: () => void
  /** Para los tests y para mirar desde la consola: los canales que se piden y cuántas conexiones hay. */
  estado: () => { clave: string | null; conexiones: number; pausada: boolean }
}

/**
 * Junta los canales de todos sus suscriptores en una conexión. Si cambia el conjunto (se entra a otra
 * pantalla), abre la conexión nueva y recién cierra la vieja cuando la nueva saluda: no se pierde nada en
 * el cambio (lo que llega repetido por las dos en ese ratito se reparte una sola vez). Si la nueva tarda en
 * saludar (con HTTP/1.1 puede estar esperando justo la conexión que ocupa la vieja), la vieja se cierra
 * igual a los PLAZO_TRASPASO_MS.
 */
export function crearCentralVivo({ conectar: conectarUna = conectarVivo, demoraMs = DEMORA_JUNTAR_MS } = {}): CentralVivo {
  const conectar = conectarEnTandas(conectarUna)
  const suscriptores = new Set<Suscriptor>()
  const cuenta = new Map<string, number>()
  let actual: Fuente | null = null
  /** La conexión anterior, mientras la nueva todavía no saludó. */
  let saliente: Fuente | null = null
  let pausada = false
  let programada: ReturnType<typeof setTimeout> | null = null
  let plazoTraspaso: ReturnType<typeof setTimeout> | null = null
  /** Nadie pide nada: la conexión se cierra cuando vence (si no vuelve a pedir alguien antes). */
  let sinPedidos: ReturnType<typeof setTimeout> | null = null
  let ids = 0
  /** Lo que llegó durante un cambio de conexión, para no repartirlo dos veces. */
  let repetidos: { vistos: Map<string, number>; hasta: number } | null = null

  const avisar = (abierta: boolean) => {
    for (const s of [...suscriptores]) s.al.conexion?.(abierta)
  }

  const repartir = (f: Fuente, e: EventoVivo) => {
    if (repetidos) {
      if (!saliente && Date.now() > repetidos.hasta) repetidos = null
      else {
        const k = JSON.stringify(e)
        const de = repetidos.vistos.get(k)
        if (de != null && de !== f.id) {
          repetidos.vistos.delete(k)
          return
        }
        repetidos.vistos.set(k, f.id)
      }
    }
    for (const s of [...suscriptores]) if (s.canales.has(e.canal) && suscriptores.has(s)) s.al.recibir(e)
  }

  const cerrarSaliente = () => {
    if (plazoTraspaso) clearTimeout(plazoTraspaso)
    plazoTraspaso = null
    if (!saliente) return
    saliente.cerrar()
    saliente = null
    if (repetidos) repetidos.hasta = Date.now() + VENTANA_REPETIDOS_MS
  }

  const abrir = (clave: string): Fuente => {
    const f: Fuente = { id: ++ids, clave, canales: new Set(clave.split(',')), cerrar: () => {}, saludo: false, abierta: false }
    f.cerrar = conectar(clave, {
      recibir: (e) => repartir(f, e),
      conexion: (abierta) => {
        f.abierta = abierta
        if (f === actual) {
          if (abierta && !f.saludo) {
            f.saludo = true
            cerrarSaliente()
          }
          // Si la nueva todavía no anda pero la vieja sí, no se avisa que se cortó.
          if (abierta || !saliente?.abierta) avisar(abierta)
        } else if (f === saliente) {
          if (abierta) avisar(true)
          else cerrarSaliente()
        }
      },
    })
    return f
  }

  const cerrarTodo = () => {
    if (sinPedidos) clearTimeout(sinPedidos)
    sinPedidos = null
    const habia = !!(actual?.abierta || saliente?.abierta)
    actual?.cerrar()
    actual = null
    cerrarSaliente()
    repetidos = null
    if (habia) avisar(false)
  }

  const revisar = () => {
    programada = null
    const canales = [...cuenta.keys()].sort()
    const clave = canales.join(',')
    if (pausada) return cerrarTodo()
    if (!clave) {
      if (!actual && !saliente) return
      sinPedidos ??= setTimeout(() => {
        sinPedidos = null
        if (!cuenta.size) cerrarTodo()
      }, ESPERA_SIN_PEDIDOS_MS)
      return
    }
    if (sinPedidos) clearTimeout(sinPedidos)
    sinPedidos = null
    if (actual?.clave === clave) return
    // La que andaba queda hasta que la nueva salude; una que nunca llegó a andar se cierra ya.
    if (actual?.saludo) {
      cerrarSaliente()
      saliente = actual
      repetidos = { vistos: new Map(), hasta: Infinity }
      plazoTraspaso = setTimeout(cerrarSaliente, PLAZO_TRASPASO_MS)
    } else actual?.cerrar()
    actual = abrir(clave)
  }

  const programar = () => {
    if (programada) return
    programada = setTimeout(revisar, demoraMs)
  }

  return {
    suscribir(canales, al) {
      const s: Suscriptor = { canales: new Set(canales.filter(Boolean)), al }
      suscriptores.add(s)
      let cambia = false
      for (const c of s.canales) {
        const n = cuenta.get(c) ?? 0
        cuenta.set(c, n + 1)
        if (!n) cambia = true
      }
      if (cambia) programar()
      // La conexión que anda ya trae estos canales (otra pieza los pedía, o la pantalla anterior): en directo desde ya.
      const ya = actual
      if (ya?.abierta && !pausada && [...s.canales].every((c) => ya.canales.has(c))) al.conexion?.(true)
      return () => {
        if (!suscriptores.delete(s)) return
        for (const c of s.canales) {
          const n = (cuenta.get(c) ?? 1) - 1
          if (n > 0) cuenta.set(c, n)
          else {
            cuenta.delete(c)
            programar()
          }
        }
      }
    },
    pausar() {
      pausada = true
      if (programada) clearTimeout(programada)
      programada = null
      cerrarTodo()
    },
    reanudar() {
      if (!pausada) return
      pausada = false
      revisar()
    },
    estado: () => ({ clave: actual?.clave ?? null, conexiones: (actual ? 1 : 0) + (saliente ? 1 : 0), pausada }),
  }
}

// ── Entre la pestaña y la central (la del SharedWorker o una propia) ──────────────────────────────

/** De la central a la pestaña: un evento de sus canales, o si la conexión anda. */
export type MensajeVivo = { t: 'e'; e: EventoVivo } | { t: 'c'; a: boolean }
/**
 * Lo primero que el SharedWorker le dice a cada pestaña: que arrancó y si puede abrir la conexión desde ahí
 * (`puede`: hay EventSource adentro del worker; algunos navegadores, como Safari, no lo tienen).
 */
export type SaludoWorker = { t: 'listo'; puede: boolean }
/** De la pestaña a la central: "estos son todos los canales que quiero ahora" (vacío = ninguno). */
export type PedidoVivo = { t: 'canales'; canales: string[] }

/**
 * Cuánto espera la pestaña el saludo del SharedWorker. Si no llega (el worker no arrancó y el navegador no
 * avisó del error), la pestaña sigue con una conexión propia en vez de quedarse "conectando…" para siempre.
 */
export const ESPERA_WORKER_MS = 8_000

/** Cada cuánto la pestaña le repite al SharedWorker sus canales, para que sepa que sigue ahí. */
export const LATIDO_PESTANA_MS = 30_000
/**
 * Una pestaña que no dio señales en este tiempo se dio por cerrada (se descartó o se colgó sin pasar por
 * pagehide) y sus canales se sueltan. Holgado: Chrome demora los relojes de las pestañas de fondo hasta
 * una vez por minuto.
 */
export const PESTANA_PERDIDA_MS = 5 * 60_000

export type PuertoVivo = { recibir: (m: PedidoVivo) => void }
export type ConcentradorVivo = ((enviar: (m: MensajeVivo) => void) => PuertoVivo) & {
  /** Cuántas pestañas piden algo ahora (para mirar desde la consola del worker). */
  pestanas: () => number
}

/**
 * Lo que corre al lado de la central: cada pestaña es un "puerto" que pide su conjunto de canales y recibe
 * lo suyo. Al cambiar el conjunto de una pestaña se suscribe al nuevo antes de soltar el viejo, así un
 * canal que sigue no queda en cero (no se reabre la conexión por nada). Con `perdidaMs` finito, a las
 * pestañas que dejan de dar señales se les sueltan los canales.
 */
export function crearConcentrador(central: CentralVivo, { perdidaMs = PESTANA_PERDIDA_MS } = {}): ConcentradorVivo {
  type Puerto = { clave: string; quitar: (() => void) | null; visto: number; enviar: (m: MensajeVivo) => void }
  const vivos = new Set<Puerto>()
  const conCanales = new Set<Puerto>()
  let barrido: ReturnType<typeof setInterval> | null = null

  const pedir = (p: Puerto, canales: string[]) => {
    const lista = [...new Set(canales.filter(Boolean))].sort()
    const clave = lista.join(',')
    if (clave === p.clave) return
    p.clave = clave
    if (clave) conCanales.add(p)
    else conCanales.delete(p)
    const antes = p.quitar
    p.quitar = lista.length ? central.suscribir(lista, { recibir: (e) => p.enviar({ t: 'e', e }), conexion: (a) => p.enviar({ t: 'c', a }) }) : null
    antes?.()
  }

  const barrer = () => {
    const ahora = Date.now()
    for (const p of vivos)
      if (ahora - p.visto > perdidaMs) {
        vivos.delete(p)
        pedir(p, [])
      }
    if (!vivos.size && barrido) {
      clearInterval(barrido)
      barrido = null
    }
  }

  const conectar = (enviar: (m: MensajeVivo) => void): PuertoVivo => {
    const p: Puerto = { clave: '', quitar: null, visto: Date.now(), enviar }
    return {
      recibir(m) {
        p.visto = Date.now()
        if (Number.isFinite(perdidaMs) && !vivos.has(p)) {
          vivos.add(p)
          barrido ??= setInterval(barrer, Math.min(60_000, perdidaMs / 2))
        }
        if (m?.t === 'canales' && Array.isArray(m.canales)) pedir(p, m.canales)
      },
    }
  }
  return Object.assign(conectar, { pestanas: () => conCanales.size })
}

/** Por dónde la pestaña le pide sus canales a la central. */
export type TransporteVivo = {
  pedir: (canales: string[]) => void
  /** La página se va o queda en el bfcache: soltar ya (ahí los relojes no corren). */
  pausar: () => void
  /** La página volvió: pedir de nuevo lo último que se pidió. */
  reanudar: () => void
}

/**
 * La pestaña: junta lo que piden sus pantallas y piezas (cuenta cuántos piden cada canal), se lo pide a la
 * central por el transporte y le reparte a cada una lo de sus canales. Si la conexión se corta, avisa con
 * `alCortarse` (para fijarse si la sesión sigue).
 */
export function crearClienteVivo(abrirTransporte: (recibir: (m: MensajeVivo) => void) => TransporteVivo, { alCortarse }: { alCortarse?: () => void } = {}): CentralVivo {
  const suscriptores = new Set<Suscriptor>()
  const cuenta = new Map<string, number>()
  /** Lo que piden ahora las pantallas, y lo último que se le pidió al transporte. */
  let pedido = ''
  let enviado = ''
  let abierta = false
  let pausada = false

  const avisar = (a: boolean) => {
    for (const s of [...suscriptores]) s.al.conexion?.(a)
  }

  const transporte = abrirTransporte((m) => {
    if (pausada) return
    if (m.t === 'e') {
      for (const s of [...suscriptores]) if (s.canales.has(m.e.canal) && suscriptores.has(s)) s.al.recibir(m.e)
    } else if (m.t === 'c' && pedido) {
      abierta = m.a
      avisar(m.a)
      if (!m.a) alCortarse?.()
    }
  })

  const revisar = () => {
    const canales = [...cuenta.keys()].sort()
    const clave = canales.join(',')
    pedido = clave
    if (!clave && abierta) {
      abierta = false
      avisar(false)
    }
    if (pausada || clave === enviado) return
    enviado = clave
    transporte.pedir(canales)
  }

  return {
    suscribir(canales, al) {
      const s: Suscriptor = { canales: new Set(canales.filter(Boolean)), al }
      suscriptores.add(s)
      let cambia = false
      for (const c of s.canales) {
        const n = cuenta.get(c) ?? 0
        cuenta.set(c, n + 1)
        if (!n) cambia = true
      }
      if (cambia) revisar()
      else if (abierta && !pausada) al.conexion?.(true)
      return () => {
        if (!suscriptores.delete(s)) return
        let cambio = false
        for (const c of s.canales) {
          const n = (cuenta.get(c) ?? 1) - 1
          if (n > 0) cuenta.set(c, n)
          else {
            cuenta.delete(c)
            cambio = true
          }
        }
        if (cambio) revisar()
      }
    },
    pausar() {
      if (pausada) return
      pausada = true
      transporte.pausar()
      if (abierta) {
        abierta = false
        avisar(false)
      }
    },
    reanudar() {
      if (!pausada) return
      pausada = false
      transporte.reanudar()
      // Si mientras estaba guardada cambió lo que se pide (raro), va lo de ahora.
      revisar()
    },
    estado: () => ({ clave: pedido || null, conexiones: pedido && !pausada ? 1 : 0, pausada }),
  }
}
