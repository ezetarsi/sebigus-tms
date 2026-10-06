/**
 * Las fotos de los remitos firmados: varias por entrega (llegan detrás de su marca, de a una), la foto obligatoria
 * (sin foto y sin motivo la entrega no se cierra), la entrega "sin foto" con su motivo y el aviso a En vivo, la app
 * vieja que manda una sola foto (o ninguna), los límites y quién puede ver las fotos.
 */
import fs from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crearUsuario } from '../auth'
import { fotosParadas, jornadas, operacionesChofer, paradas, vehiculos } from '../db/schema'
import { fotosQueFaltan, type DetalleJornada, type EntregaParada, type MiJornada } from '../../shared/chofer'
import { MAX_FOTO_BYTES } from './fotos'
import { a, crearEntorno, fotoJpeg, ingresar, nuevoId, sembrarJornada, type Entorno } from './prueba'

let e: Entorno
let s: Awaited<ReturnType<typeof sembrarJornada>>

beforeEach(async () => {
  e = await crearEntorno()
  s = await sembrarJornada(e.db)
})
afterEach(async () => {
  await e.cerrar()
})

type Resp = { ok: boolean; repetida: boolean; estado?: string; error?: string; fotos?: number; esperadas?: number }

/** Una "foto" PNG mínima (la miniatura que hace el teléfono también es una imagen). */
const pngMini = () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], { type: 'image/png' })

/** Manda una foto suelta de la marca `opId`, como la cola del teléfono (multipart: datos, foto y miniatura). */
async function subirFoto(token: string, paradaId: number, datos: Record<string, unknown>, foto: Blob = fotoJpeg(), miniatura: Blob | null = null) {
  const fd = new FormData()
  fd.set('datos', JSON.stringify({ id: nuevoId(), ts: a(530), paradaId, de: 'entregada', ...datos }))
  fd.set('foto', foto, 'remito.jpg')
  if (miniatura) fd.set('miniatura', miniatura, 'mini.png')
  const r = await e.app.request(`/api/chofer/paradas/${paradaId}/fotos`, { method: 'POST', headers: { authorization: `Chofer ${token}` }, body: fd })
  return { status: r.status, json: (await r.json()) as Resp }
}

async function monitor(): Promise<string> {
  await crearUsuario(e.db, { usuario: 'mira', nombre: 'Mira', rol: 'monitor', contrasena: 'clave-segura-1' })
  const r = await e.app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'mira', contrasena: 'clave-segura-1' }) })
  return r.headers.get('set-cookie')!.split(';')[0]
}

const detalle = async (cookie: string) => (await (await e.app.request(`/api/vivo/jornadas/${s.jornada.id}`, { headers: { cookie } })).json()) as DetalleJornada
const parada = async (id: number) => (await e.db.select().from(paradas).where(eq(paradas.id, id)))[0]
const alertas = () => e.eventos.filter((x) => x.tipo === 'alerta').map((x) => (x.datos as { nivel: string; texto: string }))

