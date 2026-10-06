/**
 * Estado del sistema: cómo está conectado Odoo (y si escribe), la última lectura, el mapa vial, la
 * base y la historia importada para costos. "Leer Odoo ahora" trae lo último sin esperar.
 */
import { CheckCircle2, CircleAlert, Database, History, Map as IconoMapa, PenLine, RefreshCw, Route, XCircle } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { useDatos } from '@/lib/useDatos'
import { useVivo } from '@/lib/vivo'
import { Boton } from '@/ui/Boton'
import { Cargando, MensajeError } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { fechaLarga } from '../costos/comun'
import { Bloque } from './Configuracion'

type Estado = {
  version: string
  base: string
  odoo: {
    modo: 'apagado' | 'snapshot' | 'jsonrpc'
    escribe: boolean
    ultimaSync: { inicio: string; fin: string | null; origen: string; ok: boolean | null; resumen: { pedidos?: number; pendientes?: number; destinosNuevos?: number; ms?: number } | null; error: string | null } | null
  }
  motor: string
  produccion: boolean
}
type Historia = { jornadas: number; desde: string | null; hasta: string | null; conRegreso: number; sinDato: number; dudosas: number; importando: boolean }

const MODOS = { apagado: 'Apagado', snapshot: 'Foto de Producción (desarrollo)', jsonrpc: 'Odoo de verdad (JSON-RPC)' }
const MOTORES: Record<string, string> = { osrm: 'OSRM propio (mapa vial de AMBA)', 'osrm-demo': 'OSRM público de demostración', distancia: 'Estimación por distancia (sin mapa vial)' }

