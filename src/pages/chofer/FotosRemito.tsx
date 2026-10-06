/**
 * Las fotos de los remitos firmados en la app del chofer:
 *  - el campo de "Entregué": varias fotos (una por remito, o varios remitos juntos si entran), obligatorias, con
 *    "No puedo sacar la foto" y su motivo; se ven en grande para revisar que el remito se lea;
 *  - el indicador de la subida en la cabecera ("Subiendo 2 de 5 fotos" / "5 fotos subidas" / sin señal);
 *  - las fotos de una parada que ya se cerró (las que llegaron y las que esperan en el teléfono).
 * Todo grande y con mucho contraste: se usa con una mano, con guantes y al sol.
 */
import { AnimatePresence, motion } from 'motion/react'
import { Camera, CameraOff, ChevronLeft, ChevronRight, CheckCircle2, CloudOff, CloudUpload, Images, Loader2, PauseCircle, Plus, RotateCcw, Trash2, TriangleAlert, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { cn } from '@/lib/cn'
import { MAX_FOTOS_POR_ENTREGA, MOTIVOS_SIN_FOTO, textoSinFoto, type FotoChofer, type ParadaChofer, type SinFotoRemito } from '@shared/chofer'
import type { ItemCola } from './almacen'
import { fotosEnCola, pausaDe, progresoFotos, type EstadoCola } from './cola'
import { baseApi } from './conexion'
import { lugarParaFotos, textoConteo } from './entrega'
import { prepararFoto, type FotoLista } from './foto'
import { BotonGrande, CampoGrande } from './ui'

export type FotoBorrador = FotoLista & { id: string }

let n = 0
const idFoto = () => `f${Date.now().toString(36)}${(++n).toString(36)}`

/** La URL de un Blob mientras se muestra (se libera al dejar de mostrarlo). */
export function useUrlDeBlob(blob: Blob | null | undefined): string | null {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])
  return url
}

// ───────────────────────────── El campo de "Entregué" ─────────────────────────────

/**
 * Las fotos del remito de una entrega. `conFotosPrevias`: la parada ya tiene fotos del remito (se corrige la entrega):
 * no hace falta otra. `recuperadas`: fotos que se habían sacado antes (Android cerró la app con la cámara abierta).
 */
