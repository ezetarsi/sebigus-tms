/**
 * Los formularios cortos del chofer: Entregué (remitos, bultos, las fotos del remito firmado y quién
 * recibe), No pude (motivo) y Gastos (peaje, estacionamiento…). Todo va a la cola: anda sin señal.
 *
 * La foto del remito firmado es obligatoria para cerrar la entrega (una por remito, o varios juntos):
 * si no se puede sacar, "No puedo sacar la foto" pide el motivo y la entrega se cierra igual. Las
 * fotos que va sacando quedan guardadas en el teléfono hasta confirmar (si Android cierra la app con
 * la cámara abierta, al volver están).
 */
import { AnimatePresence, motion } from 'motion/react'
import { Camera, Check, CheckCircle2, CircleDollarSign, ImagePlus, Minus, Plus, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { ahoraMs } from '@/lib/reloj'
import { MOTIVOS, TIPOS_GASTO, type GastoChofer, type MotivoNoEntrega, type OpChofer, type ParadaChofer, type SinFotoRemito, type TipoGastoChofer } from '@shared/chofer'
import { borrar, guardar, leer } from './almacen'
import { cola } from './cola'
import { nuevoId } from './conexion'
import { nombreLegible } from './destino'
import { chequearEntrega, claveBorrador, VIGENCIA_BORRADOR_MS } from './entrega'
import { tieneFotosDelRemito } from './estado'
import { achicarFoto, hacerMiniatura, type FotoLista } from './foto'
import { CampoFotosRemito, type FotoBorrador } from './FotosRemito'
import { esEntregaParcial, leerBultos, leerImporte, pesosExactos, redondearBultos, sumaBultos, textoBultos } from './numeros'
import { fmtBultos, horaDe } from './TarjetaParada'
import { BotonGrande, CampoGrande, Hoja, Rotulo } from './ui'

/** Hace una acción (a la cola). `adjunto`: las fotos de la entrega o del "no pude", o la del ticket de un gasto. */
export type Hacer = (op: OpChofer, adjunto?: FotoLista[] | Blob | null) => Promise<void>

/** Lo que se guarda en el teléfono mientras no se confirma la entrega. */
type BorradorEntrega = { fotos: FotoBorrador[]; sinFoto: SinFotoRemito | null; guardado: number }

/** Botón grande para sacar la foto con la cámara de atrás (en la app y en el navegador del celular). */
function CampoFoto({ foto, alCambiar, texto }: { foto: Blob | null; alCambiar: (f: Blob | null) => void; texto: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [procesando, setProcesando] = useState(false)
  const url = useMemo(() => (foto ? URL.createObjectURL(foto) : null), [foto])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])
  return (
    <div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f) return
          setProcesando(true)
          alCambiar(await achicarFoto(f))
          setProcesando(false)
        }}
      />
      {url ? (
        <div className="flex items-center gap-3 rounded-2xl border-2 border-verde/50 bg-verde/10 p-2">
          <img src={url} alt="Foto" className="size-24 rounded-xl object-cover" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-lg font-bold text-verde">
              <Check className="size-5" /> Foto lista
            </div>
            <div className="text-sm text-suave">{Math.round((foto?.size ?? 0) / 1024)} KB</div>
          </div>
          <button onClick={() => input.current?.click()} className="flex h-12 items-center gap-1.5 rounded-xl bg-superficie-2 px-3 font-semibold active:scale-95">
            <RotateCcw className="size-4" /> Otra
          </button>
        </div>
      ) : (
        <button
          onClick={() => input.current?.click()}
          disabled={procesando}
          className="flex h-20 w-full items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-texto/30 bg-superficie text-lg font-bold active:scale-[0.98]"
        >
          {procesando ? <ImagePlus className="size-7 animate-pulse" /> : <Camera className="size-7 text-magenta" />}
          {procesando ? 'Preparando la foto…' : texto}
        </button>
      )}
    </div>
  )
}

/**
 * El número de bultos: con +/− o escrito. `valor` null = el campo está vacío (o no es un número): no se
 * guarda otro número que el que se ve, así que hasta que lo escriba no se puede confirmar.
 */
