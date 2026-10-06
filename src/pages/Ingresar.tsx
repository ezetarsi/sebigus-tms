/**
 * Ingreso. Fondo: un mapa de rutas de neón que se dibujan solas (SVG animado), con la marca de Sebigus.
 * Primero se dibujan las cuatro; después, de a una por vez y en loop, cada ruta se va (la cola alcanza a la
 * punta) y se vuelve a dibujar como un camión que la recorre: sus paradas se apagan cuando pasa la cola y se
 * encienden con un destello cuando pasa la punta.
 */
import { motion, useReducedMotion } from 'motion/react'
import { ArrowRight, KeyRound, User } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useSesion } from '@/lib/auth'
import { Boton } from '@/ui/Boton'
import { Campo } from '@/ui/Campo'
import { MensajeError } from '@/ui/Estados'

const RUTAS = [
  { d: 'M60 520 C 180 420, 260 470, 340 360 S 520 260, 640 300 S 840 180, 980 140', color: '#df1484', delay: 0 },
  { d: 'M40 220 C 160 260, 220 180, 360 220 S 560 380, 700 340 S 900 420, 1020 380', color: '#00a8e2', delay: 0.4 },
  { d: 'M120 640 C 240 560, 380 620, 460 520 S 620 520, 760 560 S 920 620, 1040 560', color: '#41ab34', delay: 0.8 },
  { d: 'M200 80 C 300 160, 420 100, 520 180 S 700 120, 820 200 S 960 260, 1060 240', color: '#f08a01', delay: 1.2 },
]

/** Cuánto tarda cada ruta en dibujarse la primera vez. */
const ENTRADA_S = 2.6
/** Desde que arranca la página hasta la primera vuelta: que terminen de entrar todas y se luzcan un momento. */
const PRIMERA_VUELTA_MS = 5200
/** Lo que dura una vuelta (irse y volver a dibujarse) y la pausa hasta la de la ruta siguiente. */
const VUELTA_S = 4.4
const PAUSA_MS = 350

/**
 * Una vuelta, en fracciones de VUELTA_S: hasta SE_FUE la cola persigue a la punta y sale por el final; se
 * apaga el puntito que deja el remate redondo, salta al principio sin verse, reaparece en ARRANCA y la punta
 * recorre la ruta hasta LLEGA (a velocidad pareja, como un camión); de LLEGA al final queda quieta.
 */
const SE_FUE = 0.36
const ARRANCA = 0.42
const LLEGA = 0.9
const TIEMPOS_VUELTA = [0, SE_FUE, 0.38, 0.4, ARRANCA, LLEGA, 1]
const VUELTA = {
  pathLength: [1, 0, 0, 0, 0.01, 1, 1],
  pathOffset: [0, 1, 1, 0, 0, 0, 0],
  opacity: [1, 1, 0, 0, 1, 1, 1],
}
const QUIETA = { pathLength: 1, pathOffset: 0, opacity: 1 }

/** Las paradas de una ruta: el principio y el final de cada tramo, y qué fracción del largo llevan recorrida. */
function paradasDe(d: string): { x: number; y: number; f: number }[] {
  const tramos = d.split(/(?=[CS])/)
  const largo = (sub: string) => {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    p.setAttribute('d', sub)
    return p.getTotalLength()
  }
  let total = 0
  try {
    total = largo(d)
  } catch {
    /* sin medición: tramos parejos */
  }
  return tramos.map((_, k) => {
    const [x, y] = (tramos[k].match(/-?\d+ -?\d+(?=\s*$)/)?.[0] ?? '0 0').split(' ').map(Number)
    const f = k === 0 ? 0 : total > 0 ? largo(tramos.slice(0, k + 1).join('')) / total : k / (tramos.length - 1)
    return { x, y, f }
  })
}

