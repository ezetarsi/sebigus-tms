/**
 * Ingreso. Fondo: un mapa de rutas que se dibujan solas (SVG animado), con la marca de Sebigus.
 */
import { motion } from 'motion/react'
import { ArrowRight, KeyRound, User } from 'lucide-react'
import { useState, type FormEvent } from 'react'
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

export function Ingresar() {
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
      <svg className="absolute inset-0 h-full w-full opacity-70" viewBox="0 0 1080 700" preserveAspectRatio="xMidYMid slice" aria-hidden>
        <defs>
          <pattern id="grilla" width="36" height="36" patternUnits="userSpaceOnUse">
            <path d="M36 0H0V36" fill="none" stroke="rgb(255 255 255 / 0.035)" strokeWidth="1" />
          </pattern>
          <filter id="brillo">
            <feGaussianBlur stdDeviation="4" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <rect width="1080" height="700" fill="url(#grilla)" />
        {RUTAS.map((r) => (
          <g key={r.d} filter="url(#brillo)">
            <motion.path
              d={r.d}
              fill="none"
              stroke={r.color}
              strokeWidth={3}
              strokeLinecap="round"
              initial={{ pathLength: 0, opacity: 0 }}
              animate={{ pathLength: 1, opacity: 0.9 }}
              transition={{ duration: 2.6, delay: r.delay, ease: 'easeInOut' }}
            />
          </g>
        ))}
        {RUTAS.flatMap((r, i) =>
          r.d
            .match(/-?\d+ -?\d+(?=\s*(S|C|$))/g)
            ?.slice(0, 4)
            .map((p, k) => {
              const [x, y] = p.split(' ').map(Number)
              return (
                <motion.circle
                  key={`${i}-${k}`}
                  cx={x}
                  cy={y}
                  r={5}
                  fill={r.color}
                  initial={{ scale: 0, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ delay: r.delay + 0.5 + k * 0.45, type: 'spring', stiffness: 260, damping: 16 }}
                />
              )
            }) ?? [],
        )}
      </svg>
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_0%,#0f1117_75%)]" />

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
