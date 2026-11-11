/**
 * Escanear el QR de la hoja de ruta al entrar.
 *  - En la app Android: el escáner de Google (plugin Escaner, EscanerPlugin.kt), que abre su propia cámara.
 *  - En el navegador: la cámara con el detector de códigos del navegador (BarcodeDetector: Chrome de Android).
 *    Donde no lo hay (Safari del iPhone) no se ofrece: ahí alcanza con apuntarle la cámara del teléfono al
 *    QR, que abre el link de la app con el código ya puesto.
 */
import { CameraOff, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Escaner, esNativo } from './nativo'
import { BotonGrande, Hoja } from './ui'

type Detector = { detect(fuente: HTMLVideoElement): Promise<{ rawValue?: string }[]> }
type ConstructorDetector = new (opciones: { formats: string[] }) => Detector

function detectorDelNavegador(): ConstructorDetector | null {
  const d = (window as unknown as { BarcodeDetector?: ConstructorDetector }).BarcodeDetector
  return d && typeof navigator.mediaDevices?.getUserMedia === 'function' ? d : null
}

/** Si en este teléfono se puede escanear desde la app. */
export function hayEscaner(): boolean {
  return esNativo() || detectorDelNavegador() != null
}

/**
 * Escanea con el de Google. Devuelve el texto leído, o null si volvió sin leer nada. Tira un error con un
 * mensaje para el chofer si el escáner no está disponible.
 */
export async function escanearNativo(): Promise<string | null> {
  try {
    const r = await Escaner.escanear()
    return r.cancelado ? null : (r.texto ?? null)
  } catch {
    throw new Error('No se pudo abrir el escáner. Escribí el código, o probá de nuevo en un rato (la primera vez se baja de Google).')
  }
}

/** La cámara en el navegador, en una hoja: lee hasta encontrar un QR y lo devuelve. */
export function CamaraQr({ abierta, alCerrar, alLeer }: { abierta: boolean; alCerrar: () => void; alLeer: (texto: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [estado, setEstado] = useState<'abriendo' | 'mirando' | 'sin_permiso' | 'error'>('abriendo')
  const leer = useRef(alLeer)
  leer.current = alLeer

  useEffect(() => {
    if (!abierta) return
    const Detector = detectorDelNavegador()
    if (!Detector) return
    let vivo = true
    let espera = 0
    let camara: MediaStream | null = null
    setEstado('abriendo')
    const detector = new Detector({ formats: ['qr_code'] })
    void (async () => {
      try {
        camara = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
        if (!vivo || !video.current) return
        video.current.srcObject = camara
        await video.current.play()
        setEstado('mirando')
        const mirar = async () => {
          if (!vivo || !video.current) return
          try {
            const [codigo] = await detector.detect(video.current)
            if (codigo?.rawValue) {
              leer.current(codigo.rawValue)
              return
            }
          } catch {
            /* un cuadro que no se pudo leer: el siguiente */
          }
          espera = window.setTimeout(() => void mirar(), 200)
        }
        void mirar()
      } catch (e) {
        if (vivo) setEstado((e as Error).name === 'NotAllowedError' ? 'sin_permiso' : 'error')
      }
    })()
    return () => {
      vivo = false
      window.clearTimeout(espera)
      camara?.getTracks().forEach((t) => t.stop())
    }
  }, [abierta])

  return (
    <Hoja
      abierta={abierta}
      alCerrar={alCerrar}
      titulo="Escaneá el QR de la hoja"
      subtitulo="Apuntá la cámara al QR de la hoja de ruta: entra solo."
      pie={
        <BotonGrande chico variante="secundario" onClick={alCerrar}>
          Escribir el código
        </BotonGrande>
      }
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-3xl bg-black">
        <video ref={video} muted playsInline className="size-full object-cover" />
        {estado === 'mirando' && <div className="pointer-events-none absolute inset-[18%] rounded-3xl border-4 border-white/85 shadow-[0_0_0_9999px_rgb(0_0_0/0.35)]" />}
        {estado === 'abriendo' && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-base font-medium text-white/80">
            <Loader2 className="size-5 animate-spin" /> Abriendo la cámara…
          </div>
        )}
        {(estado === 'sin_permiso' || estado === 'error') && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-base font-semibold text-white">
            <CameraOff className="size-9" />
            {estado === 'sin_permiso' ? 'No hay permiso para usar la cámara. Dáselo en el navegador, o escribí el código.' : 'No se pudo abrir la cámara. Escribí el código.'}
          </div>
        )}
      </div>
    </Hoja>
  )
}