describe('fotos de los remitos: varias por entrega', () => {
  it('la entrega dice cuántas fotos manda y cada una llega aparte, una sola vez, con su miniatura', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    await yo.post('/api/chofer/iniciar', { id: nuevoId(), ts: a(425) })
    const op = { id: nuevoId(), ts: a(525), receptor: 'Juan', fotos: 3 }
    const r = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, op)
    expect(r.status).toBe(200)
    expect(r.json.estado).toBe('entregada')
    // La entrega ya está cerrada: las fotos se esperan.
    expect(await parada(p.id)).toMatchObject({ estado: 'entregada', fotosEsperadas: 3, sinFoto: null })
    const cookie = await monitor()
    expect(fotosQueFaltan((await detalle(cookie)).paradas[0])).toBe(3)

    const f0 = await subirFoto(yo.token, p.id, { opId: op.id, orden: 0, total: 3 }, fotoJpeg(), pngMini())
    expect(f0.status).toBe(200)
    expect(f0.json).toMatchObject({ ok: true, repetida: false, fotos: 1, esperadas: 3 })
    expect((await subirFoto(yo.token, p.id, { opId: op.id, orden: 1, total: 3 })).json).toMatchObject({ repetida: false, fotos: 2 })
    // La cola reintenta (no supo si llegó): queda una sola.
    expect((await subirFoto(yo.token, p.id, { opId: op.id, orden: 1, total: 3 })).json).toMatchObject({ repetida: true, fotos: 2 })
    expect(fotosQueFaltan((await detalle(cookie)).paradas[0])).toBe(1)
    expect((await subirFoto(yo.token, p.id, { opId: op.id, orden: 2, total: 3 })).json).toMatchObject({ repetida: false, fotos: 3 })

    const filas = await e.db.select().from(fotosParadas).where(eq(fotosParadas.paradaId, p.id)).orderBy(fotosParadas.orden)
    expect(filas.map((f) => [f.opId, f.orden, f.tipo])).toEqual([
      [op.id, 0, 'entrega'],
      [op.id, 1, 'entrega'],
      [op.id, 2, 'entrega'],
    ])
    // La hora es la de la entrega (cuándo se sacó), no la de cuando llegó.
    expect(filas.every((f) => f.ts.getTime() === a(525))).toBe(true)
    for (const f of filas) expect(fs.existsSync(path.join(e.archivosDir, f.archivo))).toBe(true)
    expect(filas[0].miniatura).toMatch(/\.mini\.png$/)
    expect(filas[1].miniatura).toBeNull()

    // Logística: las tres, en orden, con la miniatura de la primera; ya no falta ninguna.
    const d = await detalle(cookie)
    expect(d.paradas[0].fotos.map((f) => [f.tipo, f.orden])).toEqual([
      ['entrega', 0],
      ['entrega', 1],
      ['entrega', 2],
    ])
    expect(d.paradas[0].fotos[0].mini).toMatch(/^\/api\/vivo\/fotos\/\d+\/parada-.+\.mini\.png$/)
    expect(d.paradas[0].foto).toBe(d.paradas[0].fotos[0].url)
    expect(d.paradas[0]).toMatchObject({ fotosEsperadas: 3, sinFoto: null })
    expect(fotosQueFaltan(d.paradas[0])).toBe(0)
    // Planificar las pide livianas.
    const ent = (await (await e.app.request(`/api/vivo/jornadas/${s.jornada.id}/entregas`, { headers: { cookie } })).json()) as { paradas: EntregaParada[] }
    expect(ent.paradas[0]).toMatchObject({ id: p.id, estado: 'entregada', receptor: 'Juan', fotosEsperadas: 3 })
    expect(ent.paradas[0].fotos).toHaveLength(3)

    // El teléfono ve las suyas (con sus URL, que piden su token).
    const mi = await yo.get<MiJornada>('/api/chofer/jornada')
    const pc = mi.json.vueltas[0].paradas[0]
    expect(pc).toMatchObject({ conFoto: true, fotosEsperadas: 3, sinFoto: null })
    expect(pc.fotos.map((f) => f.url.startsWith('/api/chofer/fotos/parada-'))).toEqual([true, true, true])

    // A En vivo: un aviso por foto nueva (el detalle se vuelve a pedir); la repetida no avisa.
    expect(e.eventos.filter((x) => x.tipo === 'parada' && (x.datos as { foto?: boolean }).foto)).toHaveLength(3)
    // Con fotos no hay aviso de "sin foto".
    expect(alertas().filter((x) => x.texto.includes('sin foto'))).toEqual([])
  })

  it('una foto suelta sólo entra detrás de su marca, en su parada y con un lugar válido', async () => {
    const yo = await ingresar(e)
    const [p1, p2] = s.paradas
    const op = { id: nuevoId(), ts: a(525), fotos: 1 }
    await yo.post(`/api/chofer/paradas/${p1.id}/entregada`, op)
    // De una marca que el servidor no tiene (no llegó, o se rechazó).
    expect((await subirFoto(yo.token, p1.id, { opId: nuevoId(), orden: 0 })).status).toBe(409)
    // De otra parada.
    expect((await subirFoto(yo.token, p2.id, { opId: op.id, orden: 0 })).status).toBe(409)
    // Que no es una foto.
    expect((await subirFoto(yo.token, p1.id, { opId: op.id, orden: 0 }, new Blob(['hola'], { type: 'image/jpeg' }))).status).toBe(400)
    // Fuera del límite de fotos por entrega.
    expect((await subirFoto(yo.token, p1.id, { opId: op.id, orden: 20 })).status).toBe(400)
    expect((await yo.post(`/api/chofer/paradas/${p2.id}/entregada`, { id: nuevoId(), ts: a(620), fotos: 21 })).status).toBe(400)
    // Demasiado grande (la cola de una app vieja con la foto sin achicar de un teléfono enorme).
    const enorme = new Uint8Array(MAX_FOTO_BYTES + 1024 * 1024)
    enorme.set([0xff, 0xd8, 0xff, 0xe0])
    expect((await subirFoto(yo.token, p1.id, { opId: op.id, orden: 0 }, new Blob([enorme], { type: 'image/jpeg' }))).status).toBe(413)
    // Sin token, nada.
    const fd = new FormData()
    fd.set('datos', JSON.stringify({ opId: op.id, orden: 0 }))
    fd.set('foto', fotoJpeg(), 'remito.jpg')
    expect((await e.app.request(`/api/chofer/paradas/${p1.id}/fotos`, { method: 'POST', body: fd })).status).toBe(401)
    expect(await e.db.$count(fotosParadas)).toBe(0)
    // Y la buena entra.
    expect((await subirFoto(yo.token, p1.id, { opId: op.id, orden: 0 })).status).toBe(200)
  })

  it('las fotos llegan aunque la jornada ya haya terminado (el teléfono estuvo sin señal hasta el final)', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    const op = { id: nuevoId(), ts: a(525), fotos: 2 }
    await yo.post(`/api/chofer/paradas/${p.id}/entregada`, op)
    await yo.post('/api/chofer/terminar', { id: nuevoId(), ts: a(700) })
    const [j] = await e.db.select().from(jornadas)
    expect(j.estado).toBe('terminada')
    expect((await subirFoto(yo.token, p.id, { opId: op.id, orden: 0, total: 2 })).status).toBe(200)
    expect((await subirFoto(yo.token, p.id, { opId: op.id, orden: 1, total: 2 })).status).toBe(200)
    expect(await e.db.$count(fotosParadas)).toBe(2)
  })
})

