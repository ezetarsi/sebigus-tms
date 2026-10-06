/**
 * Configuración: el depósito (dirección y punto en el mapa), los usuarios y una ayuda para ubicar
 * direcciones. Los parámetros de negocio están en server/rutas/sistema.ts (GET/PUT /api/parametros).
 *
 *   PATCH /api/depositos/:id                      nombre, dirección y punto (analista)
 *   GET   /api/configuracion/geocodificar?q=…     dirección → punto (analista)
 *   GET   /api/usuarios · POST /api/usuarios · PATCH /api/usuarios/:id · POST /api/usuarios/:id/contrasena  (admin)
 */
import { and, asc, eq, ne } from 'drizzle-orm'
import type { Hono } from 'hono'
import { z } from 'zod'
import { contrasenaAlAzar, crearUsuario, requiereRol } from '../auth'
import type { AppEnv, Contexto } from '../contexto'
import { depositos, eventos, sesiones, usuarios } from '../db/schema'
import { dentroDeAmba } from '../geo/geocodificador'
import { hashPassword } from '../passwords'
import { estimarRegresos } from '../costos/regreso'
import { enSegundoPlano } from '../trabajos'

const ROLES = ['admin', 'analista', 'monitor'] as const

const publico = (u: typeof usuarios.$inferSelect) => ({
  id: u.id,
  usuario: u.usuario,
  nombre: u.nombre,
  rol: u.rol,
  activo: u.activo,
  creado: u.creado,
  ultimoIngreso: u.ultimoIngreso,
})

export function registrarConfiguracion(app: Hono<AppEnv>, ctx: Contexto): void {
  const db = ctx.database.db

  app.patch('/api/depositos/:id', requiereRol('analista'), async (c) => {
    const id = Number(c.req.param('id'))
    const body = z
      .object({
        nombre: z.string().trim().min(1).max(120),
        direccion: z.string().trim().max(300),
        lat: z.number().min(-56).max(-21),
        lng: z.number().min(-74).max(-53),
      })
      .partial()
      .refine((d) => (d.lat == null) === (d.lng == null), 'El punto lleva latitud y longitud')
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Datos inválidos', detalle: body.error.issues }, 400)
    const [d] = await db.update(depositos).set(body.data).where(eq(depositos.id, id)).returning()
    if (!d) return c.json({ error: 'No existe ese depósito' }, 404)
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'deposito.editado', entidad: 'deposito', entidadId: String(id), datos: body.data })
    // Planificar abierto se pone al día: con el depósito en otro lado se rehacen la matriz y el dibujo.
    ctx.bus.publicar({ canal: 'pedidos', tipo: 'deposito-editado', datos: d })
    // Con el depósito en otro lado cambian los regresos estimados.
    if (body.data.lat != null) enSegundoPlano(ctx, 'Costos: regresos después de mover el depósito', estimarRegresos(ctx))
    return c.json(d)
  })

  app.get('/api/configuracion/geocodificar', requiereRol('analista'), async (c) => {
    const q = (c.req.query('q') ?? '').trim()
    if (q.length < 4) return c.json({ error: 'Escribí una dirección.' }, 400)
    const r = await ctx.geocodificador.geocodificar({ texto: q })
    if (!r) return c.json({ error: 'No encontré esa dirección. Probá con calle, altura y localidad, o mové el pin a mano.' }, 404)
    return c.json({ lat: r.lat, lng: r.lng, normalizada: r.normalizada ?? null, precision: r.precision, dudosa: r.dudosa || !dentroDeAmba(r.lat, r.lng) })
  })

  // ── Usuarios (sólo admin)

  app.get('/api/usuarios', requiereRol('admin'), async (c) => {
    const us = await db.select().from(usuarios).orderBy(asc(usuarios.usuario))
    return c.json(us.map(publico))
  })

  /** Crea un usuario con una contraseña al azar que se muestra UNA vez. */
  app.post('/api/usuarios', requiereRol('admin'), async (c) => {
    const body = z
      .object({
        usuario: z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-z0-9._-]{3,40}$/, 'El usuario va en minúsculas, sin espacios (3 a 40 letras, números, punto o guion)'),
        nombre: z.string().trim().min(1).max(80),
        rol: z.enum(ROLES),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Datos inválidos', detalle: body.error.issues }, 400)
    const [ya] = await db.select({ id: usuarios.id }).from(usuarios).where(eq(usuarios.usuario, body.data.usuario))
    if (ya) return c.json({ error: `Ya existe el usuario "${body.data.usuario}".` }, 409)
    const contrasena = contrasenaAlAzar()
    const u = await crearUsuario(db, { ...body.data, contrasena })
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'usuario.creado', entidad: 'usuario', entidadId: String(u.id), datos: { usuario: u.usuario, rol: u.rol } })
    return c.json({ usuario: publico(u), contrasena }, 201)
  })

  /** Nueva contraseña al azar (se muestra una vez) y se cierran sus sesiones abiertas. */
  app.post('/api/usuarios/:id/contrasena', requiereRol('admin'), async (c) => {
    const id = Number(c.req.param('id'))
    const contrasena = contrasenaAlAzar()
    const [u] = await db.update(usuarios).set({ hash: await hashPassword(contrasena) }).where(eq(usuarios.id, id)).returning()
    if (!u) return c.json({ error: 'No existe ese usuario' }, 404)
    if (id !== c.get('usuario')!.id) await db.delete(sesiones).where(eq(sesiones.usuarioId, id))
    await db.insert(eventos).values({ usuarioId: c.get('usuario')!.id, tipo: 'usuario.contrasena', entidad: 'usuario', entidadId: String(id) })
    return c.json({ usuario: publico(u), contrasena })
  })

  app.patch('/api/usuarios/:id', requiereRol('admin'), async (c) => {
    const id = Number(c.req.param('id'))
    const body = z
      .object({ nombre: z.string().trim().min(1).max(80), rol: z.enum(ROLES), activo: z.boolean() })
      .partial()
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Datos inválidos', detalle: body.error.issues }, 400)
    const yo = c.get('usuario')!
    const quitaAdmin = body.data.activo === false || (body.data.rol !== undefined && body.data.rol !== 'admin')
    if (id === yo.id && quitaAdmin) return c.json({ error: 'No podés desactivarte ni sacarte el rol de admin a vos mismo.' }, 400)
    if (quitaAdmin) {
      const [u] = await db.select().from(usuarios).where(eq(usuarios.id, id))
      if (u?.rol === 'admin') {
        const otros = await db.select({ id: usuarios.id }).from(usuarios).where(and(eq(usuarios.rol, 'admin'), eq(usuarios.activo, true), ne(usuarios.id, id)))
        if (!otros.length) return c.json({ error: 'Tiene que quedar al menos un admin activo.' }, 400)
      }
    }
    const [u] = await db.update(usuarios).set(body.data).where(eq(usuarios.id, id)).returning()
    if (!u) return c.json({ error: 'No existe ese usuario' }, 404)
    if (body.data.activo === false) await db.delete(sesiones).where(eq(sesiones.usuarioId, id))
    await db.insert(eventos).values({ usuarioId: yo.id, tipo: 'usuario.editado', entidad: 'usuario', entidadId: String(id), datos: body.data })
    return c.json(publico(u))
  })
}
