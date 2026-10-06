/**
 * Alcance del ruteo: la clasificación de los remitos por transportista, la zona de reparto (el AMBA por defecto) y
 * qué entra al mapa del plan (retiros y fuera de zona, aparte).
 */
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clasificarEntrega, dentroDeZona, esRepartoPropio, fueraDeZona, motivoFueraDelMapa, poligonosDeGeojson, validarPoligonos, ZONA_AMBA } from '../../shared/alcance'
import type { PlanDia, Propuesta, RespuestaAsignacion } from '../../shared/planes/tipos'
import { crearApp } from '../app'
import { crearUsuario } from '../auth'
import { Bus } from '../bus'
import { loadConfig } from '../config'
import type { AppEnv, Contexto } from '../contexto'
import { openDatabase, type Database } from '../db/client'
import { depositos, destinos, pedidos, transportistas, vehiculos } from '../db/schema'
import { MotorDistancia } from '../geo/motores'
import { silentLogger } from '../log'
import { aplicarLectura } from '../odoo/sincronizar'
import type { ContactoOdoo, LecturaOdoo, OdooTms, RemitoOdoo } from '../odoo/tipos'
import { marcarZona } from '.'

// ───────────────────────────── Clasificación ─────────────────────────────

describe('tipo de entrega', () => {
  it('Reparto Propio por el nombre (hay dos transportistas con ese nombre en Odoo)', () => {
    expect(clasificarEntrega('Reparto Propio')).toBe('reparto_propio')
    expect(clasificarEntrega('REPARTO PROPIO ')).toBe('reparto_propio')
    expect(clasificarEntrega('  reparto   propio')).toBe('reparto_propio')
    expect(esRepartoPropio('Repartó Propio (CABA)')).toBe(true)
    expect(esRepartoPropio('Reparto Express SRL')).toBe(false)
  })

  it('retiros: RETIRO, Cabify, remis, Mercado Libre', () => {
    for (const n of ['RETIRO', 'CABIFY', 'REMIS', 'Mercado Libre', 'MERCADOLIBRE', 'Retiro cliente', 'AUTO']) expect(clasificarEntrega(n), n).toBe('retiro')
  })

  it('expresos y transportes', () => {
    for (const n of ['TRANSPORTE CORMAR', 'EXPRESO OLIVA HNOS', 'EXPRESO BOLLATTI', 'Servicios Logísticos del Sur', 'AUTOMOTORES DEL SUR']) expect(clasificarEntrega(n), n).toBe('expreso')
  })

  it('sin transportista, y un transportista que no se pudo leer cuenta como expreso', () => {
    expect(clasificarEntrega(null)).toBe('sin_transportista')
    expect(clasificarEntrega(null, false)).toBe('sin_transportista')
    expect(clasificarEntrega(undefined, true)).toBe('expreso')
  })

  it('qué entra al mapa: los expresos sí, los retiros nunca y nada fuera de zona', () => {
    expect(motivoFueraDelMapa('reparto_propio', false)).toBeNull()
    expect(motivoFueraDelMapa('expreso', false)).toBeNull()
    expect(motivoFueraDelMapa('sin_transportista', false)).toBeNull()
    expect(motivoFueraDelMapa('retiro', false)).toBe('retiro')
    expect(motivoFueraDelMapa('retiro', true)).toBe('retiro')
    expect(motivoFueraDelMapa('reparto_propio', true)).toBe('fuera_de_zona')
    expect(motivoFueraDelMapa('expreso', true)).toBe('fuera_de_zona')
  })
})

// ───────────────────────────── Zona ─────────────────────────────

const LUGARES = {
  obelisco: [-34.6037, -58.3816],
  pompeya: [-34.6466, -58.4183],
  laPlata: [-34.9214, -57.9545],
  escobar: [-34.3487, -58.7955],
  pilar: [-34.4587, -58.9142],
  canuelas: [-35.0517, -58.7605],
  zarate: [-34.0981, -59.0286],
  quilmes: [-34.7206, -58.2546],
  moron: [-34.6534, -58.6198],
  rosario: [-32.9468, -60.6393],
  marDelPlata: [-38.0055, -57.5426],
  chascomus: [-35.5772, -58.0089],
  lobos: [-35.1856, -59.0947],
  rioDeLaPlata: [-34.6, -57.75],
} as const