describe('la foto del remito es obligatoria', () => {
  it('sin fotos y sin motivo la entrega no se cierra (y se puede volver a mandar bien)', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    const op = { id: nuevoId(), ts: a(525), receptor: 'Ana', fotos: 0 }
    const r = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, op)
    expect(r.status).toBe(422)
    expect(r.json.error).toContain('Falta la foto del remito firmado')
    expect((await parada(p.id)).estado).toBe('pendiente')
    // No quedó registrada: la misma marca, con el motivo, entra.
    expect(await e.db.$count(operacionesChofer)).toBe(0)
    const bien = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, { ...op, sinFoto: { motivo: 'camara' } })
    expect(bien.status).toBe(200)
    expect(bien.json).toMatchObject({ repetida: false, estado: 'entregada' })
  })

  it('al corregir una entrega que ya tiene fotos del remito no hace falta otra', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    const op = { id: nuevoId(), ts: a(525), fotos: 1 }
    await yo.post(`/api/chofer/paradas/${p.id}/entregada`, op)
    await subirFoto(yo.token, p.id, { opId: op.id, orden: 0 })
    const r = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(530), fotos: 0, remitosNoEntregados: [s.pedidos[1].id] })
    expect(r.status).toBe(200)
    expect(r.json.estado).toBe('parcial')
    expect(await parada(p.id)).toMatchObject({ estado: 'parcial', fotosEsperadas: 1, sinFoto: null })
  })

  it('"No puedo sacar la foto": se cierra igual, queda marcada con el motivo y logística recibe el aviso', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    const op = { id: nuevoId(), ts: a(525), receptor: 'Ana', fotos: 0, sinFoto: { motivo: 'sin_firma' } }
    const r = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, op)
    expect(r.status).toBe(200)
    expect(await parada(p.id)).toMatchObject({ estado: 'entregada', sinFoto: { motivo: 'sin_firma' }, fotosEsperadas: 0 })
    expect(alertas()).toEqual([expect.objectContaining({ nivel: 'atencion', texto: 'Entregó en Juguetería A sin foto del remito: No le firmaron el remito' })])
    // Repetida (la cola reintenta): no avisa de nuevo.
    await yo.post(`/api/chofer/paradas/${p.id}/entregada`, op)
    expect(alertas()).toHaveLength(1)
    // Logística lo ve en el detalle, y el teléfono también.
    const cookie = await monitor()
    expect((await detalle(cookie)).paradas[0]).toMatchObject({ estado: 'entregada', sinFoto: { motivo: 'sin_firma' }, fotos: [] })
    expect((await yo.get<MiJornada>('/api/chofer/jornada')).json.vueltas[0].paradas[0].sinFoto).toEqual({ motivo: 'sin_firma' })

    // "Otro" con su texto.
    const p2 = s.paradas[1]
    await yo.post(`/api/chofer/paradas/${p2.id}/entregada`, { id: nuevoId(), ts: a(620), fotos: 0, sinFoto: { motivo: 'otro', texto: 'El remito se mojó' } })
    expect(alertas().at(-1)?.texto).toBe('Entregó en Expreso B sin foto del remito: El remito se mojó')
    // Un motivo que sólo pone el servidor no se acepta del teléfono.
    expect((await yo.post(`/api/chofer/paradas/${s.paradas[2].id}/entregada`, { id: nuevoId(), ts: a(820), fotos: 0, sinFoto: { motivo: 'no_informado' } })).status).toBe(400)
  })

  it('si después llega una foto del remito (una corrección), deja de estar "sin foto"', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    await yo.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(525), fotos: 0, sinFoto: { motivo: 'camara' } })
    const correccion = { id: nuevoId(), ts: a(540), fotos: 1 }
    await yo.post(`/api/chofer/paradas/${p.id}/entregada`, correccion)
    expect(await parada(p.id)).toMatchObject({ sinFoto: null, fotosEsperadas: 1 })
    await subirFoto(yo.token, p.id, { opId: correccion.id, orden: 0 })
    expect(await e.db.$count(fotosParadas)).toBe(1)
  })

  it('no pudo entregar: no hace falta foto del remito (la del lugar es opcional y llega aparte)', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[1]
    const op = { id: nuevoId(), ts: a(615), motivo: 'cerrado', nota: 'Persiana baja', fotos: 1 }
    expect((await yo.post<Resp>(`/api/chofer/paradas/${p.id}/no-entregada`, op)).json.estado).toBe('no_entregada')
    expect((await subirFoto(yo.token, p.id, { opId: op.id, orden: 0, de: 'no_entregada' })).status).toBe(200)
    const [f] = await e.db.select().from(fotosParadas)
    expect(f.tipo).toBe('no_entrega')
    expect(await parada(p.id)).toMatchObject({ estado: 'no_entregada', sinFoto: null, fotosEsperadas: 0 })
    expect(alertas().some((x) => x.texto.includes('sin foto'))).toBe(false)
  })
})