/** Tiempos (fracciones de la vuelta) estrictamente crecientes, que terminan en 1. */
function crecientes(t: number[]): number[] {
  const r = t.map((v) => Math.min(Math.max(v, 0), 1))
  for (let i = 1; i < r.length; i++) r[i] = Math.max(r[i], r[i - 1] + 0.001)
  r[r.length - 1] = 1
  for (let i = r.length - 2; i > 0; i--) r[i] = Math.min(r[i], r[i + 1] - 0.001)
  return r
}

function RutaNeon({ ruta, activa, alTerminar }: { ruta: (typeof RUTAS)[number]; activa: boolean; alTerminar: () => void }) {
  const paradas = useMemo(() => paradasDe(ruta.d), [ruta.d])
  const trazo = {
    initial: { pathLength: 0, pathOffset: 0, opacity: 0 },
    animate: activa ? VUELTA : QUIETA,
    transition: activa ? { duration: VUELTA_S, times: TIEMPOS_VUELTA, ease: 'linear' as const } : { duration: ENTRADA_S, delay: ruta.delay, ease: 'easeInOut' as const },
  }
  return (
    <g>
      <g filter="url(#neon)">
        <motion.path d={ruta.d} fill="none" stroke={ruta.color} strokeWidth={3.5} strokeLinecap="round" {...trazo} onAnimationComplete={() => activa && alTerminar()} />
        {/* El núcleo blanco del tubo de neón. */}
        <motion.path d={ruta.d} fill="none" stroke="#ffffff" strokeOpacity={0.7} strokeWidth={1.1} strokeLinecap="round" {...trazo} />
      </g>
      {paradas.map((p, k) => {
        // Cuándo pasa la cola (se apaga) y cuándo vuelve la punta (se enciende con un destello). Todo 'linear': la
        // opacidad va por la Web Animations API, que aplica la curva a la vuelta entera y no a cada tramo (con
        // 'easeOut' los destellos se adelantaban a la punta); la forma del pulso la dan los fotogramas.
        const sale = SE_FUE * p.f
        const vuelve = ARRANCA + (LLEGA - ARRANCA) * p.f
        const tiempos = crecientes([0, sale, sale + 0.025, vuelve, vuelve + 0.025, vuelve + 0.07, 1])
        const onda = crecientes([0, vuelve, vuelve + 0.001, vuelve + Math.min(0.12, 0.99 - vuelve), 1])
        return (
          <g key={k}>
            <motion.circle
              cx={p.x}
              cy={p.y}
              r={5}
              fill={ruta.color}
              filter="url(#neon)"
              initial={{ scale: 0, opacity: 0 }}
              animate={activa ? { scale: [1, 1, 0.5, 0.5, 1.9, 1, 1], opacity: [1, 1, 0.2, 0.2, 1, 1, 1] } : { scale: 1, opacity: 1 }}
              transition={
                activa
                  ? { duration: VUELTA_S, times: tiempos, ease: 'linear' }
                  : { delay: ruta.delay + 0.5 + k * 0.45, type: 'spring', stiffness: 260, damping: 16 }
              }
            />
            {/* La onda que sale de la parada cuando la punta pasa por ella. */}
            {activa && (
              <motion.circle
                cx={p.x}
                cy={p.y}
                fill="none"
                stroke={ruta.color}
                strokeWidth={2}
                initial={{ r: 5, opacity: 0 }}
                animate={{ r: [5, 5, 5, 24, 24], opacity: [0, 0, 0.9, 0, 0] }}
                transition={{ duration: VUELTA_S, times: onda, ease: 'linear' }}
              />
            )}
          </g>
        )
      })}
    </g>
  )
}