export function CampoFotosRemito({
  fotos,
  setFotos,
  preparando,
  setPreparando,
  remitos,
  sinFoto,
  setSinFoto,
  conFotosPrevias,
  recuperadas,
}: {
  fotos: FotoBorrador[]
  setFotos: Dispatch<SetStateAction<FotoBorrador[]>>
  preparando: number
  setPreparando: Dispatch<SetStateAction<number>>
  remitos: number
  sinFoto: SinFotoRemito | null
  setSinFoto: (s: SinFotoRemito | null) => void
  conFotosPrevias: boolean
  recuperadas: number
}) {
  const camara = useRef<HTMLInputElement>(null)
  const galeria = useRef<HTMLInputElement>(null)
  const [eligiendo, setEligiendo] = useState(false)
  const [viendo, setViendo] = useState<number | null>(null)
  const [borrada, setBorrada] = useState<{ foto: FotoBorrador; lugar: number } | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const lleno = lugarParaFotos(fotos.length + preparando) === 0

  // "Borraste la foto 2 · Deshacer": unos segundos.
  useEffect(() => {
    if (!borrada) return
    const t = setTimeout(() => setBorrada(null), 7000)
    return () => clearTimeout(t)
  }, [borrada])

  const agregar = async (archivos: File[]) => {
    if (!archivos.length) return
    const lugar = lugarParaFotos(fotos.length + preparando)
    const tomar = archivos.slice(0, lugar)
    setAviso(archivos.length > lugar ? `Entran hasta ${MAX_FOTOS_POR_ENTREGA} fotos por entrega: sumé ${tomar.length}.` : null)
    // Sacó la foto: ya no es "sin foto".
    setSinFoto(null)
    setEligiendo(false)
    setBorrada(null)
    setPreparando((x) => x + tomar.length)
    for (const a of tomar) {
      try {
        const lista = await prepararFoto(a)
        setFotos((fs) => [...fs, { id: idFoto(), ...lista }])
      } finally {
        setPreparando((x) => Math.max(0, x - 1))
      }
    }
  }
  const alElegir = (e: React.ChangeEvent<HTMLInputElement>) => {
    const archivos = [...(e.target.files ?? [])]
    e.target.value = ''
    void agregar(archivos)
  }
  const borrar = (i: number) => {
    setBorrada({ foto: fotos[i], lugar: i })
    setFotos((fs) => fs.filter((_, k) => k !== i))
    setViendo(null)
  }
  const deshacer = () => {
    if (!borrada) return
    setFotos((fs) => [...fs.slice(0, borrada.lugar), borrada.foto, ...fs.slice(borrada.lugar)])
    setBorrada(null)
  }

  const conteo = textoConteo(fotos.length, remitos)
  return (
    <section aria-label="Fotos del remito firmado">
      <input ref={camara} type="file" accept="image/*" capture="environment" className="hidden" onChange={alElegir} data-campo="foto-remito" />
      <input ref={galeria} type="file" accept="image/*" multiple className="hidden" onChange={alElegir} data-campo="foto-galeria" />
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <div className="text-sm font-semibold tracking-wide text-suave uppercase">Fotos del remito firmado</div>
        <div className={cn('numeros shrink-0 text-base font-bold', fotos.length ? 'text-verde' : 'text-suave')} data-conteo-fotos>
          {conteo}
        </div>
      </div>
      <p className="mb-3 text-base leading-snug text-texto/80">
        {conFotosPrevias ? 'Esta entrega ya tiene fotos del remito. Si falta alguna, sumala.' : 'Sacale foto a cada remito firmado, o a varios juntos si entran en la foto.'}
      </p>
      {recuperadas > 0 && (
        <div className="mb-3 flex items-center gap-2 rounded-xl bg-celeste/12 px-3 py-2 text-base font-semibold text-celeste">
          <RotateCcw className="size-5 shrink-0" /> Recuperé {recuperadas === 1 ? 'la foto que habías sacado' : `las ${recuperadas} fotos que habías sacado`}.
        </div>
      )}

      {sinFoto || eligiendo ? (
        <PanelSinFoto
          sinFoto={sinFoto}
          alElegir={setSinFoto}
          alSacarIgual={() => {
            setSinFoto(null)
            setEligiendo(false)
            camara.current?.click()
          }}
        />
      ) : fotos.length === 0 && preparando === 0 ? (
        <button
          type="button"
          onClick={() => camara.current?.click()}
          className="flex h-24 w-full items-center justify-center gap-3 rounded-2xl bg-magenta font-display text-xl font-bold text-white shadow-[0_10px_28px_-12px_rgb(223_20_132/0.9)] active:scale-[0.98]"
        >
          <Camera className="size-8" /> Sacar foto del remito
        </button>
      ) : (
        <ul className="grid grid-cols-3 gap-2">
          {fotos.map((f, i) => (
            <li key={f.id} className="relative">
              <Miniatura blob={f.miniatura ?? f.foto} numero={i + 1} alVer={() => setViendo(i)} />
              <button
                type="button"
                onClick={() => borrar(i)}
                aria-label={`Borrar la foto ${i + 1}`}
                className="absolute -top-1.5 -right-1.5 flex size-11 items-center justify-center rounded-full border-2 border-fondo bg-texto text-fondo shadow-lg active:scale-90"
              >
                <X className="size-6" strokeWidth={3} />
              </button>
            </li>
          ))}
          {Array.from({ length: preparando }, (_, i) => (
            <li key={`p${i}`} className="flex aspect-square flex-col items-center justify-center gap-1 rounded-2xl border-2 border-borde bg-superficie-2 text-sm font-semibold text-suave">
              <Loader2 className="size-7 animate-spin text-magenta" />
              Preparando…
            </li>
          ))}
          {!lleno && (
            <li>
              <button
                type="button"
                onClick={() => camara.current?.click()}
                className="flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-magenta/60 bg-magenta/8 font-bold text-magenta active:scale-95"
              >
                <Plus className="size-8" strokeWidth={2.5} />
                <span className="text-base leading-tight">Otra foto</span>
              </button>
            </li>
          )}
        </ul>
      )}

      {!sinFoto && !eligiendo && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3">
          {!lleno && (
            <button type="button" onClick={() => galeria.current?.click()} className="flex min-h-12 items-center gap-2 text-base font-semibold text-suave underline-offset-4 active:underline">
              <Images className="size-5" /> Elegir de la galería
            </button>
          )}
          {fotos.length === 0 && preparando === 0 && !conFotosPrevias && (
            <button type="button" onClick={() => setEligiendo(true)} className="flex min-h-12 items-center gap-2 text-base font-semibold text-naranja underline-offset-4 active:underline">
              <CameraOff className="size-5" /> No puedo sacar la foto
            </button>
          )}
        </div>
      )}
      {lleno && <div className="mt-2 text-base font-semibold text-suave">Llegaste a {MAX_FOTOS_POR_ENTREGA} fotos: es el máximo por entrega.</div>}
      {aviso && <div className="mt-2 text-base font-semibold text-naranja">{aviso}</div>}
      <AnimatePresence>
        {borrada && (
          <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mt-2 flex items-center gap-3 rounded-xl bg-texto px-4 py-2 text-fondo">
            <Trash2 className="size-5 shrink-0" />
            <span className="flex-1 text-base font-semibold">Borraste la foto {borrada.lugar + 1}</span>
            <button type="button" onClick={deshacer} className="min-h-11 px-2 text-base font-bold text-celeste underline underline-offset-4">
              Deshacer
            </button>
          </motion.div>
        )}
      </AnimatePresence>
      <VistaFoto fotos={fotos.map((f) => f.foto)} indice={viendo} alCambiar={setViendo} alBorrar={borrar} />
    </section>
  )
}

