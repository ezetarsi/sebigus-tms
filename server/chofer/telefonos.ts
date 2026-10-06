/**
 * Logística y los teléfonos de una jornada, durante el día: ver quién entró con el código, desconectar un teléfono y
 * cambiar el código (el QR o el código se compartió por WhatsApp con alguien que no es del camión).
 *
 *   GET    /api/vivo/jornadas/:id/telefonos            los teléfonos que entraron (nombre, modelo, cuándo, último contacto)
 *   DELETE /api/vivo/jornadas/:id/telefonos/:telefono  lo desconecta (analista)
 *   POST   /api/vivo/jornadas/:id/codigo               código nuevo y todos los teléfonos desconectados (analista)
 *
 * Desconectar BORRA el token (queda en la bitácora quién era): no vuelve nunca, ni siquiera para mandar su cola cuando
 * la jornada termina (un token revocado al volver a borrador sí, ver auth.ts). El chofer de verdad, si era él, ve
 * "volvé a ingresar el código" y lo que tenía en la cola sigue guardado en su teléfono: entra con el código (el nuevo,
 * si se cambió) y lo manda.
 */
import { and, asc, eq, like } from 'drizzle-orm'
import type { Hono } from 'hono'
import { nuevoCodigoJornada, requiereRol, requiereUsuario } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import type { Db } from '../db/client'
import { dispositivos, eventos, jornadas } from '../db/schema'
import { idDispositivo } from './servicio'

/**
 * Un teléfono se identifica por el principio del hash de su token (el token no sale nunca del servidor). Es el mismo id
 * que queda en sus posiciones y latidos (`dispositivo`): el que sigue el seguimiento se puede reconocer en esta lista.
 */
const idTelefono = idDispositivo

export type TelefonoJornada = {
  id: string
  nombre: string | null
  agente: string | null
  creado: string
  ultimo: string | null
  /** Revocado al terminar, cancelar o volver a borrador (con la jornada viva ya no entra). */
  revocado: string | null
}

export async function telefonosDeJornada(db: Db, jornadaId: number): Promise<TelefonoJornada[]> {
  const filas = await db.select().from(dispositivos).where(eq(dispositivos.jornadaId, jornadaId)).orderBy(asc(dispositivos.creado))
  return filas.map((d) => ({
    id: idTelefono(d.tokenHash),
    nombre: d.nombre,
    agente: d.agente,
    creado: d.creado.toISOString(),
    ultimo: d.ultimo?.toISOString() ?? null,
    revocado: d.revocado?.toISOString() ?? null,
  }))
}

/** Desconecta teléfonos de la jornada (todos, o el de ese id). Devuelve cuántos. */
export async function desconectarTelefonos(db: Db, jornadaId: number, usuarioId: number | null, telefono?: string, motivo = 'desconectado'): Promise<number> {
  return db.transaction(async (tx) => {
    const filtro = telefono ? and(eq(dispositivos.jornadaId, jornadaId), like(dispositivos.tokenHash, `${telefono}%`)) : eq(dispositivos.jornadaId, jornadaId)
    const borrados = await tx.delete(dispositivos).where(filtro).returning()
    if (borrados.length) {
      await tx.insert(eventos).values({
        usuarioId,
        jornadaId,
        tipo: 'chofer.telefonos_desconectados',
        entidad: 'jornada',
        entidadId: String(jornadaId),
        datos: { motivo, telefonos: borrados.map((d) => ({ id: idTelefono(d.tokenHash), nombre: d.nombre, agente: d.agente, creado: d.creado, ultimo: d.ultimo })) },
      })
    }
    return borrados.length
  })
}

export class ErrorTelefonos extends Error {
  constructor(
    readonly status: 404 | 409,
    mensaje: string,
  ) {
    super(mensaje)
  }
}

/** Código nuevo para una jornada viva: el anterior deja de servir y todos los teléfonos quedan desconectados. */
export async function cambiarCodigo(db: Db, jornadaId: number, usuarioId: number | null, demo = false): Promise<{ codigo: string; desconectados: number; estado: string }> {
  const [j] = await db.select({ estado: jornadas.estado }).from(jornadas).where(eq(jornadas.id, jornadaId))
  if (!j) throw new ErrorTelefonos(404, 'No existe esa jornada.')
  if (j.estado !== 'confirmada' && j.estado !== 'en_curso') throw new ErrorTelefonos(409, 'El código sólo se cambia en una jornada confirmada o en curso.')
  const codigo = await nuevoCodigoJornada(db, demo)
  await db.update(jornadas).set({ codigo }).where(eq(jornadas.id, jornadaId))
  await db.insert(eventos).values({ usuarioId, jornadaId, tipo: 'chofer.codigo_nuevo', entidad: 'jornada', entidadId: String(jornadaId), datos: {} })
  const desconectados = await desconectarTelefonos(db, jornadaId, usuarioId, undefined, 'codigo_nuevo')
  return { codigo, desconectados, estado: j.estado }
}

export function registrarTelefonos(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db
  const jornadaDe = (id: string) => (/^\d+$/.test(id) ? Number(id) : null)

  app.get('/api/vivo/jornadas/:id/telefonos', requiereUsuario, async (c) => {
    const id = jornadaDe(c.req.param('id'))
    if (id == null) return c.json({ error: 'Jornada inválida' }, 400)
    return c.json({ telefonos: await telefonosDeJornada(db, id) })
  })

  app.delete('/api/vivo/jornadas/:id/telefonos/:telefono', requiereRol('analista'), async (c) => {
    const id = jornadaDe(c.req.param('id'))
    const telefono = c.req.param('telefono')
    if (id == null || !/^[0-9a-f]{16}$/.test(telefono)) return c.json({ error: 'Teléfono inválido' }, 400)
    const n = await desconectarTelefonos(db, id, c.get('usuario')!.id, telefono)
    if (!n) return c.json({ error: 'Ese teléfono ya no está conectado.' }, 404)
    return c.json({ ok: true })
  })

  app.post('/api/vivo/jornadas/:id/codigo', requiereRol('analista'), async (c) => {
    const id = jornadaDe(c.req.param('id'))
    if (id == null) return c.json({ error: 'Jornada inválida' }, 400)
    try {
      const r = await cambiarCodigo(db, id, c.get('usuario')!.id, ctx.esDemo)
      // En vivo vuelve a leer la jornada (y muestra el código nuevo).
      ctx.bus.publicar({ canal: 'vivo', tipo: 'jornada', datos: { jornadaId: id, estado: r.estado, ts: new Date().toISOString() } })
      return c.json({ codigo: r.codigo, desconectados: r.desconectados })
    } catch (err) {
      if (err instanceof ErrorTelefonos) return c.json({ error: err.message }, err.status)
      throw err
    }
  })
}