function Paso({ valor, alCambiar, max }: { valor: number | null; alCambiar: (n: number | null) => void; max: number }) {
  const b = 'flex size-16 items-center justify-center rounded-2xl border-2 border-borde bg-superficie active:scale-95 disabled:opacity-40'
  // Lo que escribe queda como texto ("2," mientras escribe 2,5); el número sale con la coma o con el punto del teclado.
  const [texto, setTexto] = useState(textoBultos(valor))
  useEffect(() => {
    if (leerBultos(texto) !== valor) setTexto(textoBultos(valor))
    // Sólo cuando el valor cambia desde afuera (+/−, otro remito).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valor])
  return (
    <div className="flex items-center gap-3">
      <button className={b} onClick={() => alCambiar(redondearBultos(Math.max(0, (valor ?? 0) - 1)))} disabled={valor == null || valor <= 0} aria-label="Uno menos">
        <Minus className="size-7" />
      </button>
      <input
        inputMode="decimal"
        value={texto}
        onChange={(e) => {
          const t = e.target.value.replace(/[^\d.,]/g, '')
          setTexto(t)
          alCambiar(leerBultos(t))
        }}
        // Al salir del campo queda escrito como se guarda ("2.55" → "2,6").
        onBlur={() => valor != null && setTexto(textoBultos(valor))}
        className="numeros h-16 w-full min-w-0 flex-1 rounded-2xl border-2 border-borde bg-superficie text-center font-display text-3xl font-bold outline-none focus:border-celeste"
        aria-label="Bultos entregados"
      />
      <button className={b} onClick={() => alCambiar(redondearBultos((valor ?? 0) + 1))} disabled={valor != null && valor >= max} aria-label="Uno más">
        <Plus className="size-7" />
      </button>
    </div>
  )
}

export function HojaEntrega({ p, abierta, alCerrar, hacer }: { p: ParadaChofer | null; abierta: boolean; alCerrar: () => void; hacer: Hacer }) {
  const [noEntregados, setNoEntregados] = useState<Set<number>>(new Set())
  const [bultos, setBultos] = useState<number | null>(0)
  const [tocados, setTocados] = useState(false)
  const [receptor, setReceptor] = useState('')
  const [nota, setNota] = useState('')
  const [fotos, setFotos] = useState<FotoBorrador[]>([])
  const [preparando, setPreparando] = useState(0)
  const [sinFoto, setSinFoto] = useState<SinFotoRemito | null>(null)
  const [recuperadas, setRecuperadas] = useState(0)
  const [guardando, setGuardando] = useState(false)
  // El borrador de esta parada ya se leyó: recién ahí se guarda lo que cambia (si no, se pisaría con nada).
  const borradorDe = useRef<number | null>(null)

  useEffect(() => {
    if (!abierta || !p) return
    // Corregir una entrega: arranca con lo que ya se había marcado (así no se borra quién recibió).
    const corrige = p.estado === 'entregada' || p.estado === 'parcial'
    setNoEntregados(new Set(corrige ? p.remitos.filter((r) => r.estado === 'no_entregado').map((r) => r.id) : []))
    setBultos(corrige && p.bultosEntregados != null ? p.bultosEntregados : p.bultos)
    setTocados(corrige && p.bultosEntregados != null)
    setReceptor(corrige ? (p.receptor ?? '') : '')
    setNota(corrige ? (p.nota ?? '') : '')
    setFotos([])
    setPreparando(0)
    setSinFoto(null)
    setRecuperadas(0)
    borradorDe.current = null
    // Las fotos que había sacado antes para esta entrega (la app se cerró con la cámara abierta, o cerró la hoja).
    const id = p.id
    void leer<BorradorEntrega>(claveBorrador(id))
      .catch(() => undefined)
      .then((b) => {
        if (b && Date.now() - b.guardado < VIGENCIA_BORRADOR_MS && (b.fotos.length || b.sinFoto)) {
          setFotos((ya) => [...b.fotos, ...ya])
          setSinFoto((ya) => ya ?? b.sinFoto)
          setRecuperadas(b.fotos.length)
        }
        borradorDe.current = id
      })
    // Sólo al abrir (o cambiar de parada): la jornada se recalcula seguido y no hay que borrar lo que está escribiendo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierta, p?.id])

  // Cada foto que saca (o borra) y el motivo quedan en el teléfono hasta confirmar.
  useEffect(() => {
    const id = borradorDe.current
    if (!abierta || id == null || id !== p?.id) return
    const clave = claveBorrador(id)
    if (fotos.length || sinFoto) void guardar(clave, { fotos, sinFoto, guardado: Date.now() } satisfies BorradorEntrega).catch(() => {})
    else void borrar(clave).catch(() => {})
  }, [fotos, sinFoto, abierta, p?.id])

  if (!p) return null
  // Con un decimal como mucho: la suma de 28,41 + 34 + 32 + 19,6 es 114 (no 114,00999999999999).
  const deLosEntregados = sumaBultos(p.remitos.filter((r) => !noEntregados.has(r.id)))
  // Lo que se ve en el campo es lo que se guarda: con el campo vacío no hay número que guardar.
  const valorBultos = tocados ? bultos : deLosEntregados
  const todosNo = p.remitos.length > 0 && noEntregados.size === p.remitos.length
  const conFotosPrevias = tieneFotosDelRemito(p)
  const chequeo = chequearEntrega({ bultos: valorBultos, todosNo, fotos: fotos.length, preparando, sinFoto, conFotosPrevias })

  const confirmar = async () => {
    if (!chequeo.puede || valorBultos == null) return
    setGuardando(true)
    try {
      await hacer(
        {
          tipo: 'entregada',
          id: nuevoId(),
          ts: ahoraMs(),
          paradaId: p.id,
          bultosEntregados: valorBultos,
          receptor: receptor.trim() || null,
          nota: nota.trim() || null,
          remitosNoEntregados: [...noEntregados],
          fotos: fotos.length,
          ...(chequeo.sinFoto && sinFoto ? { sinFoto: { motivo: sinFoto.motivo, texto: sinFoto.texto?.trim() || null } } : {}),
        },
        fotos.map(({ foto, miniatura }) => ({ foto, miniatura })),
      )
      // Ya está en la cola (con sus fotos): el borrador no hace falta más.
      borradorDe.current = null
      void borrar(claveBorrador(p.id)).catch(() => {})
      alCerrar()
    } finally {
      setGuardando(false)
    }
  }

  return (
    <Hoja
      abierta={abierta}
      alCerrar={alCerrar}
      titulo="Entrega"
      subtitulo={nombreLegible(p.destino.nombre, p.destino.direccion)}
      pie={
        <BotonGrande variante="exito" onClick={confirmar} cargando={guardando} disabled={!chequeo.puede} icono={<Check className="size-7" />} data-boton="confirmar-entrega">
          {chequeo.boton}
        </BotonGrande>
      }
    >
      <div className="space-y-5">
        {p.remitos.length > 1 && (
          <section>
            <Rotulo>¿Qué se entregó?</Rotulo>
            <div className="space-y-2">
              {p.remitos.map((r) => {
                const entregado = !noEntregados.has(r.id)
                return (
                  <button
                    key={r.id}
                    onClick={() => {
                      const s = new Set(noEntregados)
                      if (entregado) s.add(r.id)
                      else s.delete(r.id)
                      setNoEntregados(s)
                      setTocados(false)
                    }}
                    className={cn('flex min-h-16 w-full items-center gap-3 rounded-2xl border-2 px-3 py-2 text-left active:scale-[0.99]', entregado ? 'border-verde/60 bg-verde/10' : 'border-rojo/50 bg-rojo/8')}
                  >
                    <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-xl border-2', entregado ? 'border-verde bg-verde text-white' : 'border-rojo/60 text-rojo')}>
                      {entregado ? <Check className="size-6" /> : <Minus className="size-6" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-mono text-lg font-bold">{r.nombre}</span>
                      <span className="block truncate text-sm text-suave">{entregado ? r.cliente : 'No se entregó'}</span>
                    </span>
                    <span className="numeros text-lg font-bold">{fmtBultos(r.bultos)}</span>
                  </button>
                )
              })}
            </div>
          </section>
        )}

        <section>
          <Rotulo>Bultos entregados</Rotulo>
          <Paso
            valor={valorBultos}
            max={Math.max(p.bultos, valorBultos ?? 0) + 50}
            alCambiar={(n) => {
              setTocados(true)
              setBultos(n)
            }}
          />
          {valorBultos == null ? (
            <div className="mt-1.5 text-base font-semibold text-naranja">Escribí cuántos bultos entregaste (iban {fmtBultos(p.bultos)}).</div>
          ) : (
            (esEntregaParcial(valorBultos, p.bultos) ? (
              <div className="mt-1.5 text-base font-semibold text-naranja">Iban {fmtBultos(p.bultos)}: queda como entrega parcial.</div>
            ) : (
              redondearBultos(valorBultos) > redondearBultos(p.bultos) && <div className="mt-1.5 text-base font-semibold text-naranja">Iban {fmtBultos(p.bultos)}: estás marcando más de los que iban.</div>
            ))
          )}
        </section>

        <CampoFotosRemito
          fotos={fotos}
          setFotos={setFotos}
          preparando={preparando}
          setPreparando={setPreparando}
          remitos={p.remitos.length - noEntregados.size}
          sinFoto={sinFoto}
          setSinFoto={setSinFoto}
          conFotosPrevias={conFotosPrevias}
          recuperadas={recuperadas}
        />

        <section>
          <Rotulo>¿Quién recibe?</Rotulo>
          <CampoGrande value={receptor} onChange={(e) => setReceptor(e.target.value)} placeholder="Nombre y aclaración" maxLength={120} autoComplete="off" />
        </section>

        <section>
          <Rotulo>Nota (opcional)</Rotulo>
          <textarea
            value={nota}
            onChange={(e) => setNota(e.target.value)}
            rows={2}
            maxLength={1000}
            placeholder="Algo que logística tenga que saber"
            className="w-full rounded-2xl border-2 border-borde bg-superficie px-4 py-3 text-lg outline-none placeholder:text-tenue focus:border-celeste"
          />
        </section>
      </div>
    </Hoja>
  )
}

export function HojaNoPude({ p, abierta, alCerrar, hacer }: { p: ParadaChofer | null; abierta: boolean; alCerrar: () => void; hacer: Hacer }) {
  const [motivo, setMotivo] = useState<MotivoNoEntrega | null>(null)
  const [nota, setNota] = useState('')
  const [foto, setFoto] = useState<Blob | null>(null)
  const [guardando, setGuardando] = useState(false)
  useEffect(() => {
    if (!abierta) return
    setMotivo(null)
    setNota('')
    setFoto(null)
  }, [abierta])
  if (!p) return null
  const faltaNota = motivo === 'otro' && !nota.trim()

  const confirmar = async () => {
    if (!motivo || faltaNota) return
    setGuardando(true)
    try {
      // La foto del lugar (opcional) va detrás del "no pude", como las del remito.
      const fotos = foto ? [{ foto, miniatura: await hacerMiniatura(foto) }] : []
      await hacer({ tipo: 'no_entregada', id: nuevoId(), ts: ahoraMs(), paradaId: p.id, motivo, nota: nota.trim() || null, fotos: fotos.length }, fotos)
      alCerrar()
    } finally {
      setGuardando(false)
    }
  }

  return (
    <Hoja
      abierta={abierta}
      alCerrar={alCerrar}
      titulo="No pude entregar"
      subtitulo={nombreLegible(p.destino.nombre, p.destino.direccion)}
      pie={
        <BotonGrande variante="peligro" onClick={confirmar} cargando={guardando} disabled={!motivo || faltaNota}>
          {!motivo ? 'Elegí el motivo' : faltaNota ? 'Contá qué pasó en la nota' : 'Confirmar: no se entregó'}
        </BotonGrande>
      }
    >
      <div className="space-y-5">
        <section>
          <Rotulo>¿Qué pasó?</Rotulo>
          <div className="space-y-2">
            {MOTIVOS.map((m) => (
              <button
                key={m.id}
                onClick={() => setMotivo(m.id)}
                className={cn(
                  'flex min-h-16 w-full items-center gap-3 rounded-2xl border-2 px-4 py-2 text-left active:scale-[0.99]',
                  motivo === m.id ? 'border-rojo bg-rojo/10' : 'border-borde bg-superficie',
                )}
              >
                <span className={cn('size-6 shrink-0 rounded-full border-2', motivo === m.id ? 'border-rojo bg-rojo shadow-[inset_0_0_0_3px_var(--t-fondo)]' : 'border-texto/30')} />
                <span>
                  <span className="block text-lg font-bold">{m.texto}</span>
                  <span className="block text-sm text-suave">{m.detalle}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
        <section>
          <Rotulo>Nota {motivo === 'otro' ? '' : '(opcional)'}</Rotulo>
          <textarea
            value={nota}
            onChange={(e) => setNota(e.target.value)}
            rows={2}
            maxLength={1000}
            placeholder="Ej.: persiana baja, nadie atiende el timbre"
            className="w-full rounded-2xl border-2 border-borde bg-superficie px-4 py-3 text-lg outline-none placeholder:text-tenue focus:border-celeste"
          />
        </section>
        <section>
          <Rotulo>Foto (opcional)</Rotulo>
          <CampoFoto foto={foto} alCambiar={setFoto} texto="Sacar foto del lugar" />
        </section>
      </div>
    </Hoja>
  )
}

export function HojaGastos({ gastos, abierta, alCerrar, hacer }: { gastos: GastoChofer[]; abierta: boolean; alCerrar: () => void; hacer: Hacer }) {
  const [tipo, setTipo] = useState<TipoGastoChofer>('peaje')
  const [importe, setImporte] = useState('')
  const [nota, setNota] = useState('')
  const [foto, setFoto] = useState<Blob | null>(null)
  const [guardando, setGuardando] = useState(false)
  // La confirmación queda adentro de la hoja (el aviso del mapa queda tapado): así no se carga dos veces.
  const [guardado, setGuardado] = useState<{ texto: string; sinSenal: boolean; n: number } | null>(null)
  useEffect(() => {
    if (!abierta) setGuardado(null)
  }, [abierta])
  // "1.850,50" y "1850.50" (el punto del teclado numérico) son lo mismo: mil ochocientos cincuenta con cincuenta.
  const leido = leerImporte(importe)
  const valor = leido ?? 0
  const valido = leido != null

  const guardar = async () => {
    if (!valido) return
    setGuardando(true)
    try {
      await hacer({ tipo: 'gasto', id: nuevoId(), ts: ahoraMs(), gasto: tipo, importe: valor, nota: nota.trim() || null }, foto)
      const nombre = TIPOS_GASTO.find((t) => t.id === tipo)?.texto ?? 'Gasto'
      setGuardado({ texto: `${nombre} de ${pesosExactos(valor)}`, sinSenal: !navigator.onLine || cola.actual.sinConexion, n: Date.now() })
      setImporte('')
      setNota('')
      setFoto(null)
    } finally {
      setGuardando(false)
    }
  }
  const total = gastos.reduce((s, g) => s + g.importe, 0)

  return (
    <Hoja
      abierta={abierta}
      alCerrar={alCerrar}
      titulo="Gastos"
      subtitulo="Peajes, estacionamiento y lo que pagues en el día."
      pie={
        <div className="space-y-2">
          <AnimatePresence initial={false}>
            {guardado && !importe && (
              <motion.div
                key={guardado.n}
                role="status"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="flex items-start gap-2.5 rounded-2xl border-2 border-verde/50 bg-verde/12 px-4 py-3"
              >
                <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-verde" />
                <div>
                  <div className="text-lg leading-tight font-bold">{guardado.texto}: guardado</div>
                  <div className="text-sm text-suave">{guardado.sinSenal ? 'Sin señal: se manda solo cuando vuelva. ' : ''}Ya está en la lista de abajo. Podés cargar otro o cerrar.</div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          <BotonGrande onClick={guardar} cargando={guardando} disabled={!valido} icono={<CircleDollarSign className="size-6" />}>
            {valido ? `Guardar ${pesosExactos(valor)}` : 'Poné el importe'}
          </BotonGrande>
        </div>
      }
    >
      <div className="space-y-5">
        <section>
          <Rotulo>Tipo</Rotulo>
          <div className="grid grid-cols-2 gap-2">
            {TIPOS_GASTO.map((t) => (
              <button
                key={t.id}
                onClick={() => setTipo(t.id)}
                className={cn('h-14 rounded-2xl border-2 text-lg font-bold active:scale-[0.98]', tipo === t.id ? 'border-magenta bg-magenta text-white' : 'border-borde bg-superficie')}
              >
                {t.texto}
              </button>
            ))}
          </div>
        </section>
        <section>
          <Rotulo>Importe</Rotulo>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 font-display text-2xl font-bold text-suave">$</span>
            <input
              inputMode="decimal"
              value={importe}
              onChange={(e) => setImporte(e.target.value.replace(/[^\d.,]/g, ''))}
              placeholder="0"
              className="numeros h-16 w-full rounded-2xl border-2 border-borde bg-superficie pr-4 pl-10 font-display text-3xl font-bold outline-none focus:border-celeste"
              aria-label="Importe"
            />
          </div>
        </section>
        <section>
          <Rotulo>Foto del ticket (opcional)</Rotulo>
          <CampoFoto foto={foto} alCambiar={setFoto} texto="Sacar foto del ticket" />
        </section>
        <section>
          <Rotulo>Nota (opcional)</Rotulo>
          <CampoGrande value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ej.: Autopista Riccheri" maxLength={500} />
        </section>

        {gastos.length > 0 && (
          <section>
            <Rotulo>Cargados hoy · {pesosExactos(total)}</Rotulo>
            <ul className="divide-y divide-borde rounded-2xl border border-borde bg-superficie">
              {gastos.map((g) => (
                <li key={g.id} className="flex items-center gap-3 px-4 py-3 text-base">
                  <span className="font-semibold">{TIPOS_GASTO.find((t) => t.id === g.tipo)?.texto ?? g.tipo}</span>
                  <span className="min-w-0 flex-1 truncate text-suave">{g.nota ?? ''}</span>
                  <span className="text-sm text-tenue">{horaDe(g.ts)}</span>
                  <span className="numeros font-bold">{pesosExactos(g.importe)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Hoja>
  )
}