/** "No puedo sacar la foto": el motivo (la entrega se cierra igual y logística se entera). */
function PanelSinFoto({ sinFoto, alElegir, alSacarIgual }: { sinFoto: SinFotoRemito | null; alElegir: (s: SinFotoRemito | null) => void; alSacarIgual: () => void }) {
  return (
    <div className="rounded-2xl border-2 border-naranja/60 bg-naranja/10 p-3" data-panel="sin-foto">
      <div className="flex items-center gap-2 font-display text-lg font-bold">
        <CameraOff className="size-6 text-naranja" /> ¿Por qué no podés sacar la foto?
      </div>
      <div className="mt-2.5 space-y-2">
        {MOTIVOS_SIN_FOTO.map((m) => {
          const elegido = sinFoto?.motivo === m.id
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => alElegir({ motivo: m.id, texto: elegido ? (sinFoto?.texto ?? null) : null })}
              className={cn('flex min-h-16 w-full items-center gap-3 rounded-2xl border-2 px-4 py-2 text-left active:scale-[0.99]', elegido ? 'border-naranja bg-superficie' : 'border-borde bg-superficie')}
            >
              <span className={cn('size-6 shrink-0 rounded-full border-2', elegido ? 'border-naranja bg-naranja shadow-[inset_0_0_0_3px_var(--t-superficie)]' : 'border-texto/30')} />
              <span>
                <span className="block text-lg leading-tight font-bold">{m.texto}</span>
                <span className="block text-sm text-suave">{m.detalle}</span>
              </span>
            </button>
          )
        })}
      </div>
      {sinFoto?.motivo === 'otro' && (
        <CampoGrande
          className="mt-2"
          autoFocus
          value={sinFoto.texto ?? ''}
          onChange={(e) => alElegir({ motivo: 'otro', texto: e.target.value })}
          placeholder="Contá qué pasó"
          maxLength={300}
          aria-label="Por qué no hay foto"
        />
      )}
      <p className="mt-2.5 text-base leading-snug text-texto/80">La entrega se cierra igual, queda marcada sin foto y logística recibe un aviso.</p>
      <BotonGrande chico variante="secundario" className="mt-3" icono={<Camera className="size-5" />} onClick={alSacarIgual}>
        Mejor saco la foto
      </BotonGrande>
    </div>
  )
}