describe('zona de reparto (AMBA por defecto)', () => {
  it('CABA y el conurbano, incluidos La Plata, Escobar, Pilar, Cañuelas y Zárate, están adentro', () => {
    for (const k of ['obelisco', 'pompeya', 'laPlata', 'escobar', 'pilar', 'canuelas', 'zarate', 'quilmes', 'moron'] as const) {
      const [lat, lng] = LUGARES[k]
      expect(dentroDeZona(ZONA_AMBA, lat, lng), k).toBe(true)
    }
  })

  it('Rosario, Mar del Plata, Chascomús, Lobos y el medio del río quedan afuera', () => {
    for (const k of ['rosario', 'marDelPlata', 'chascomus', 'lobos', 'rioDeLaPlata'] as const) {
      const [lat, lng] = LUGARES[k]
      expect(dentroDeZona(ZONA_AMBA, lat, lng), k).toBe(false)
    }
  })

  it('sin punto no está fuera de zona (va a "sin ubicar")', () => {
    expect(fueraDeZona(ZONA_AMBA, null, null)).toBe(false)
    expect(fueraDeZona(ZONA_AMBA, ...LUGARES.rosario)).toBe(true)
  })

  it('el polígono por defecto es un contorno de verdad, no un rectángulo', () => {
    const anillo = ZONA_AMBA.poligonos[0][0]
    expect(anillo.length).toBeGreaterThan(50)
    expect(anillo[0]).toEqual(anillo[anillo.length - 1])
  })

  it('huecos: un punto adentro de un hueco queda afuera', () => {
    const zona = {
      poligonos: [
        [
          [[-59, -35], [-58, -35], [-58, -34], [-59, -34], [-59, -35]],
          [[-58.6, -34.6], [-58.4, -34.6], [-58.4, -34.4], [-58.6, -34.4], [-58.6, -34.6]],
        ],
      ] as [number, number][][][],
    }
    expect(dentroDeZona(zona, -34.8, -58.8)).toBe(true)
    expect(dentroDeZona(zona, -34.5, -58.5)).toBe(false)
  })

  it('valida y normaliza lo que viene de afuera', () => {
    const geo = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[-58.5, -34.7], [-58.3, -34.7], [-58.3, -34.5], [-58.5, -34.5]]] } }
    const p = poligonosDeGeojson(geo)!
    const v = validarPoligonos(p)
    expect(v.ok).toBe(true)
    if (v.ok) expect(v.poligonos[0][0]).toHaveLength(5) // se cierra solo
    expect(validarPoligonos([[[[-34.6, -58.4], [-34.7, -58.4], [-34.7, -58.3]]]]).ok).toBe(false) // latitud y longitud al revés
    expect(validarPoligonos([[[[-58.5, -34.7], [-58.3, -34.7]]]]).ok).toBe(false)
    expect(poligonosDeGeojson({ type: 'Point', coordinates: [0, 0] })).toBeNull()
  })
})

// ───────────────────────────── Sincronizar ─────────────────────────────

function remito(id: number, carrier: number | null, direccion: string, partner = 1000): RemitoOdoo {
  return {
    id,
    name: `R/${id}`,
    create_date: '2026-10-05 12:00:00',
    fecha_entrega: '2026-10-05 12:00:00',
    fecha_despacho: null,
    codigo_wms: null,
    doc_origen: null,
    partner_id: partner,
    partner_address_id: null,
    cantidad_bultos: 10,
    cantidad_lineas: 1,
    carrier_id: carrier,
    observaciones: null,
    estado_digip: null,
    estado_despacho: 'in_preparation',
    delivery_state: 'no',
    direccion_entrega: direccion,
    contacto_calle: null,
    contacto_cp: null,
    contacto_ciudad: null,
    company_id: 1,
    sale_id: null,
    sale_name: null,
    amount_totals: 1000,
    tms_roadmap_line_id: null,
    tms_roadmap_id: null,
    tms_citation_id: null,
  }
}

