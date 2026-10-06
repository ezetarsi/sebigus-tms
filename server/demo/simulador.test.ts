/**
 * El itinerario de un camión de la demo (armarCamion): sigue el plan (salida, manejo y atención de cada parada), marca
 * como la app del chofer y mete los incidentes del guion donde dice.
 */
import { describe, expect, it } from 'vitest'
import { MotorDistancia, metrosEntre } from '../geo/motores'
import type { JornadaPlan } from '../../shared/optimizador/tipos'
import { instanteBA } from '../../shared/tiempo'
import { crearAzar } from './azar'
import { remitoFalso } from './remitoFalso'
import { armarCamion, type EntradaCamion } from './simulador'
import { armarRastreador } from './rastreadores'

const FECHA = '2026-10-06'
const MIN = 60_000
const deposito = { lat: -34.6383, lng: -58.3547 }
// Tres paradas en fila hacia el oeste (a ~4, 8 y 12 km del depósito).
const puntos = [1, 2, 3].map((i) => ({ lat: -34.64, lng: -58.3547 - i * 0.045 }))

function entrada(): EntradaCamion {
  // El plan: citación 7:00, sale 7:50, 20 min de manejo a cada una y 15 de atención; termina en la última entrega.
  const plan: JornadaPlan = {
    jornadaId: '1',
    inicio: 420,
    fin: 420 + 50 + 3 * 35,
    regresoNoPagoMin: 40,
    pagoMin: 155,
    extraMin: 0,
    extraPagaMin: 0,
    manejoMin: 60,
    atencionMin: 45,
    esperaMin: 0,
    cargaMin: 50,
    metros: 12_000,
    bultos: 60,
    paradas: 3,
    productividad: 0.6,
    costo: { servicio: 600_000, extra: 0, km: 0, regresoOperario: 15_000, total: 615_000 },
    avisos: [],
    vueltas: [
      {
        numero: 1,
        salida: 470,
        bultos: 60,
        kg: 0,
        regreso: null,
        sobrecarga: false,
        // Con los ids de la tabla paradas (101, 102, 103), como queda guardado.
        paradas: [0, 1, 2].map((i) => ({ id: String(101 + i), vuelta: 1, orden: i + 1, llegada: 490 + i * 35, inicio: 490 + i * 35, salida: 505 + i * 35, esperaMin: 0, manejoMin: 20, metros: 4000, fueraDeVentana: false })),
      },
    ],
  }
  return {
    jornadaId: 1,
    codigo: '912345',
    vehiculo: 'Camión FR 12',
    fecha: FECHA,
    inicioMin: 420,
    cargaMin: 45,
    cargaMinPorBulto: 0,
    finModo: 'ultima_entrega',
    plan,
    deposito,
    paradas: puntos.map((p, i) => ({ id: 101 + i, destinoId: 7 + i, nombre: `Cliente ${i + 1}`, vuelta: 1, orden: i + 1, lat: p.lat, lng: p.lng, bultos: 20, ventanas: [], remitos: [500 + i], esExpreso: false })),
  }
}

const opsDe = (c: Awaited<ReturnType<typeof armarCamion>>, fin: string) => c.ops.filter((o) => o.ruta.endsWith(fin))