describe('la app vieja (una sola foto adentro de la marca)', () => {
  it('con la foto: se guarda como la foto del remito de esa entrega', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    const op = { id: nuevoId(), ts: a(525), receptor: 'Juan' }
    const r = await yo.multipart<Resp>(`/api/chofer/paradas/${p.id}/entregada`, op, fotoJpeg())
    expect(r.status).toBe(200)
    expect(await parada(p.id)).toMatchObject({ estado: 'entregada', fotosEsperadas: 1, sinFoto: null })
    const filas = await e.db.select().from(fotosParadas)
    expect(filas.map((f) => [f.opId, f.orden, f.tipo, f.miniatura])).toEqual([[op.id, 0, 'entrega', null]])
    const mi = await yo.get<MiJornada>('/api/chofer/jornada')
    expect(mi.json.vueltas[0].paradas[0]).toMatchObject({ conFoto: true, fotosEsperadas: 1 })
    expect(alertas().some((x) => x.texto.includes('sin foto'))).toBe(false)
  })

  it('sin la foto (la app vieja dejaba "confirmar igual"): la entrega entra, marcada "sin foto", y logística se entera', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    const r = await yo.post<Resp>(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(525) })
    expect(r.status).toBe(200)
    expect(await parada(p.id)).toMatchObject({ estado: 'entregada', sinFoto: { motivo: 'no_informado' } })
    expect(alertas().at(-1)?.texto).toBe('Entregó en Juguetería A sin foto del remito: La app no mandó la foto (versión vieja de la app)')
  })

  it('la foto de antes (en la parada) se sigue mostrando con las nuevas', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    await yo.post(`/api/chofer/paradas/${p.id}/entregada`, { id: nuevoId(), ts: a(525), fotos: 0, sinFoto: { motivo: 'camara' } })
    // Una entrega de antes de las fotos múltiples: la foto quedó en la parada.
    fs.mkdirSync(path.join(e.archivosDir, 'fotos', String(s.jornada.id)), { recursive: true })
    fs.writeFileSync(path.join(e.archivosDir, 'fotos', String(s.jornada.id), 'parada-vieja.jpg'), Buffer.from(await fotoJpeg().arrayBuffer()))
    await e.db.update(paradas).set({ foto: `fotos/${s.jornada.id}/parada-vieja.jpg`, sinFoto: null, fotosEsperadas: 1 }).where(eq(paradas.id, p.id))
    const cookie = await monitor()
    const d = await detalle(cookie)
    expect(d.paradas[0].fotos.map((f) => [f.url, f.tipo])).toEqual([[`/api/vivo/fotos/${s.jornada.id}/parada-vieja.jpg`, 'entrega']])
    expect(d.paradas[0].foto).toBe(`/api/vivo/fotos/${s.jornada.id}/parada-vieja.jpg`)
    expect((await e.app.request(d.paradas[0].foto!, { headers: { cookie } })).status).toBe(200)
  })
})