/** Cuál ruta da su vuelta ahora (null mientras entran todas, o si la persona prefiere menos movimiento). */
function useRutaActiva(): [number | null, (i: number) => void] {
  const quieto = useReducedMotion()
  const [activa, setActiva] = useState<number | null>(null)
  const siguiente = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    if (quieto) return
    const t = setTimeout(() => setActiva(0), PRIMERA_VUELTA_MS)
    return () => {
      clearTimeout(t)
      clearTimeout(siguiente.current)
    }
  }, [quieto])
  const terminar = (i: number) => {
    clearTimeout(siguiente.current)
    siguiente.current = setTimeout(() => setActiva((i + 1) % RUTAS.length), PAUSA_MS)
  }
  return [activa, terminar]
}

export function Ingresar() {
  const [activa, terminoLaVuelta] = useRutaActiva()
  const { ingresar } = useSesion()
  const [usuario, setUsuario] = useState('')
  const [contrasena, setContrasena] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [enviando, setEnviando] = useState(false)

  const enviar = async (e: FormEvent) => {
    e.preventDefault()
    setEnviando(true)
    setError(null)
    try {
      await ingresar(usuario, contrasena)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setEnviando(false)
    }
  }

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[#0f1117]" data-theme="dark">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1080 700" preserveAspectRatio="xMidYMid slice" aria-hidden>
        <defs>
          <pattern id="grilla" width="36" height="36" patternUnits="userSpaceOnUse">
            <path d="M36 0H0V36" fill="none" stroke="rgb(255 255 255 / 0.035)" strokeWidth="1" />
          </pattern>
          {/* Neón: un halo cercano y otro ancho debajo del trazo (la región cubre todo el lienzo para que no se corte). */}
          <filter id="neon" filterUnits="userSpaceOnUse" x="-60" y="-60" width="1200" height="820">
            <feGaussianBlur in="SourceGraphic" stdDeviation="9" result="ancho" />
            <feGaussianBlur in="SourceGraphic" stdDeviation="3" result="cerca" />
            <feMerge>
              <feMergeNode in="ancho" />
              <feMergeNode in="ancho" />
              <feMergeNode in="cerca" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <rect width="1080" height="700" fill="url(#grilla)" />
        {RUTAS.map((r, i) => (
          <RutaNeon key={r.d} ruta={r} activa={activa === i} alTerminar={() => terminoLaVuelta(i)} />
        ))}
      </svg>
      {/* Viñeta suave: oscurece los bordes sin apagar las rutas. */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_0%,transparent_45%,rgb(15_17_23/0.7)_100%)]" />

      <motion.form
        onSubmit={enviar}
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
        className="vidrio relative z-10 w-[min(92vw,400px)] rounded-3xl p-8 text-[#e8e8ef] shadow-flota"
      >
        <div className="mb-7 flex flex-col items-center gap-3 text-center">
          <img src="/logo-sebigus.png" alt="Sebigus" className="h-14 w-auto drop-shadow-[0_6px_20px_rgb(223_20_132/0.35)]" />
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">TMS</h1>
            <p className="mt-1 text-sm text-[#a9abb9]">Rutas, transportes, tiempos y costos de cada envío</p>
          </div>
          <span className="confeti h-1 w-16 rounded-full" />
        </div>
        <div className="space-y-3">
          <Campo icono={<User className="size-4" />} placeholder="Usuario" autoComplete="username" autoFocus value={usuario} onChange={(e) => setUsuario(e.target.value)} />
          <Campo icono={<KeyRound className="size-4" />} placeholder="Contraseña" type="password" autoComplete="current-password" value={contrasena} onChange={(e) => setContrasena(e.target.value)} />
          {error && <MensajeError>{error}</MensajeError>}
          <Boton type="submit" variante="primario" tamano="lg" className="w-full justify-center" cargando={enviando} disabled={!usuario || !contrasena}>
            Ingresar <ArrowRight className="size-4" />
          </Boton>
        </div>
        <p className="mt-6 text-center text-xs text-[#737688]">
          ¿Sos chofer? Entrá con el código de tu jornada en <a className="text-celeste hover:underline" href="/chofer">/chofer</a>
        </p>
      </motion.form>
    </div>
  )
}