/** Un cuadradito con la foto (tocarlo la abre en grande). */
function Miniatura({ blob, numero, alVer }: { blob: Blob; numero: number; alVer: () => void }) {
  const url = useUrlDeBlob(blob)
  return (
    <button type="button" onClick={alVer} aria-label={`Ver la foto ${numero}`} className="relative block aspect-square w-full overflow-hidden rounded-2xl border-2 border-verde/60 bg-superficie-2 active:scale-95">
      {url && <img src={url} alt="" className="size-full object-cover" />}
      <span className="numeros absolute bottom-1 left-1 flex size-7 items-center justify-center rounded-full bg-black/70 text-sm font-bold text-white">{numero}</span>
    </button>
  )
}

/**
 * La foto en grande, para ver si el remito se lee. Tocarla la agranda al tamaño real (se recorre con el dedo); las
 * flechas pasan de una a otra.
 */
export function VistaFoto({ fotos, indice, alCambiar, alBorrar }: { fotos: (Blob | string)[]; indice: number | null; alCambiar: (i: number | null) => void; alBorrar?: (i: number) => void }) {
  const [zoom, setZoom] = useState(false)
  const actual = indice != null ? fotos[indice] : null
  const blob = actual instanceof Blob ? actual : null
  const urlBlob = useUrlDeBlob(blob)
  const url = typeof actual === 'string' ? actual : urlBlob
  useEffect(() => setZoom(false), [indice])
  useEffect(() => {
    if (indice == null) return
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'Escape') alCambiar(null)
      if (e.key === 'ArrowRight' && indice < fotos.length - 1) alCambiar(indice + 1)
      if (e.key === 'ArrowLeft' && indice > 0) alCambiar(indice - 1)
    }
    window.addEventListener('keydown', tecla)
    return () => window.removeEventListener('keydown', tecla)
  }, [indice, fotos.length, alCambiar])
  if (indice == null || !url) return null
  const flecha = 'absolute top-1/2 flex size-14 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white active:scale-90 disabled:opacity-0'
  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label={`Foto ${indice + 1} de ${fotos.length}`}>
      <div className="flex items-center gap-3 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        <div className="numeros flex-1 font-display text-xl font-bold">
          Foto {indice + 1} de {fotos.length}
        </div>
        <button type="button" onClick={() => alCambiar(null)} className="flex size-12 items-center justify-center rounded-full bg-white/15 active:scale-95" aria-label="Cerrar">
          <X className="size-7" />
        </button>
      </div>
      <div className={cn('relative min-h-0 flex-1', zoom ? 'overflow-auto' : 'overflow-hidden')}>
        <img
          src={url}
          alt={`Foto ${indice + 1}`}
          onClick={() => setZoom((z) => !z)}
          className={cn(zoom ? 'max-w-none' : 'size-full object-contain')}
          style={zoom ? { width: '220%' } : undefined}
        />
        {!zoom && fotos.length > 1 && (
          <>
            <button type="button" className={cn(flecha, 'left-3')} disabled={indice === 0} onClick={() => alCambiar(indice - 1)} aria-label="Foto anterior">
              <ChevronLeft className="size-8" />
            </button>
            <button type="button" className={cn(flecha, 'right-3')} disabled={indice === fotos.length - 1} onClick={() => alCambiar(indice + 1)} aria-label="Foto siguiente">
              <ChevronRight className="size-8" />
            </button>
          </>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="col-span-2 pb-1 text-center text-base text-white/75">{zoom ? 'Tocá la foto para verla entera' : 'Tocá la foto para agrandarla y fijate que se lea'}</div>
        {alBorrar ? (
          <button type="button" onClick={() => alBorrar(indice)} className="flex h-14 items-center justify-center gap-2 rounded-2xl bg-white/15 text-lg font-bold active:scale-95">
            <Trash2 className="size-6" /> Borrar
          </button>
        ) : (
          <span />
        )}
        <button type="button" onClick={() => alCambiar(null)} className="flex h-14 items-center justify-center gap-2 rounded-2xl bg-verde text-lg font-bold text-white active:scale-95">
          <CheckCircle2 className="size-6" /> Se lee bien
        </button>
      </div>
    </div>
  )
}

// ───────────────────────────── La subida ─────────────────────────────

/** Cuánto queda a la vista el "5 fotos subidas" después de que sale la última. */
const VISTO_SUBIDAS_MS = 8000