function contacto(id: number, name: string, street: string | null = null): ContactoOdoo {
  return { id, name, display_name: name, parent_id: null, type: null, is_company: true, street, street2: null, city: 'CABA', zip: null, state: null, lat: null, lng: null, phone: null, vat: null, industry_id: null, transportista_id: null }
}

describe('sincronizar clasifica cada remito', () => {
  let database: Database
  beforeAll(async () => {
    database = await openDatabase({ pgliteDir: null })
  })
  afterAll(async () => {
    await database?.close()
  })

  it('por el nombre del transportista, y el reparto propio no se toma como depósito de un expreso', async () => {
    const lectura: LecturaOdoo = {
      momento: '',
      contactos: [
        contacto(1000, 'Juguetería Sol', 'Av. Rivadavia 1000'),
        contacto(2930, 'Reparto Propio'),
        contacto(3070, 'Reparto Propio'),
        contacto(2140, 'RETIRO'),
        contacto(3310, 'TRANSPORTE CORMAR', 'Av. Sáenz 1200'),
      ],
      transportistas: [
        { id: 293, partner_id: 2930 },
        { id: 307, partner_id: 3070 },
        { id: 214, partner_id: 2140 },
        { id: 331, partner_id: 3310 },
      ],
      vehiculos: [],
      servicios: [],
      citaciones: [],
      remitos: [
        remito(1, 293, 'Av. Corrientes 1234, CABA'),
        remito(2, 307, 'Av. Cabildo 2000, CABA'),
        remito(3, 214, 'Av. Rivadavia 1000, CABA'),
        remito(4, 331, 'Av. Sáenz 1200, CABA'),
        remito(5, null, 'Av. Rivadavia 1000, CABA'),
      ],
    }
    await aplicarLectura(database.db, lectura)
    const filas = await database.db.select({ odooId: pedidos.odooId, tipo: pedidos.tipoEntrega, esExpreso: destinos.esExpreso }).from(pedidos).leftJoin(destinos, eq(destinos.id, pedidos.destinoId))
    const por = new Map(filas.map((f) => [f.odooId, f]))
    expect(por.get(1)).toMatchObject({ tipo: 'reparto_propio', esExpreso: false })
    expect(por.get(2)).toMatchObject({ tipo: 'reparto_propio', esExpreso: false })
    expect(por.get(3)!.tipo).toBe('retiro')
    expect(por.get(4)).toMatchObject({ tipo: 'expreso', esExpreso: true })
    expect(por.get(5)!.tipo).toBe('sin_transportista')
  })
})

// ───────────────────────────── El plan del día ─────────────────────────────

class OdooQuieto implements OdooTms {
  readonly modo = 'snapshot' as const
  readonly escribe = false
  async leer(): Promise<LecturaOdoo> {
    return { momento: '', remitos: [], contactos: [], transportistas: [], vehiculos: [], servicios: [], citaciones: [] }
  }
  async escribirJornada(): Promise<never> {
    throw new Error('no escribe')
  }
  async marcarEntrega() {}
  async cerrarCitacion() {}
}

