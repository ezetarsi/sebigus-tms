/**
 * La jornada que ve el chofer = la última que mandó el servidor + lo que hizo y todavía no se
 * envió (la cola). `aplicarOp` repite en el teléfono lo mismo que hace el servidor, así la pantalla
 * responde al instante con o sin señal.
 */
import { estaCerrada, type GastoChofer, type MiJornada, type OpChofer, type ParadaChofer } from '@shared/chofer'
import { instanteBA } from '@shared/tiempo'
import { esEntregaParcial, redondearBultos, sumaBultos } from './numeros'

const iso = (ms: number) => new Date(ms).toISOString()

export function todasLasParadas(j: MiJornada): ParadaChofer[] {
  return j.vueltas.flatMap((v) => v.paradas)
}

function conParadas(j: MiJornada, fn: (p: ParadaChofer) => ParadaChofer): MiJornada {
  return { ...j, vueltas: j.vueltas.map((v) => ({ ...v, paradas: v.paradas.map(fn) })) }
}

/** La próxima sin cerrar queda "en camino" (si no hay una en el lugar). */
function marcarProxima(j: MiJornada): MiJornada {
  const abiertas = todasLasParadas(j).filter((p) => !estaCerrada(p.estado))
  if (abiertas.some((p) => p.estado === 'en_destino')) return j
  const proxima = abiertas[0]?.id
  return conParadas(j, (p) => {
    if (estaCerrada(p.estado)) return p
    if (p.id === proxima) return p.estado === 'en_camino' ? p : { ...p, estado: 'en_camino' }
    return p.estado === 'en_camino' ? { ...p, estado: 'pendiente' } : p
  })
}

function iniciarSiHaceFalta(j: MiJornada, ts: number): MiJornada {
  if (j.estado !== 'confirmada') return j
  return { ...j, estado: 'en_curso', inicioReal: j.inicioReal ?? iso(ts) }
}

export function aplicarOp(j: MiJornada, op: OpChofer): MiJornada {
  switch (op.tipo) {
    case 'iniciar':
      return marcarProxima(iniciarSiHaceFalta(j, op.ts))
    case 'llegue': {
      const k = iniciarSiHaceFalta(j, op.ts)
      const p = todasLasParadas(k).find((x) => x.id === op.paradaId)
      if (!p || estaCerrada(p.estado)) return k
      return conParadas(k, (x) =>
        x.id === op.paradaId ? { ...x, estado: 'en_destino', llegadaReal: x.llegadaReal ?? iso(op.ts) } : x.estado === 'en_camino' ? { ...x, estado: 'pendiente' } : x,
      )
    }
    case 'entregada': {
      const k = iniciarSiHaceFalta(j, op.ts)
      const no = new Set(op.remitosNoEntregados ?? [])
      const r = conParadas(k, (x) => {
        if (x.id !== op.paradaId) return x
        const entregadosBultos = sumaBultos(x.remitos.filter((r) => !no.has(r.id)))
        const bultos = redondearBultos(op.bultosEntregados ?? entregadosBultos)
        // Como lo decide el servidor: con los bultos como los ve el chofer (un decimal).
        const parcial = no.size > 0 || esEntregaParcial(bultos, x.bultos)
        // Las fotos del remito: las de esta entrega (se suben detrás) o las que ya tenía (una corrección).
        const anunciadas = op.fotos ?? 0
        const conFotos = anunciadas > 0 || tieneFotosDelRemito(x)
        return {
          ...x,
          estado: parcial ? 'parcial' : 'entregada',
          llegadaReal: x.llegadaReal && x.llegadaReal <= iso(op.ts) ? x.llegadaReal : iso(op.ts),
          salidaReal: iso(op.ts),
          receptor: op.receptor ?? null,
          nota: op.nota ?? null,
          motivo: null,
          bultosEntregados: bultos,
          fotosEsperadas: x.fotosEsperadas + anunciadas,
          sinFoto: conFotos ? null : (op.sinFoto ?? null),
          remitos: x.remitos.map((r) => ({ ...r, estado: no.has(r.id) ? 'no_entregado' : 'entregado' })),
        }
      })
      return marcarProxima(r)
    }
    case 'no_entregada': {
      const k = iniciarSiHaceFalta(j, op.ts)
      const r = conParadas(k, (x) =>
        x.id === op.paradaId
          ? {
              ...x,
              estado: 'no_entregada',
              llegadaReal: x.llegadaReal && x.llegadaReal <= iso(op.ts) ? x.llegadaReal : iso(op.ts),
              salidaReal: iso(op.ts),
              motivo: op.motivo,
              nota: op.nota ?? null,
              receptor: null,
              bultosEntregados: 0,
              sinFoto: null,
              remitos: x.remitos.map((r) => ({ ...r, estado: 'no_entregado' })),
            }
          : x,
      )
      return marcarProxima(r)
    }
    case 'gasto': {
      const g: GastoChofer = { id: -op.ts, tipo: op.gasto, importe: op.importe, nota: op.nota ?? null, ts: iso(op.ts), conFoto: false }
      return { ...j, gastos: [...j.gastos, g] }
    }
    case 'terminar': {
      if (j.estado === 'terminada') return j
      const k = iniciarSiHaceFalta(j, op.ts)
      const r = conParadas(k, (x) => (estaCerrada(x.estado) ? x : { ...x, estado: 'no_entregada', motivo: 'sin_tiempo', bultosEntregados: 0 }))
      return { ...r, estado: 'terminada', finReal: iso(op.ts) }
    }
    case 'posiciones':
    // Las fotos se ven por la cola (las que faltan subir) y por las que ya tiene el servidor.
    case 'foto':
      return j
  }
}

