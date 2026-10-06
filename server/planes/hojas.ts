/**
 * Hoja de ruta (paradas en orden, para el chofer) y hoja de carga (orden inverso por vuelta: lo
 * último que se entrega entra primero al camión; también la usa el WMS) de una jornada.
 */
import { and, asc, count, eq, inArray, ne } from 'drizzle-orm'
import type { JornadaPlan } from '../../shared/optimizador/tipos'
import type { HojaJornada, ParadaHoja } from '../../shared/planes/tipos'
import type { Executor } from '../db/client'
import { depositos, destinos, jornadas, paradas, pedidos, planes, rastreadores, transportistas, vehiculos } from '../db/schema'
import { rastreadoresDeJornadas } from '../rastreo/asignaciones'
import { ErrorPlan } from './dia'

export async function hojaJornada(db: Executor, fecha: string, jornadaId: number, tipo: 'ruta' | 'carga'): Promise<HojaJornada> {
  const [fila] = await db
    .select({ j: jornadas, p: planes, v: vehiculos, t: transportistas })
    .from(jornadas)
    .innerJoin(planes, eq(planes.id, jornadas.planId))
    .innerJoin(vehiculos, eq(vehiculos.id, jornadas.vehiculoId))
    .leftJoin(transportistas, eq(transportistas.id, vehiculos.transportistaId))
    .where(eq(jornadas.id, jornadaId))
  if (!fila || fila.p.fecha !== fecha || fila.j.origen !== 'tms' || fila.j.estado === 'cancelada') throw new ErrorPlan(404, 'Ese camión no está en el plan de este día.')
  const { j, p, v, t } = fila
  const [dep] = p.depositoId ? await db.select().from(depositos).where(eq(depositos.id, p.depositoId)) : await db.select().from(depositos).limit(1)

  const ps = await db
    .select({ parada: paradas, destino: destinos })
    .from(paradas)
    .innerJoin(destinos, eq(destinos.id, paradas.destinoId))
    .where(eq(paradas.jornadaId, j.id))
    .orderBy(asc(paradas.vuelta), asc(paradas.orden))
  const remitos = ps.length
    ? await db
        .select()
        .from(pedidos)
        // Lo que Odoo anuló no se carga ni se entrega (igual que la salida para el WMS).
        .where(
          and(
            inArray(
              pedidos.paradaId,
              ps.map((x) => x.parada.id),
            ),
            ne(pedidos.estado, 'anulado'),
          ),
        )
        .orderBy(asc(pedidos.nombre))
    : []

  const plan = j.plan as JornadaPlan | null
  // El rastreador GPS que lleva (o el último que llevó): va arriba, para entregarlo y que vuelva.
  const rastreador = (await rastreadoresDeJornadas(db, [j.id])).get(j.id)?.nombre ?? null
  const [{ activos }] = await db.select({ activos: count() }).from(rastreadores).where(eq(rastreadores.activo, true))
  // Una parada sin nada vigente (todo lo anuló Odoo) no se imprime: el chofer no tiene que ir.
  const conRemitos = ps.filter((x) => remitos.some((r) => r.paradaId === x.parada.id))
  const numeros = [...new Set(conRemitos.map((x) => x.parada.vuelta))].sort((a, b) => a - b)
  const vueltas = numeros.map((n, i) => {
    const lista: ParadaHoja[] = conRemitos
      .filter((x) => x.parada.vuelta === n)
      .map((x, k) => {
        const rs = remitos.filter((r) => r.paradaId === x.parada.id)
        return {
          orden: k + 1,
          destino: {
            id: x.destino.id,
            nombre: x.destino.nombre,
            direccion: x.destino.direccion,
            localidad: x.destino.localidad,
            telefono: x.destino.telefono,
            notas: x.destino.notas,
            esExpreso: x.destino.esExpreso,
          },
          remitos: rs.map((r) => ({
            id: r.id,
            nombre: r.nombre,
            cliente: r.clienteNombre,
            bultos: r.bultos,
            expreso: r.expreso,
            venta: r.venta,
            codigoWms: r.codigoWms,
            observaciones: r.observaciones,
          })),
          bultos: Math.round(rs.reduce((s, r) => s + r.bultos, 0) * 100) / 100,
          ventanas: x.destino.ventanas,
          eta: x.parada.etaLlegada,
          etaSalida: x.parada.etaSalida,
        }
      })
    const vp = plan?.vueltas.find((v) => v.numero === n) ?? plan?.vueltas[i]
    return {
      numero: i + 1,
      salida: vp?.salida ?? null,
      regreso: vp?.regreso ?? null,
      bultos: Math.round(lista.reduce((s, x) => s + x.bultos, 0) * 100) / 100,
      paradas: tipo === 'carga' ? [...lista].reverse() : lista,
    }
  })

  return {
    tipo,
    fecha,
    plan: { estado: p.estado },
    jornada: {
      id: j.id,
      color: j.color,
      vehiculo: v.nombre,
      patente: v.patente,
      transportista: t?.nombre ?? null,
      chofer: j.choferNombre,
      codigo: j.codigo,
      inicioMin: j.inicioMin,
      finMin: plan?.paradas ? plan.fin : null,
      finModo: j.finModo,
      rastreador,
    },
    conRastreadores: activos > 0,
    deposito: { nombre: dep?.nombre ?? 'Depósito', direccion: dep?.direccion ?? '' },
    vueltas,
  }
}
