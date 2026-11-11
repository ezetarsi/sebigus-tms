/**
 * Entrada del chofer: el código de 6 dígitos de su jornada (se lo da logística, o viene en el QR
 * como ?codigo=). Teclado numérico propio y enorme: no aparece el teclado del teléfono. El QR de la hoja de
 * ruta también se escanea desde acá (Escaner.tsx): carga el código y entra solo.
 */
import { CloudUpload, Delete, Loader2, ScanQrCode, Server, TriangleAlert, WifiOff } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { configurarServidor, esSinConexion, ingresar, servidorConfigurado, type Sesion } from './conexion'
import { CamaraQr, escanearNativo, hayEscaner } from './Escaner'
import { esNativo } from './nativo'
import { codigoDelQr } from './qr'
import { BotonGrande, CampoGrande, Hoja, vibrar } from './ui'

const CLAVE_NOMBRE = 'tms:chofer:nombre'

export function PantallaCodigo({
  inicial,
  aviso,
  alEntrar,
  sinEnviar = 0,
  noRecibidas = 0,
}: {
  inicial?: string | null
  aviso?: string | null
  alEntrar: (s: Sesion) => void
  /** Lo que quedó de la jornada anterior y se sigue mandando solo. */
  sinEnviar?: number
  /** Lo de antes que logística no recibió: se ve (con el motivo) al entrar a una jornada. */
  noRecibidas?: number
}) {
  const [codigo, setCodigo] = useState((inicial ?? '').replace(/\D/g, '').slice(0, 6))
  const [nombre, setNombre] = useState(() => {
    try {
      return localStorage.getItem(CLAVE_NOMBRE) ?? ''
    } catch {
      return ''
    }
  })
  const [error, setError] = useState<string | null>(null)
  const [enviando, setEnviando] = useState(false)
  const [sacudir, setSacudir] = useState(0)
  const [servidor, setServidor] = useState(false)
  const [camara, setCamara] = useState(false)
  const [escaneando, setEscaneando] = useState(false)
  const conEscaner = useState(hayEscaner)[0]
  const intentado = useRef<string | null>(null)

  const entrar = async (c: string) => {
    if (c.length !== 6 || enviando) return
    intentado.current = c
    setEnviando(true)
    setError(null)
    try {
      const r = await ingresar(c, nombre)
      try {
        if (nombre.trim()) localStorage.setItem(CLAVE_NOMBRE, nombre.trim())
      } catch {
        /* sin almacenamiento */
      }
      vibrar(40)
      alEntrar({ token: r.token, jornadaId: r.jornadaId, codigo: c })
    } catch (e) {
      setError(esSinConexion(e) ? 'No hay señal. Para entrar la primera vez hace falta internet: probá en un rato.' : (e as Error).message)
      setSacudir((n) => n + 1)
      vibrar(120)
      setCodigo('')
    } finally {
      setEnviando(false)
    }
  }

  // Seis dígitos: entra solo.
  useEffect(() => {
    if (codigo.length === 6 && intentado.current !== codigo) void entrar(codigo)
    if (codigo.length < 6) intentado.current = null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codigo])

  // Teclado físico (o de la compu) también.
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return
      if (/^\d$/.test(e.key)) setCodigo((c) => (c + e.key).slice(0, 6))
      else if (e.key === 'Backspace') setCodigo((c) => c.slice(0, -1))
    }
    window.addEventListener('keydown', tecla)
    return () => window.removeEventListener('keydown', tecla)
  }, [])

  // Lo que leyó el escáner: si es el QR de una hoja, el código se carga y entra solo (el efecto de los seis dígitos).
  const usarLeido = (texto: string) => {
    setCamara(false)
    const c = codigoDelQr(texto)
    if (!c) {
      setError('Ese QR no es el de una hoja de ruta. Escaneá el de la hoja, o escribí el código.')
      setSacudir((n) => n + 1)
      vibrar(120)
      return
    }
    vibrar(40)
    setError(null)
    setCodigo(c)
  }

  const escanear = async () => {
    if (enviando || escaneando) return
    setError(null)
    if (!esNativo()) {
      setCamara(true)
      return
    }
    setEscaneando(true)
    try {
      const texto = await escanearNativo()
      if (texto != null) usarLeido(texto)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setEscaneando(false)
    }
  }

  const tocar = (d: string) => {
    vibrar(15)
    setError(null)
    setCodigo((c) => (d === '<' ? c.slice(0, -1) : (c + d).slice(0, 6)))
  }

  return (
    <div className="flex min-h-[100dvh] flex-col bg-fondo px-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-texto">
      <header className="flex items-center gap-3">
        <img src="/icono.svg" alt="" className="size-11 rounded-2xl" />
        <div className="min-w-0 flex-1">
          <div className="font-display text-xl leading-tight font-bold">Rutas Sebigus</div>
          <div className="confeti mt-1 h-1 w-20 rounded-full" />
        </div>
        {esNativo() && (
          <button onClick={() => setServidor(true)} className="flex size-12 items-center justify-center rounded-full text-tenue active:bg-superficie-2" aria-label="Servidor">
            <Server className="size-5" />
          </button>
        )}
      </header>

      <div className="mt-8 [@media(max-height:760px)]:mt-4">
        <h1 className="font-display text-[1.75rem] leading-tight font-bold">Ingresá el código de tu jornada</h1>
        <p className="mt-1 text-lg text-suave">{conEscaner ? 'Son 6 números: te los pasa logística, o escaneá el QR de la hoja de ruta.' : 'Son 6 números. Te los pasa logística (o escaneá el QR).'}</p>
      </div>

      {conEscaner && (
        <button
          onClick={() => void escanear()}
          disabled={enviando || escaneando}
          className="mt-4 flex h-14 w-full items-center justify-center gap-2.5 rounded-2xl border-2 border-celeste/50 bg-celeste/10 font-display text-lg font-semibold text-celeste transition-transform active:scale-[0.98] disabled:opacity-60 [@media(max-height:760px)]:mt-3 [@media(max-height:760px)]:h-12"
        >
          {escaneando ? <Loader2 className="size-6 animate-spin" /> : <ScanQrCode className="size-6" />}
          Escanear el QR de la hoja
        </button>
      )}

      <motion.div key={sacudir} animate={sacudir ? { x: [0, -14, 12, -8, 6, 0] } : {}} transition={{ duration: 0.4 }} className="mt-6 grid grid-cols-6 gap-2" aria-live="polite" aria-label={`Código: ${codigo.split('').join(' ')}`}>
        {Array.from({ length: 6 }, (_, i) => (
          <div
            key={i}
            className={cn(
              'numeros flex h-[4.5rem] items-center justify-center rounded-2xl border-2 bg-superficie font-display text-[2.4rem] font-bold [@media(max-height:760px)]:h-16',
              i < codigo.length ? 'border-texto/40' : 'border-borde',
              i === codigo.length && !enviando && 'border-magenta',
              error && 'border-rojo/60',
            )}
          >
            {codigo[i] ?? ''}
          </div>
        ))}
      </motion.div>

      <div className="mt-3 min-h-14 text-base">
        {enviando ? (
          <div className="flex items-center gap-2 font-medium text-suave">
            <Loader2 className="size-5 animate-spin text-magenta" /> Buscando tu jornada…
          </div>
        ) : error ? (
          <div className="flex items-start gap-2 font-semibold text-rojo">
            {error.includes('señal') && <WifiOff className="mt-0.5 size-5 shrink-0" />}
            {error}
          </div>
        ) : aviso ? (
          <div className="font-semibold text-naranja">{aviso}</div>
        ) : null}
        {sinEnviar > 0 && (
          <div className="mt-1.5 flex items-center gap-2 text-sm font-medium text-suave">
            <CloudUpload className="size-4 shrink-0 text-celeste" />
            {sinEnviar === 1 ? 'Queda 1 cosa de antes por mandar' : `Quedan ${sinEnviar} cosas de antes por mandar`}: sale sola cuando haya señal.
          </div>
        )}
        {noRecibidas > 0 && (
          <div className="mt-1.5 flex items-center gap-2 text-sm font-semibold text-rojo">
            <TriangleAlert className="size-4 shrink-0" />
            Logística no recibió {noRecibidas === 1 ? '1 cosa de antes' : `${noRecibidas} cosas de antes`}. Entrá con tu código para ver qué pasó.
          </div>
        )}
      </div>

      <label className="mt-1 block">
        <span className="mb-1.5 block text-sm font-semibold text-suave">Tu nombre (opcional, para que logística sepa quién maneja)</span>
        <CampoGrande value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Ej.: Carlos" autoComplete="name" maxLength={60} />
      </label>

      <div className="flex-1" />

      <div className="mt-5 grid grid-cols-3 gap-2.5 [@media(max-height:760px)]:mt-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '<'].map((d, i) =>
          d === '' ? (
            <div key={i} />
          ) : (
            <button
              key={i}
              onClick={() => tocar(d)}
              disabled={enviando}
              aria-label={d === '<' ? 'Borrar' : d}
              className={cn(
                'numeros flex h-[4.25rem] items-center justify-center rounded-2xl font-display text-[1.9rem] font-semibold transition-transform select-none active:scale-95 active:bg-superficie-2 [@media(max-height:760px)]:h-14',
                d === '<' ? 'text-suave' : 'border border-borde bg-superficie shadow-sm',
              )}
            >
              {d === '<' ? <Delete className="size-8" /> : d}
            </button>
          ),
        )}
      </div>

      <ServidorDialogo abierto={servidor} alCerrar={() => setServidor(false)} />
      {conEscaner && !esNativo() && <CamaraQr abierta={camara} alCerrar={() => setCamara(false)} alLeer={usarLeido} />}
    </div>
  )
}

/** Sólo en la app Android: a qué servidor se conecta (para probar contra uno de desarrollo). */
function ServidorDialogo({ abierto, alCerrar }: { abierto: boolean; alCerrar: () => void }) {
  const [url, setUrl] = useState(servidorConfigurado())
  return (
    <Hoja
      abierta={abierto}
      alCerrar={alCerrar}
      titulo="Servidor"
      subtitulo="Dónde está el TMS. No lo cambies salvo que te lo pida sistemas."
      pie={
        <div className="grid grid-cols-2 gap-2">
          <BotonGrande
            chico
            variante="secundario"
            onClick={() => {
              configurarServidor(null)
              setUrl(servidorConfigurado())
              alCerrar()
            }}
          >
            Por defecto
          </BotonGrande>
          <BotonGrande
            chico
            onClick={() => {
              configurarServidor(url)
              alCerrar()
            }}
          >
            Guardar
          </BotonGrande>
        </div>
      }
    >
      <CampoGrande value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
    </Hoja>
  )
}