describe('armarCamion', () => {
  it('sigue el plan y marca como la app del chofer', async () => {
    const c = await armarCamion(entrada(), {}, new MotorDistancia(), crearAzar(42), 'Carlos Gómez')
    expect(c.ops[0].ruta).toBe('/api/chofer/iniciar')
    expect(c.ops.at(-1)!.ruta).toBe('/api/chofer/terminar')
    expect(opsDe(c, '/entregada')).toHaveLength(3)
    expect(c.ops.every((o, i) => i === 0 || o.ts >= c.ops[i - 1].ts)).toBe(true)
    expect(c.puntos.every((p, i) => i === 0 || p[0] > c.puntos[i - 1][0])).toBe(true)
    // Cada entrega, cerca de la hora del plan (el azar mueve unos minutos, no una hora).
    opsDe(c, '/entregada').forEach((o, i) => {
      const plan = instanteBA(FECHA, 505 + i * 35).getTime()
      expect(Math.abs(o.ts - plan)).toBeLessThan(18 * MIN)
    })
    // Las marcas de llegada y entrega van en la puerta del cliente.
    for (const o of opsDe(c, '/entregada')) {
      const p = puntos[Number(/paradas\/(\d+)/.exec(o.ruta)![1]) - 101]
      expect(metrosEntre({ lat: o.cuerpo.lat as number, lng: o.cuerpo.lng as number }, p)).toBeLessThan(60)
    }
    // Termina en la última entrega (no vuelve al depósito).
    const ultimo = c.puntos.at(-1)!
    expect(metrosEntre({ lat: ultimo[1], lng: ultimo[2] }, puntos[2])).toBeLessThan(80)
    expect(c.latidos.length).toBeGreaterThan(100)
  })

  it('mete los incidentes del guion: detenido, corte de señal, "no pude" y la demora que se arrastra', async () => {
    const e = entrada()
    const base = await armarCamion(e, {}, new MotorDistancia(), crearAzar(7), 'Walter Benítez')
    const desde = instanteBA(FECHA, 480).getTime()
    const c = await armarCamion(
      e,
      { detenido: { desde, minutos: 18 }, corte: { desde, minutos: 12 }, noPude: { desde: instanteBA(FECHA, 530).getTime() }, demora: { desde, extraMin: 30 } },
      new MotorDistancia(),
      crearAzar(7),
      'Walter Benítez',
    )
    expect(c.incidentes.map((i) => i.tipo).sort()).toEqual(['corte', 'demora', 'detenido', 'no_pude'])
    expect(c.cortes).toHaveLength(1)
    expect(c.cortes[0][1] - c.cortes[0][0]).toBe(12 * MIN)
    expect(opsDe(c, '/no-entregada')).toHaveLength(1)
    expect(opsDe(c, '/no-entregada')[0].cuerpo.motivo).toBeTruthy()
    // Detenido: un rato largo sin moverse lejos de las paradas y del depósito.
    const detenido = c.incidentes.find((i) => i.tipo === 'detenido')!
    const quietos = c.puntos.filter((p) => p[0] > detenido.ts && p[0] < detenido.ts + 17 * MIN)
    expect(quietos.length).toBeGreaterThan(20)
    const lugar = { lat: quietos[0][1], lng: quietos[0][2] }
    expect(quietos.every((p) => metrosEntre({ lat: p[1], lng: p[2] }, lugar) < 30)).toBe(true)
    expect(Math.min(...[deposito, ...puntos].map((p) => metrosEntre(p, lugar)))).toBeGreaterThan(300)
    // La demora y el detenido se arrastran: termina más tarde que sin incidentes.
    expect(c.fin - base.fin).toBeGreaterThan(30 * MIN)
  })

  it('el teléfono viejo cruza el 20 % de batería a la hora del guion', async () => {
    const cruza = instanteBA(FECHA, 520).getTime()
    const c = await armarCamion(entrada(), { bateriaBaja: { cruza } }, new MotorDistancia(), crearAzar(3), 'Hugo Medina')
    const antes = c.latidos.filter((l) => l[0] < cruza - 5 * MIN).at(-1)!
    const despues = c.latidos.find((l) => l[0] > cruza + 5 * MIN)!
    expect(antes[1]).toBeGreaterThan(20)
    expect(despues[1]).toBeLessThan(20)
  })
})

describe('el rastreador de un camión de la demo', () => {
  it('manda el mismo recorrido como un equipo de verdad (cada 30 s andando, cada 2 min quieto) y se queda sin batería cuando dice', async () => {
    const c = await armarCamion(entrada(), {}, new MotorDistancia(), crearAzar(5), 'Carlos Gómez')
    const desde = c.inicio + 3 * MIN
    const r = armarRastreador(c, { desde }, crearAzar(9))
    expect(r[0][0]).toBeGreaterThanOrEqual(desde)
    expect(r.at(-1)![0]).toBeLessThanOrEqual(c.fin + 2000)
    for (let i = 1; i < r.length; i++) {
      const dt = r[i][0] - r[i - 1][0]
      // Andando cada 30 s (o al arrancar); quieto, cada 2 minutos.
      if (r[i - 1][3] < 1 && r[i][3] < 1) expect(dt).toBeGreaterThanOrEqual(118_000)
      else expect(dt).toBeGreaterThanOrEqual(r[i - 1][3] < 1 ? 1000 : 28_000)
    }
    // Muchos menos puntos que el teléfono, pero el mismo camino (a metros).
    expect(r.length).toBeLessThan(c.puntos.length / 3)
    const mas = (ts: number) => c.puntos.reduce((m, p) => (Math.abs(p[0] - ts) < Math.abs(m[0] - ts) ? p : m))
    for (const p of r) expect(metrosEntre({ lat: p[1], lng: p[2] }, { lat: mas(p[0])[1], lng: mas(p[0])[2] })).toBeLessThan(40)
    expect(r[0][6]).toBeGreaterThan(90)
    // Se queda sin batería: deja de mandar y llega casi a cero.
    const apagaEn = desde + 90 * MIN
    const ra = armarRastreador(c, { desde, apagaEn }, crearAzar(9))
    expect(ra.at(-1)![0]).toBeLessThanOrEqual(apagaEn + 2000)
    expect(ra.at(-1)![6]).toBeLessThanOrEqual(5)
  })
})