/**
 * La línea de las fotos en la cabecera: "Subiendo 2 de 5 fotos", "Sin señal: 3 fotos esperando", "5 fotos subidas".
 * Sin fotos en esta tanda, no se ve.
 */
export function IndicadorFotos({ c, jornadaId, alTocar }: { c: EstadoCola; jornadaId: number; alTocar: () => void }) {
  const p = progresoFotos(c)
  const [listas, setListas] = useState<number | null>(null)
  // Cuando sale la última foto de la tanda: el "subidas" queda un rato y se va.
  useEffect(() => {
    if (p.pendientes > 0 || p.subidas === 0) {
      setListas(null)
      return
    }
    setListas(Date.now())
    const t = setTimeout(() => setListas(0), VISTO_SUBIDAS_MS)
    return () => clearTimeout(t)
  }, [p.pendientes, p.subidas])
  const enEspera = !!pausaDe(c, jornadaId)
  const base = 'mt-2 flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-sm font-bold active:scale-[0.99]'
  if (p.pendientes === 0) {
    if (!p.subidas || !listas) return null
    return (
      <motion.button initial={{ opacity: 0 }} animate={{ opacity: 1 }} onClick={alTocar} className={cn(base, 'bg-verde/15 text-verde')} data-indicador-fotos="subidas" role="status">
        <CheckCircle2 className="size-5 shrink-0" />
        {p.subidas === 1 ? '1 foto subida' : `${p.subidas} fotos subidas`}
      </motion.button>
    )
  }
  const fotos = (n: number) => (n === 1 ? '1 foto' : `${n} fotos`)
  if (p.subiendo != null) {
    return (
      <button onClick={alTocar} className={cn(base, 'flex-col items-stretch gap-1 bg-celeste/15 text-celeste')} data-indicador-fotos="subiendo" role="status">
        <span className="flex items-center gap-2.5">
          <CloudUpload className="size-5 shrink-0 animate-pulse" />
          <span className="numeros">
            Subiendo {p.subiendo} de {fotos(p.total)}
          </span>
        </span>
        <span className="h-1.5 overflow-hidden rounded-full bg-celeste/20">
          <span className="block h-full rounded-full bg-celeste transition-all duration-500" style={{ width: `${(p.subidas / Math.max(1, p.total)) * 100}%` }} />
        </span>
      </button>
    )
  }
  if (enEspera)
    return (
      <button onClick={alTocar} className={cn(base, 'bg-naranja/15 text-naranja')} data-indicador-fotos="espera" role="status">
        <PauseCircle className="size-5 shrink-0" /> {fotos(p.pendientes)} esperando a que logística confirme tu ruta
      </button>
    )
  return (
    <button onClick={alTocar} className={cn(base, c.sinConexion ? 'bg-naranja/15 text-naranja' : 'bg-celeste/15 text-celeste')} data-indicador-fotos={c.sinConexion ? 'sin-senal' : 'pendientes'} role="status">
      {c.sinConexion ? <CloudOff className="size-5 shrink-0" /> : <CloudUpload className="size-5 shrink-0" />}
      <span className="numeros">{c.sinConexion ? `Sin señal: ${fotos(p.pendientes)} esperando. Se suben solas.` : `${fotos(p.pendientes)} por subir`}</span>
    </button>
  )
}

// ───────────────────────────── Las fotos de una parada cerrada ─────────────────────────────

/** Las miniaturas que ya están en el servidor se bajan una vez (con el token de la jornada) y quedan acá. */
const bajadas = new Map<string, Promise<string | null>>()

function bajarFoto(url: string, token: string): Promise<string | null> {
  let p = bajadas.get(url)
  if (!p) {
    p = fetch(baseApi() + url, { headers: { Authorization: `Chofer ${token}` }, credentials: 'omit', signal: AbortSignal.timeout(20_000) })
      .then(async (r) => (r.ok ? URL.createObjectURL(await r.blob()) : null))
      .catch(() => null)
      .then((u) => {
        if (!u) bajadas.delete(url)
        return u
      })
    bajadas.set(url, p)
  }
  return p
}