/** ¿La parada ya tiene fotos del remito (en el servidor, o anunciadas por una entrega que todavía se está subiendo)? */
export const tieneFotosDelRemito = (p: Pick<ParadaChofer, 'fotos' | 'fotosEsperadas'>) => p.fotosEsperadas > 0 || p.fotos.some((f) => f.tipo === 'entrega')

/** Lo que se ve: el servidor más lo pendiente de enviar. */
export function fusionar(servidor: MiJornada, pendientes: OpChofer[]): MiJornada {
  return pendientes.reduce(aplicarOp, servidor)
}

export type Progreso = { total: number; cerradas: number; entregadas: number; noEntregadas: number; bultos: number; bultosEntregados: number }

export function progreso(j: MiJornada): Progreso {
  const ps = todasLasParadas(j)
  return {
    total: ps.length,
    cerradas: ps.filter((p) => estaCerrada(p.estado)).length,
    entregadas: ps.filter((p) => p.estado === 'entregada' || p.estado === 'parcial').length,
    noEntregadas: ps.filter((p) => p.estado === 'no_entregada').length,
    bultos: redondearBultos(ps.reduce((s, p) => s + p.bultos, 0)),
    bultosEntregados: redondearBultos(ps.reduce((s, p) => s + (p.bultosEntregados ?? 0), 0)),
  }
}

/** La parada en la que está o la próxima a la que va (en el orden del plan). */
export function paradaActual(j: MiJornada): ParadaChofer | null {
  const ps = todasLasParadas(j)
  return ps.find((p) => p.estado === 'en_destino') ?? ps.find((p) => !estaCerrada(p.estado)) ?? null
}

/** Antes de esta parada hay que pasar por el depósito a cargar (empieza otra vuelta). */
export function vuelveACargar(j: MiJornada, p: ParadaChofer | null): boolean {
  if (!p || p.vuelta <= 1 || p.estado === 'en_destino') return false
  const anterior = j.vueltas.find((v) => v.numero === p.vuelta - 1)
  if (!anterior) return false
  const primeraDeSuVuelta = j.vueltas.find((v) => v.numero === p.vuelta)?.paradas.every((x) => !estaCerrada(x.estado) || x.id === p.id)
  return !!primeraDeSuVuelta && anterior.paradas.every((x) => estaCerrada(x.estado))
}

/** Margen después de la medianoche por si la última vuelta se estira. */
export const MARGEN_FIN_DEL_DIA_MIN = 120

/**
 * Hasta cuándo se mide: el cierre del día de la jornada (el código vence con el día) más un margen. Es
 * el mismo tope que se le pasa al GPS de la app Android: si nadie toca Terminé, deja de medir solo.
 */
export function hastaDeJornada(fecha: string): number {
  return instanteBA(fecha, 24 * 60 + MARGEN_FIN_DEL_DIA_MIN).getTime()
}

/**
 * ¿El GPS tiene que estar midiendo? `null` = todavía no se sabe (la jornada no cargó, por ejemplo al
 * abrir la app sin señal): no se toca el servicio.
 *  - Mide con la jornada en curso (también si el "Iniciar" todavía no salió del teléfono).
 *  - Con la jornada vuelta a borrador sigue midiendo si el chofer ya había arrancado: sigue en la calle.
 *  - Deja de medir al terminar o al salir (lo que quedó guardado se manda igual, aunque no haya señal) y
 *    cuando cerró el día del plan (`hastaDeJornada`): sin "Terminé" no se sigue al chofer fuera de su jornada.
 */
export function rastreoActivo(j: MiJornada | null, pendientes: OpChofer[], ahora: number): boolean | null {
  if (!j) return null
  if (ahora >= hastaDeJornada(j.fecha)) return false
  if (j.estado === 'en_curso') return true
  if (j.estado === 'borrador') return j.inicioReal != null || pendientes.some((o) => o.tipo !== 'posiciones' && o.tipo !== 'gasto' && o.tipo !== 'terminar' && o.tipo !== 'foto')
  return false
}

/** Logística está cambiando la jornada (o la sacó del plan): no se puede marcar nada hasta que la confirme. */
export const enEspera = (j: MiJornada) => j.estado === 'borrador' || j.estado === 'cancelada'

/** Número de la parada en toda la jornada (1..n). */
export function numeroDe(j: MiJornada, paradaId: number): number {
  return todasLasParadas(j).findIndex((p) => p.id === paradaId) + 1
}