describe('las fotos de los remitos en la demo', () => {
  it('cada entrega lleva detrás la foto de su remito firmado, con sus remitos (de a 6 por foto)', async () => {
    const e = entrada()
    // La segunda parada tiene 8 remitos: dos fotos.
    e.paradas[1] = { ...e.paradas[1], remitos: [1, 2, 3, 4, 5, 6, 7, 8], remitosDetalle: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id, nombre: `R-0001-0000${id}`, bultos: 2.5 })), cliente: 'Juguetería El Tren', direccion: 'Av. Rivadavia 100' }
    const c = await armarCamion(e, {}, new MotorDistancia(), crearAzar(11), 'Carlos Gómez')
    const entregas = opsDe(c, '/entregada')
    const fotos = opsDe(c, '/fotos')
    expect(entregas.map((o) => o.cuerpo.fotos)).toEqual([1, 2, 1])
    expect(fotos).toHaveLength(4)
    // Cada foto, después de su entrega y con su id, su lugar y lo que va en la imagen.
    for (const f of fotos) {
      const entrega = entregas.find((o) => o.cuerpo.id === f.cuerpo.opId)!
      expect(f.ts).toBeGreaterThan(entrega.ts)
      expect(f.ruta).toBe(entrega.ruta.replace('/entregada', '/fotos'))
      expect(f.foto?.fecha).toBe(FECHA)
      expect(f.foto?.receptor).toBe(entrega.cuerpo.receptor)
    }
    const dos = fotos.filter((f) => f.ruta.includes('/paradas/102/'))
    expect(dos.map((f) => [f.cuerpo.orden, f.cuerpo.total, f.foto?.remitos.length, f.foto?.parte])).toEqual([
      [0, 2, 6, { n: 1, de: 2 }],
      [1, 2, 2, { n: 2, de: 2 }],
    ])
    expect(dos[0].foto).toMatchObject({ cliente: 'Juguetería El Tren', direccion: 'Av. Rivadavia 100' })
    expect(dos[0].foto?.remitos[0]).toEqual({ nombre: 'R-0001-00001', bultos: 2.5 })
  })

  it('la entrega del guion "sin foto" va con el motivo (no le firmaron el remito) y sin fotos', async () => {
    const c = await armarCamion(entrada(), { sinFoto: { desde: instanteBA(FECHA, 520).getTime() } }, new MotorDistancia(), crearAzar(5), 'Hugo Medina')
    const sinFoto = opsDe(c, '/entregada').filter((o) => o.cuerpo.sinFoto)
    expect(sinFoto).toHaveLength(1)
    expect(sinFoto[0].cuerpo).toMatchObject({ fotos: 0, sinFoto: { motivo: 'sin_firma' } })
    expect(opsDe(c, '/fotos').some((f) => f.cuerpo.opId === sinFoto[0].cuerpo.id)).toBe(false)
    expect(c.incidentes.map((i) => i.tipo)).toContain('sin_foto')
  })

  it('la imagen del remito es un PNG liviano (y la de la historia, más chica)', () => {
    const datos = { remitos: [{ nombre: 'R-0001-00012345', bultos: 12 }], cliente: 'Kiosco Lola', direccion: 'Calle 1', fecha: FECHA, receptor: 'Mariela', semilla: 3 }
    const grande = remitoFalso(datos)
    expect([...grande.subarray(1, 4)].map((b) => String.fromCharCode(b)).join('')).toBe('PNG')
    expect([grande.readUInt32BE(16), grande.readUInt32BE(20)]).toEqual([600, 800])
    expect(grande.length).toBeLessThan(150_000)
    const chica = remitoFalso({ ...datos, alto: 640 })
    expect([chica.readUInt32BE(16), chica.readUInt32BE(20)]).toEqual([480, 640])
    // La misma semilla, la misma foto; otra semilla, otra (el ángulo, la firma).
    expect(remitoFalso(datos).equals(grande)).toBe(true)
    expect(remitoFalso({ ...datos, semilla: 4 }).equals(grande)).toBe(false)
  })
})