function MiniaturaServidor({ foto, token, numero, alVer }: { foto: FotoChofer; token: string; numero: number; alVer: (url: string | null) => void }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let vigente = true
    void bajarFoto(foto.mini ?? foto.url, token).then((u) => vigente && setUrl(u))
    return () => {
      vigente = false
    }
  }, [foto, token])
  return (
    <button
      type="button"
      onClick={() => void bajarFoto(foto.url, token).then(alVer)}
      aria-label={`Ver la foto ${numero}`}
      className="relative block aspect-square w-full overflow-hidden rounded-2xl border-2 border-verde/60 bg-superficie-2 active:scale-95"
    >
      {url ? <img src={url} alt="" className="size-full object-cover" /> : <CheckCircle2 className="m-auto size-7 text-verde" />}
      <span className="absolute right-1 bottom-1 flex size-6 items-center justify-center rounded-full bg-verde text-white">
        <CheckCircle2 className="size-4" />
      </span>
    </button>
  )
}

function MiniaturaEnCola({ it, numero, alVer }: { it: ItemCola; numero: number; alVer: () => void }) {
  const url = useUrlDeBlob(it.miniatura ?? it.foto)
  return (
    <button type="button" onClick={alVer} aria-label={`Ver la foto ${numero} (falta subirla)`} className="relative block aspect-square w-full overflow-hidden rounded-2xl border-2 border-dashed border-celeste bg-superficie-2 active:scale-95">
      {url && <img src={url} alt="" className="size-full object-cover opacity-80" />}
      <span className="absolute right-1 bottom-1 flex size-6 items-center justify-center rounded-full bg-celeste text-white">
        <CloudUpload className="size-4" />
      </span>
    </button>
  )
}

/** Las fotos del remito de una parada ya cerrada: las que llegaron (✓) y las que esperan en el teléfono (☁). */
export function FotosDeParada({ p, c, token }: { p: ParadaChofer; c: EstadoCola; token: string }) {
  const servidor = p.fotos.filter((f) => f.tipo === 'entrega')
  const enCola = fotosEnCola(c, p.id).filter((it) => it.op.tipo === 'foto' && it.op.de === 'entregada')
  const [viendo, setViendo] = useState<{ fotos: (Blob | string)[]; i: number } | null>(null)
  const faltan = enCola.length
  const total = servidor.length + faltan
  if (p.estado === 'no_entregada') return null
  if (!total) {
    return p.sinFoto ? (
      <div className="flex items-start gap-2 rounded-2xl border-2 border-naranja/50 bg-naranja/10 p-3 text-base font-semibold text-naranja">
        <TriangleAlert className="mt-0.5 size-5 shrink-0" /> Entregada sin foto del remito: {textoSinFoto(p.sinFoto)}
      </div>
    ) : null
  }
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <div className="text-sm font-semibold tracking-wide text-suave uppercase">Fotos del remito</div>
        <div className={cn('numeros text-base font-bold', faltan ? 'text-celeste' : 'text-verde')}>
          {faltan ? `${servidor.length} de ${total} subidas` : total === 1 ? '1 foto subida' : `${total} fotos subidas`}
        </div>
      </div>
      <ul className="grid grid-cols-4 gap-2">
        {servidor.map((f, i) => (
          <li key={f.id}>
            <MiniaturaServidor foto={f} token={token} numero={i + 1} alVer={(u) => u && setViendo({ fotos: [u], i: 0 })} />
          </li>
        ))}
        {enCola.map((it, i) => (
          <li key={it.seq}>
            <MiniaturaEnCola it={it} numero={servidor.length + i + 1} alVer={() => it.foto && setViendo({ fotos: enCola.flatMap((x) => (x.foto ? [x.foto] : [])), i })} />
          </li>
        ))}
      </ul>
      {faltan > 0 && <div className="mt-1.5 text-base text-suave">{c.sinConexion ? 'Sin señal: las que faltan se suben solas cuando vuelva.' : 'Las que faltan se están subiendo.'}</div>}
      <VistaFoto fotos={viendo?.fotos ?? []} indice={viendo?.i ?? null} alCambiar={(i) => setViendo((v) => (v && i != null ? { ...v, i } : null))} />
    </div>
  )
}