describe('qué entra al mapa del plan', () => {
  const FECHA = '2026-10-07'
  let database: Database
  let app: Hono<AppEnv>
  let cookie = ''
  const d: Record<string, number> = {}
  let vehiculo = 0

  async function api<T>(metodo: string, ruta: string, body?: unknown): Promise<{ status: number; json: T }> {
    const r = await app.request(ruta, { method: metodo, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as T }
  }
  const plan = async () => (await api<PlanDia>('GET', `/api/planes/${FECHA}`)).json

  beforeAll(async () => {
    database = await openDatabase({ pgliteDir: null })
    const ctx: Contexto = {
      database,
      config: loadConfig({ DATA_DIR: 'data/test-alcance' }),
      log: silentLogger,
      bus: new Bus(),
      odoo: new OdooQuieto(),
      geocodificador: { geocodificar: async () => null },
      motor: new MotorDistancia(),
    }
    app = crearApp(ctx)
    const db = database.db
    await crearUsuario(db, { usuario: 'ana', nombre: 'Ana', rol: 'analista', contrasena: 'clave-de-prueba' })
    const r = await app.request('/api/auth/ingresar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usuario: 'ana', contrasena: 'clave-de-prueba' }) })
    cookie = r.headers.get('set-cookie')!.split(';')[0]

    await db.insert(depositos).values({ nombre: 'PLS', lat: -34.67, lng: -58.42, principal: true })
    const [t] = await db.insert(transportistas).values({ nombre: 'BENTO', reparte: true }).returning()
    const [v] = await db.insert(vehiculos).values({ nombre: 'Camión Bento 121', transportistaId: t.id }).returning()
    vehiculo = v.id

    const lugares: [string, readonly [number, number], boolean][] = [
      ['propio', LUGARES.obelisco, false],
      ['expreso', LUGARES.pompeya, true],
      ['sinTransportista', LUGARES.quilmes, false],
      ['laPlata', LUGARES.laPlata, false],
      ['retiro', LUGARES.moron, false],
      ['mixto', [-34.61, -58.44], false],
      ['rosario', LUGARES.rosario, false],
      ['marDelPlata', LUGARES.marDelPlata, true],
    ]
    for (const [nombre, [lat, lng], esExpreso] of lugares) {
      const [fila] = await db.insert(destinos).values({ clave: `dir:${nombre}`, nombre, direccion: nombre, lat, lng, esExpreso }).returning()
      d[nombre] = fila.id
    }
    const fecha = new Date('2026-10-06T12:00:00Z')
    await db.insert(pedidos).values([
      { nombre: 'R/1', destinoId: d.propio, bultos: 10, tipoEntrega: 'reparto_propio', expreso: 'Reparto Propio', fechaCarga: fecha },
      { nombre: 'R/2', destinoId: d.expreso, bultos: 20, tipoEntrega: 'expreso', expreso: 'TRANSPORTE CORMAR', fechaCarga: fecha },
      { nombre: 'R/3', destinoId: d.sinTransportista, bultos: 5, tipoEntrega: 'sin_transportista', fechaCarga: fecha },
      { nombre: 'R/4', destinoId: d.laPlata, bultos: 8, tipoEntrega: 'reparto_propio', fechaCarga: fecha },
      { nombre: 'R/5', destinoId: d.retiro, bultos: 3, tipoEntrega: 'retiro', expreso: 'CABIFY', fechaCarga: fecha },
      { nombre: 'R/6', destinoId: d.mixto, bultos: 7, tipoEntrega: 'reparto_propio', fechaCarga: fecha },
      { nombre: 'R/7', destinoId: d.mixto, bultos: 2, tipoEntrega: 'retiro', expreso: 'RETIRO', fechaCarga: fecha },
      { nombre: 'R/8', destinoId: d.rosario, bultos: 4, tipoEntrega: 'reparto_propio', fechaCarga: fecha },
      { nombre: 'R/9', destinoId: d.marDelPlata, bultos: 6, tipoEntrega: 'expreso', expreso: 'EXPRESO MAR DEL PLATA', fechaCarga: fecha },
    ])
    const r2 = await marcarZona(db)
    expect(r2.fuera).toBe(2)
  })

  afterAll(async () => {
    await database?.close()
  })

  it('reparto propio, expresos y sin transportista adentro de la zona; retiros y fuera de zona aparte', async () => {
    const p = await plan()
    const enMapa = new Set(p.destinos.map((x) => x.id))
    for (const k of ['propio', 'expreso', 'sinTransportista', 'laPlata', 'mixto']) expect(enMapa.has(d[k]), k).toBe(true)
    for (const k of ['retiro', 'rosario', 'marDelPlata']) expect(enMapa.has(d[k]), k).toBe(false)
    expect(p.destinos.find((x) => x.id === d.expreso)!.tipos).toEqual(['expreso'])
    // El destino mixto suma sólo lo que va en camión.
    const mixto = p.destinos.find((x) => x.id === d.mixto)!
    expect(mixto).toMatchObject({ remitos: 1, bultos: 7, tipos: ['reparto_propio'] })
    expect(p.pedidos.some((x) => x.nombre === 'R/7')).toBe(false)

    const fuera = p.fueraDelMapa.map((x) => `${x.motivo}:${x.destino.nombre}:${x.remitos}`).sort()
    expect(fuera).toEqual(['fuera_de_zona:marDelPlata:1', 'fuera_de_zona:rosario:1', 'retiro:mixto:1', 'retiro:retiro:1'])
  })

  it('la matriz y el sugerido sólo ven lo que entra al mapa', async () => {
    const { json: m } = await api<{ nodos: number[] }>('GET', `/api/planes/${FECHA}/matriz`)
    expect(m.nodos.sort((a, b) => a - b)).toEqual([d.propio, d.expreso, d.sinTransportista, d.laPlata, d.mixto].sort((a, b) => a - b))
    await api('POST', `/api/planes/${FECHA}/jornadas`, { vehiculoId: vehiculo })
    const { status, json: prop } = await api<Propuesta>('POST', `/api/planes/${FECHA}/sugerir`, { modo: 'reoptimizar' })
    expect(status).toBe(200)
    const asignados = prop.asignacion.flatMap((a) => a.vueltas.flat().map((it) => it.destinoId))
    for (const k of ['retiro', 'rosario', 'marDelPlata']) expect(asignados).not.toContain(d[k])
  })

  it('al guardar se descarta un destino fuera de zona y el retiro del destino mixto no sube al camión', async () => {
    const p = await plan()
    const { json: r } = await api<RespuestaAsignacion>('PUT', `/api/planes/${FECHA}/asignacion`, {
      version: p.plan.version,
      jornadas: [{ jornadaId: p.jornadas[0].id, vueltas: [[{ destinoId: d.mixto }, { destinoId: d.rosario }, { destinoId: d.retiro }]] }],
    })
    expect(r.descartados.sort()).toEqual([d.rosario, d.retiro].sort())
    const filas = await database.db.select({ nombre: pedidos.nombre, paradaId: pedidos.paradaId, estado: pedidos.estado }).from(pedidos).where(eq(pedidos.destinoId, d.mixto))
    expect(filas.find((f) => f.nombre === 'R/6')!.paradaId).not.toBeNull()
    expect(filas.find((f) => f.nombre === 'R/7')).toMatchObject({ paradaId: null, estado: 'pendiente' })
  })

  it('cambiar la zona en Configuración mueve los destinos de adentro para afuera y vuelve al AMBA', async () => {
    // Sólo CABA (más o menos): La Plata y Quilmes quedan afuera.
    const caba = [[[-58.53, -34.71], [-58.33, -34.71], [-58.33, -34.53], [-58.53, -34.53], [-58.53, -34.71]]]
    let r = await api<{ fuera: number }>('PUT', '/api/zona', { nombre: 'Sólo CABA', poligonos: [caba] })
    expect(r.status).toBe(200)
    expect(r.json.fuera).toBe(5) // La Plata, Quilmes, Morón (el retiro), Rosario y Mar del Plata
    let p = await plan()
    expect(p.fueraDelMapa.filter((x) => x.motivo === 'fuera_de_zona').map((x) => x.destino.nombre).sort()).toEqual(['laPlata', 'marDelPlata', 'rosario', 'sinTransportista'])
    const z = await api<{ zona: { nombre: string; porDefecto: boolean } }>('GET', '/api/zona')
    expect(z.json.zona).toMatchObject({ nombre: 'Sólo CABA', porDefecto: false })

    expect((await api('PUT', '/api/zona', { poligonos: [[[[-34.6, -58.4], [-34.7, -58.4], [-34.7, -58.3]]]] })).status).toBe(400)

    r = await api<{ fuera: number }>('DELETE', '/api/zona')
    expect(r.json.fuera).toBe(2)
    p = await plan()
    expect(p.destinos.some((x) => x.id === d.laPlata)).toBe(true)
  })
})