describe('quién ve las fotos', () => {
  it('logística con su sesión, y el teléfono de esa jornada (el de otra jornada, no)', async () => {
    const yo = await ingresar(e)
    const p = s.paradas[0]
    const op = { id: nuevoId(), ts: a(525), fotos: 1 }
    await yo.post(`/api/chofer/paradas/${p.id}/entregada`, op)
    await subirFoto(yo.token, p.id, { opId: op.id, orden: 0 }, fotoJpeg(), pngMini())
    const [fila] = await e.db.select().from(fotosParadas)
    const archivo = fila.archivo.split('/').pop()!
    const urlVivo = `/api/vivo/fotos/${s.jornada.id}/${archivo}`

    // Sin sesión, o con el token de un teléfono: no.
    expect((await e.app.request(urlVivo)).status).toBe(401)
    expect((await e.app.request(urlVivo, { headers: { authorization: `Chofer ${yo.token}` } })).status).toBe(401)
    // Con sesión (también el rol monitor): sí, y se puede bajar con un nombre que dice qué es.
    const cookie = await monitor()
    const ver = await e.app.request(urlVivo, { headers: { cookie } })
    expect(ver.status).toBe(200)
    expect(ver.headers.get('content-type')).toBe('image/jpeg')
    expect(ver.headers.get('content-disposition')).toBeNull()
    const bajar = await e.app.request(`${urlVivo}?descargar=1`, { headers: { cookie } })
    expect(bajar.headers.get('content-disposition')).toBe(`attachment; filename="remito-parada-${p.id}-1.jpg"`)
    expect((await e.app.request(`/api/vivo/fotos/${s.jornada.id}/..%2F..%2Fsecreto.txt`, { headers: { cookie } })).status).toBe(404)
    expect((await e.app.request(`/api/vivo/jornadas/${s.jornada.id}/entregas`)).status).toBe(401)

    // El teléfono de la jornada: sus fotos, por su URL.
    const mia = await e.app.request(`/api/chofer/fotos/${archivo}`, { headers: { authorization: `Chofer ${yo.token}` } })
    expect(mia.status).toBe(200)
    expect(mia.headers.get('content-type')).toBe('image/jpeg')
    expect((await e.app.request(`/api/chofer/fotos/${archivo}`)).status).toBe(401)
    expect((await e.app.request(`/api/chofer/fotos/..%2F..%2Fsecreto.txt`, { headers: { authorization: `Chofer ${yo.token}` } })).status).toBe(404)
    // El de otra jornada (otro camión del mismo día): esa foto no existe para él.
    const [v2] = await e.db.insert(vehiculos).values({ nombre: 'Camión 2', patente: 'ZZ999ZZ' }).returning()
    await e.db.insert(jornadas).values({ planId: s.plan.id, vehiculoId: v2.id, color: '#00a0e0', redondeo: { tipo: 'hora_cercana', toleranciaMin: 10 }, estado: 'confirmada', codigo: '654321' })
    const otro = await ingresar(e, '654321')
    expect((await e.app.request(`/api/chofer/fotos/${archivo}`, { headers: { authorization: `Chofer ${otro.token}` } })).status).toBe(404)
    // Ni puede colgarle fotos a una parada que no es suya.
    expect((await subirFoto(otro.token, p.id, { opId: op.id, orden: 1 })).status).toBe(409)
  })
})