function hace(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'recién'
  if (s < 3600) return `hace ${Math.round(s / 60)} min`
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`
  return new Date(iso).toLocaleString('es-AR', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function Linea({ icono, titulo, children, tono }: { icono: ReactNode; titulo: string; children: ReactNode; tono?: 'bien' | 'mal' | 'ojo' }) {
  return (
    <div className="flex items-start gap-3 border-t border-borde/60 py-3 first:border-t-0 first:pt-0">
      <span className={cn('mt-0.5', tono === 'bien' ? 'text-verde' : tono === 'mal' ? 'text-rojo' : tono === 'ojo' ? 'text-naranja' : 'text-tenue')}>{icono}</span>
      <div className="min-w-0 flex-1">
        <div className="text-xs text-tenue">{titulo}</div>
        <div className="text-sm">{children}</div>
      </div>
    </div>
  )
}

export function Sistema() {
  const { puedeEditar } = useSesion()
  const estado = useDatos<Estado>('/api/sistema/estado')
  const historia = useDatos<Historia>('/api/costos/historia')
  const [leyendo, setLeyendo] = useState(false)
  const [estimando, setEstimando] = useState(false)
  useVivo(['pedidos', 'costos'], (e) => {
    if (e.tipo === 'sincronizado') void estado.recargar()
    if (e.canal === 'costos') void historia.recargar()
  })

  if (!estado.datos) return estado.error ? <MensajeError alReintentar={() => void estado.recargar()}>{estado.error}</MensajeError> : <Cargando />
  const e = estado.datos
  const s = e.odoo.ultimaSync
  const h = historia.datos

  const leer = async () => {
    setLeyendo(true)
    try {
      const r = await post<{ pedidos: number; pendientes: number; destinosNuevos: number; ms: number }>('/api/sistema/sincronizar')
      toast.success(`Odoo leído: ${r.pedidos} remitos (${r.pendientes} pendientes), ${r.destinosNuevos} destinos nuevos.`)
      void estado.recargar()
      setTimeout(() => void historia.recargar(), 1500)
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setLeyendo(false)
    }
  }
  const estimar = async () => {
    setEstimando(true)
    try {
      const r = await post<{ jornadas: number }>('/api/costos/historia/regresos')
      toast.success(r.jornadas ? `Recalculé el regreso de ${r.jornadas} jornada(s).` : 'Los regresos ya estaban al día.')
      void historia.recargar()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setEstimando(false)
    }
  }

  return (
    <div className="space-y-5">
      {estado.error && <MensajeError alReintentar={() => void estado.recargar()}>{estado.error}</MensajeError>}
      <Bloque
        titulo="Odoo"
        bajada="De Odoo se leen los remitos, clientes, transportistas, vehículos y citaciones (con sus hojas de ruta)."
        derecha={
          puedeEditar && (
            <Boton variante="primario" icono={<RefreshCw className={cn('size-4', leyendo && 'animate-spin')} />} disabled={leyendo || e.odoo.modo === 'apagado'} onClick={() => void leer()}>
              Leer Odoo ahora
            </Boton>
          )
        }
      >
        <Linea icono={<Database className="size-4" />} titulo="Conexión" tono={e.odoo.modo === 'apagado' ? 'mal' : 'bien'}>
          {MODOS[e.odoo.modo]}
        </Linea>
        <Linea icono={<PenLine className="size-4" />} titulo="Escritura en Odoo" tono={e.odoo.escribe ? 'ojo' : undefined}>
          {e.odoo.escribe ? (
            <>
              <Insignia tono="naranja">prendida</Insignia> el TMS escribe citaciones, hojas de ruta y entregas
            </>
          ) : (
            <>
              <Insignia>apagada</Insignia> <span className="text-suave">el TMS sólo lee (se prende con ODOO_ESCRITURA=1 en el servidor)</span>
            </>
          )}
        </Linea>
        <Linea
          icono={s?.ok === false ? <XCircle className="size-4" /> : s?.ok ? <CheckCircle2 className="size-4" /> : <CircleAlert className="size-4" />}
          titulo="Última lectura"
          tono={s?.ok === false ? 'mal' : s?.ok ? 'bien' : 'ojo'}
        >
          {s ? (
            <>
              {hace(s.inicio)} <span className="text-suave">({s.origen.replace('usuario:', 'la pidió ')})</span>
              {s.ok && s.resumen && (
                <span className="block text-xs text-suave">
                  {s.resumen.pedidos} remitos, {s.resumen.pendientes} pendientes, {s.resumen.destinosNuevos} destinos nuevos · {s.resumen.ms} ms
                </span>
              )}
              {s.error && <span className="block text-xs text-rojo">{s.error}</span>}
              {s.ok == null && <span className="block text-xs text-naranja">Todavía leyendo…</span>}
            </>
          ) : (
            'Nunca'
          )}
        </Linea>
      </Bloque>

      <Bloque
        titulo="Historia para costos"
        bajada="Las citaciones despachadas de Odoo se importan como jornadas para medir, con sus hojas de ruta. El regreso al depósito se estima con el mapa vial (Odoo no dice cuál fue la última parada)."
        derecha={
          puedeEditar && (
            <Boton icono={<Route className={cn('size-4', estimando && 'animate-pulse')} />} cargando={estimando} onClick={() => void estimar()}>
              Recalcular regresos
            </Boton>
          )
        }
      >
        {historia.error && (
          <div className="mb-3">
            <MensajeError alReintentar={() => void historia.recargar()}>No se pudo leer la historia: {historia.error}</MensajeError>
          </div>
        )}
        {!h ? (
          !historia.error && <Cargando />
        ) : (
          <>
            <Linea icono={<History className="size-4" />} titulo="Citaciones importadas (sin retiros)" tono={h.jornadas ? 'bien' : 'ojo'}>
              {h.jornadas ? (
                <>
                  {h.jornadas} jornadas, del {fechaLarga(h.desde!)} al {fechaLarga(h.hasta!)}
                  {h.importando && <span className="ml-2 text-xs text-naranja">importando…</span>}
                </>
              ) : (
                'Todavía ninguna: se importan después de leer Odoo.'
              )}
            </Linea>
            <Linea icono={<Route className="size-4" />} titulo="Regreso al depósito estimado" tono={h.jornadas && h.conRegreso < h.jornadas ? 'ojo' : 'bien'}>
              {h.conRegreso} de {h.jornadas}
              {h.sinDato > 0 && <span className="text-suave"> · {h.sinDato} sin dato (no se pudieron ubicar sus paradas)</span>}
            </Linea>
            <Linea icono={<CircleAlert className="size-4" />} titulo="Con datos dudosos" tono={h.dudosas ? 'ojo' : 'bien'}>
              {h.dudosas ? `${h.dudosas} citaciones (se ven marcadas en Costos)` : 'Ninguna'}
            </Linea>
          </>
        )}
      </Bloque>

      <Bloque titulo="Servidor">
        <Linea icono={<IconoMapa className="size-4" />} titulo="Mapa vial (tiempos y recorridos)" tono={e.motor === 'osrm' ? 'bien' : 'ojo'}>
          {MOTORES[e.motor] ?? e.motor}
        </Linea>
        <Linea icono={<Database className="size-4" />} titulo="Base de datos">
          {e.base === 'pglite' ? 'PostgreSQL embebido (desarrollo)' : 'PostgreSQL'}
        </Linea>
        <Linea icono={<CheckCircle2 className="size-4" />} titulo="Versión" tono="bien">
          {e.version} {e.produccion ? <Insignia tono="verde">producción</Insignia> : <Insignia>desarrollo</Insignia>}
        </Linea>
      </Bloque>
    </div>
  )
}
