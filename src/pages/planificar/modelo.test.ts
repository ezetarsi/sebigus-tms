/**
 * Lo puro de la pantalla Planificar: operaciones de la asignación, orden del lazo, tramos de la
 * línea de tiempo y filtros de pendientes.
 */
import { describe, expect, it } from 'vitest'
import { evaluarJornada } from '@shared/optimizador/evaluar'
import type { JornadaOpt, JornadaPlan, ParadaOpt } from '@shared/optimizador/tipos'
import type { DestinoFueraDelMapa, DestinoPlan, PedidoPlan, PlanDia } from '@shared/planes/tipos'
import {
  adentro,
  agruparSinAsignar,
  alternarFija,
  claveDibujo,
  compararResumen,
  estadoTiempos,
  extraDelDia,
  fechaValida,
  queNoEntra,
  desdeDiasHabiles,
  ejeTiempo,
  ANCHO_TEXTO_EXTRA,
  filtrar,
  filtrarFuera,
  filtrosAlEntrar,
  firmaPuntos,
  FILTROS_INICIALES,
  indiceBusqueda,
  iguales,
  leerClaveVuelta,
  limpia,
  matrizVigente,
  moverSobre,
  mismaAsignacion,
  motivoLegible,
  nuevaVuelta,
  numeroDeVuelta,
  lugarTarjeta,
  ordenMasCorto,
  paradasAntesDeCadaVuelta,
  planConIdsDeParada,
  planesDesactualizados,
  planesGuardados,
  propuestaSinCambios,
  quitar,
  reemplazarVueltas,
  reintentarTiempos,
  sumar,
  tramos,
  ubicaciones,
  vueltaDesde,
  vistaVigente,
  type Asig,
} from './modelo'

const it_ = (destinoId: number, extra: object = {}) => ({ destinoId, ...extra })
const base: Asig = [
  { jornadaId: 1, vueltas: [[it_(10), it_(11)], [it_(12)]] },
  { jornadaId: 2, vueltas: [[it_(20)]] },
]

describe('operaciones de la asignación', () => {
  it('ubicaciones: número de parada corrido entre vueltas', () => {
    const u = ubicaciones(base)
    expect(u.get(12)).toMatchObject({ jornadaId: 1, vuelta: 1, orden: 0, numero: 3, numeroVuelta: 2 })
    expect(u.get(20)).toMatchObject({ jornadaId: 2, numero: 1 })
  })

  it('sumar al final de una vuelta lo saca de donde estaba', () => {
    const { asig, vuelta } = sumar(base, 1, 0, [20, 99])
    expect(asig[0].vueltas[0].map((x) => x.destinoId)).toEqual([10, 11, 20, 99])
    // El camión 2 quedó sin nada: sin vueltas vacías.
    expect(asig[1].vueltas).toEqual([])
    expect(vuelta).toBe(0)
  })

  it('sumar a una vuelta nueva y vacía la conserva como destino', () => {
    const r = nuevaVuelta(base, 2)
    expect(r.vuelta).toBe(1)
    expect(r.asig[1].vueltas).toEqual([[it_(20)], []])
    const s = sumar(r.asig, 2, r.vuelta, [30])
    expect(s.asig[1].vueltas.map((v) => v.map((x) => x.destinoId))).toEqual([[20], [30]])
  })

  it('quitar compacta las vueltas que quedan vacías', () => {
    const a = quitar(base, [12])
    expect(a[0].vueltas.map((v) => v.map((x) => x.destinoId))).toEqual([[10, 11]])
  })

  it('vuelta nueva desde una parada parte la vuelta en dos', () => {
    const a = vueltaDesde(base, 11)
    expect(a[0].vueltas.map((v) => v.map((x) => x.destinoId))).toEqual([[10], [11], [12]])
    // Desde la primera de su vuelta no hay nada que partir.
    expect(vueltaDesde(base, 10)).toBe(base)
  })

  it('fijar el orden implica fijar; desfijar saca los dos', () => {
    let a = alternarFija(base, 11, 'ordenFijo')
    expect(ubicaciones(a).get(11)!.item).toMatchObject({ fija: true, ordenFijo: true })
    a = alternarFija(a, 11, 'fija')
    expect(ubicaciones(a).get(11)!.item).toMatchObject({ fija: false, ordenFijo: false })
  })

  it('reemplazar vueltas (arrastrar en la lista) e iguales sin mirar vueltas vacías', () => {
    const a = reemplazarVueltas(base, 1, [[it_(12), it_(10)], [], [it_(11)]])
    expect(a[0].vueltas.map((v) => v.map((x) => x.destinoId))).toEqual([[12, 10], [11]])
    expect(iguales([{ jornadaId: 1, vueltas: [[it_(1)], []] }], [{ jornadaId: 1, vueltas: [[it_(1)]] }])).toBe(true)
    expect(limpia([{ jornadaId: 1, vueltas: [[], [it_(1)]] }])).toEqual([{ jornadaId: 1, vueltas: [[it_(1, { fija: false, ordenFijo: false })]] }])
    // Lo armado en pantalla ({ destinoId }) es igual a lo que devuelve el servidor (fija y ordenFijo explícitos).
    expect(iguales([{ jornadaId: 1, vueltas: [[it_(1)]] }], [{ jornadaId: 1, vueltas: [[it_(1, { fija: false, ordenFijo: false })]] }])).toBe(true)
    expect(iguales([{ jornadaId: 1, vueltas: [[it_(1, { ordenFijo: true })]] }], [{ jornadaId: 1, vueltas: [[it_(1, { fija: true, ordenFijo: true })]] }])).toBe(true)
    expect(iguales([{ jornadaId: 1, vueltas: [[it_(1, { fija: true })]] }], [{ jornadaId: 1, vueltas: [[it_(1)]] }])).toBe(false)
  })

  it('una vuelta nueva y vacía al final lleva el número siguiente (no repite el de la anterior)', () => {
    const { asig, vuelta } = nuevaVuelta(base, 2)
    const vs = asig[1].vueltas
    expect(vs.map((_, vi) => numeroDeVuelta(vs, vi))).toEqual([1, 2])
    expect(numeroDeVuelta(vs, vuelta)).toBe(2)
    // Con dos vueltas armadas y una nueva: 1, 2, 3.
    const otra = nuevaVuelta(base, 1).asig[0].vueltas
    expect(otra.map((_, vi) => numeroDeVuelta(otra, vi))).toEqual([1, 2, 3])
  })
})

describe('lazo', () => {
  it('orden más corto saliendo de un nodo (camino abierto)', () => {
    // En línea: 0 — 1 — 2 — 3 — 4 (distancia = diferencia de índices).
    const dur = Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (_, j) => Math.abs(i - j) * 60))
    expect(ordenMasCorto(0, [3, 1, 4, 2], dur)).toEqual([1, 2, 3, 4])
    expect(ordenMasCorto(4, [1, 3, 2], dur)).toEqual([3, 2, 1])
  })

  it('punto adentro de un polígono', () => {
    const cuadrado: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]
    expect(adentro(5, 5, cuadrado)).toBe(true)
    expect(adentro(15, 5, cuadrado)).toBe(false)
  })
})

describe('línea de tiempo', () => {
  const jornada: JornadaOpt = {
    id: '1',
    inicio: 420,
    cargaMin: 30,
    cargaMinPorBulto: 0,
    pagasMin: 480,
    extraMaxMin: 0,
    vueltasMax: 2,
    finModo: 'ultima_entrega',
    costoServicio: 600_000,
    costoHoraExtra: 60_000,
    redondeoExtra: { tipo: 'exacto' },
    costoRegresoOperario: 0,
    costoKm: 0,
    citada: true,
    habilidades: [],
  }
  const dur = [
    [0, 600, 1200],
    [600, 0, 600],
    [1200, 600, 0],
  ]
  const p = (id: string, nodo: number, ventanas: ParadaOpt['ventanas'] = []): ParadaOpt => ({ id, nodo, bultos: 10, atencionMin: 15, ventanas, requiere: [], prioridad: 1 })

  it('carga, manejo, espera, entrega, regreso entre vueltas y el regreso que no se paga', () => {
    const plan = evaluarJornada({ matriz: { duracion: dur, distancia: dur }, trafico: [] }, jornada, [[p('7', 1, [{ desde: 500, hasta: 600 }])], [p('8', 2)]])
    const ts = tramos(plan)
    expect(ts.map((t) => t.tipo)).toEqual(['carga', 'manejo', 'espera', 'atencion', 'regreso', 'carga', 'manejo', 'atencion', 'fantasma'])
    expect(ts[0]).toMatchObject({ desde: 420, hasta: 450 })
    // Llega 460, espera hasta las 500 (abre la ventana), atiende hasta 515.
    expect(ts[2]).toMatchObject({ tipo: 'espera', desde: 460, hasta: 500, destinoId: 7, numero: 1 })
    expect(ts[3]).toMatchObject({ tipo: 'atencion', desde: 500, hasta: 515 })
    expect(ts[7]).toMatchObject({ tipo: 'atencion', destinoId: 8, numero: 2 })
    const fantasma = ts[8]
    expect(fantasma.desde).toBe(plan.fin)
    expect(fantasma.hasta - fantasma.desde).toBe(20)
  })
})

describe('filtros de pendientes', () => {
  const d = (id: number, extra: Partial<DestinoPlan>): DestinoPlan => ({
    id,
    nombre: `D${id}`,
    direccion: 'Calle 1',
    localidad: null,
    lat: -34.6,
    lng: -58.4,
    esExpreso: false,
    geoRevisar: false,
    geoPrecision: null,
    ventanas: [],
    requiere: [],
    telefono: null,
    notas: null,
    atencionMin: 10,
    bultos: 10,
    kg: 0,
    remitos: 1,
    importe: 0,
    cargaMasVieja: '2026-10-05T12:00:00.000Z',
    cargaMasNueva: '2026-10-05T12:00:00.000Z',
    prioridad: 1,
    noEntregados: 0,
    fueraDeZona: false,
    tipos: ['reparto_propio'],
    ...extra,
  })
  const destinos = [
    d(1, { bultos: 50, esExpreso: true, nombre: 'Expreso Oliva', tipos: ['expreso'] }),
    d(2, { bultos: 5, cargaMasVieja: '2026-09-28T12:00:00.000Z', cargaMasNueva: '2026-09-28T12:00:00.000Z' }),
    d(3, { bultos: 120, tipos: ['reparto_propio', 'sin_transportista'] }),
  ]
  const pedidos = [{ id: 9, nombre: 'RI/00480', destinoId: 3, clienteNombre: 'MARTIGNONE CLAUDIO', venta: 'S47009', expreso: null, codigoWms: 'T16416' } as PedidoPlan]
  const indice = indiceBusqueda(destinos, pedidos)

  it('últimos 3 días hábiles hasta la fecha del plan (salta el fin de semana)', () => {
    expect(desdeDiasHabiles('2026-10-06', 3)).toBe('2026-10-02')
    expect(desdeDiasHabiles('2026-10-08', 3)).toBe('2026-10-06')
    const r = filtrar(destinos, FILTROS_INICIALES, '2026-10-06', indice)
    expect(r.map((x) => x.id)).toEqual([3, 1])
    expect(filtrar(destinos, { ...FILTROS_INICIALES, recientes: false }, '2026-10-06', indice)).toHaveLength(3)
  })

  it('tipo de entrega, bultos, búsqueda por remito o cliente, y orden', () => {
    const todo = { ...FILTROS_INICIALES, recientes: false }
    expect(filtrar(destinos, { ...todo, tipo: 'expreso' }, '2026-10-06', indice).map((x) => x.id)).toEqual([1])
    expect(filtrar(destinos, { ...todo, tipo: 'reparto_propio' }, '2026-10-06', indice).map((x) => x.id)).toEqual([3, 2])
    expect(filtrar(destinos, { ...todo, tipo: 'sin_transportista' }, '2026-10-06', indice).map((x) => x.id)).toEqual([3])
    // Un filtro viejo guardado en el navegador sigue andando.
    expect(filtrar(destinos, { ...todo, tipo: 'expresos' as never }, '2026-10-06', indice).map((x) => x.id)).toEqual([1])
    expect(filtrar(destinos, { ...todo, tipo: 'clientes' as never }, '2026-10-06', indice)).toHaveLength(3)
    expect(filtrar(destinos, { ...todo, bultosMin: 30 }, '2026-10-06', indice).map((x) => x.id)).toEqual([3, 1])
    expect(filtrar(destinos, { ...todo, texto: 'martignone' }, '2026-10-06', indice).map((x) => x.id)).toEqual([3])
    expect(filtrar(destinos, { ...todo, texto: 'RI/00480' }, '2026-10-06', indice).map((x) => x.id)).toEqual([3])
    expect(filtrar(destinos, { ...todo, orden: 'antiguedad' }, '2026-10-06', indice)[0].id).toBe(2)
  })

  it('lo no entregado se ofrece aunque sea viejo, va arriba y tiene su filtro', () => {
    const conReintento = [...destinos, d(4, { bultos: 3, noEntregados: 2, cargaMasVieja: '2026-09-20T12:00:00.000Z', cargaMasNueva: '2026-09-20T12:00:00.000Z' })]
    const r = filtrar(conReintento, FILTROS_INICIALES, '2026-10-06', indice)
    expect(r.map((x) => x.id)).toEqual([4, 3, 1])
    expect(filtrar(conReintento, { ...FILTROS_INICIALES, noEntregados: true }, '2026-10-06', indice).map((x) => x.id)).toEqual([4])
  })
})

describe('lo que no entra al mapa', () => {
  const fuera = (id: number, motivo: DestinoFueraDelMapa['motivo'], nombre: string, transportista: string | null, carga = '2026-10-05T12:00:00.000Z'): DestinoFueraDelMapa => ({
    motivo,
    destino: { id, nombre, direccion: 'Calle 1', localidad: null, lat: -34.6, lng: -58.4, esExpreso: false, geoRevisar: false, geoFuente: 'georef' },
    remitos: 1,
    bultos: 3,
    cargaMasVieja: carga,
    cargaMasNueva: carga,
    pedidos: [{ id, nombre: `R/${id}`, clienteNombre: 'Cliente', bultos: 3, tipoEntrega: motivo === 'retiro' ? 'retiro' : 'reparto_propio', transportista, fechaCarga: carga }],
  })
  const lista = [fuera(1, 'retiro', 'Juguetería', 'CABIFY'), fuera(2, 'fuera_de_zona', 'Rosario Centro', 'Reparto Propio'), fuera(3, 'retiro', 'Viejo', 'RETIRO', '2026-09-20T12:00:00.000Z')]

  it('por motivo, con la búsqueda (también por transportista) y los últimos 3 días', () => {
    expect(filtrarFuera(lista, FILTROS_INICIALES, '2026-10-06', 'retiro').map((x) => x.destino.id)).toEqual([1])
    expect(filtrarFuera(lista, { ...FILTROS_INICIALES, recientes: false }, '2026-10-06', 'retiro').map((x) => x.destino.id)).toEqual([1, 3])
    expect(filtrarFuera(lista, { ...FILTROS_INICIALES, texto: 'cabify' }, '2026-10-06').map((x) => x.destino.id)).toEqual([1])
    expect(filtrarFuera(lista, FILTROS_INICIALES, '2026-10-06', 'fuera_de_zona').map((x) => x.destino.nombre)).toEqual(['Rosario Centro'])

    // Varias palabras en cualquier orden (antes se partía por la letra «s»).
    expect(filtrarFuera(lista, { ...FILTROS_INICIALES, texto: 'centro rosario' }, '2026-10-06').map((x) => x.destino.id)).toEqual([2])
    expect(filtrarFuera(lista, { ...FILTROS_INICIALES, texto: 'propio reparto' }, '2026-10-06').map((x) => x.destino.id)).toEqual([2])
  })

  it('la lista de fuera del mapa no se recuerda y, si queda vacía por la fecha de carga, se vuelve a la del mapa', () => {
    expect(filtrosAlEntrar({ ...FILTROS_INICIALES, vista: 'fuera_de_zona', texto: 'x' })).toEqual({ ...FILTROS_INICIALES, vista: 'mapa', texto: 'x' })
    // Un retiro cargado hace semanas sólo aparece con "Todo": con "Últimos 3 días" la lista queda vacía.
    const viejos = [lista[2]]
    expect(vistaVigente({ vista: 'retiro', recientes: false }, viejos, '2026-10-06')).toBe('retiro')
    expect(vistaVigente({ vista: 'retiro', recientes: true }, viejos, '2026-10-06')).toBe('mapa')
    // Buscar algo que no está no saca de la lista (la búsqueda no cuenta).
    expect(vistaVigente({ vista: 'fuera_de_zona', recientes: true }, lista, '2026-10-06')).toBe('fuera_de_zona')
    expect(vistaVigente({ vista: 'mapa', recientes: true }, lista, '2026-10-06')).toBe('mapa')
  })
})

describe('arrastrar sobre otra parada en el mapa', () => {
  const base: Asig = [
    { jornadaId: 1, vueltas: [[{ destinoId: 10, fija: true }, { destinoId: 11 }, { destinoId: 12 }], [{ destinoId: 13 }]] },
    { jornadaId: 2, vueltas: [[{ destinoId: 20 }, { destinoId: 21 }]] },
  ]
  const ids = (a: Asig, j: number) => a.find((x) => x.jornadaId === j)!.vueltas.map((v) => v.map((it) => it.destinoId))

  it('en la misma vuelta toma el lugar (como en una lista)', () => {
    expect(ids(moverSobre(base, 12, 10), 1)).toEqual([[12, 10, 11], [13]])
    expect(ids(moverSobre(base, 10, 12), 1)).toEqual([[11, 12, 10], [13]])
    // Conserva lo fijado dentro del mismo camión.
    expect(moverSobre(base, 10, 12)[0].vueltas[0][2]).toEqual({ destinoId: 10, fija: true })
  })

  it('de otra vuelta, de otro camión o de pendientes entra justo antes', () => {
    expect(ids(moverSobre(base, 13, 11), 1)).toEqual([[10, 13, 11, 12]])
    const otro = moverSobre(base, 10, 21)
    expect(ids(otro, 1)).toEqual([[11, 12], [13]])
    expect(ids(otro, 2)).toEqual([[20, 10, 21]])
    expect(otro[1].vueltas[0][1]).toEqual({ destinoId: 10 })
    expect(ids(moverSobre(base, 99, 20), 2)).toEqual([[99, 20, 21]])
  })

  it('soltar sobre algo que no es una parada no cambia nada', () => {
    expect(moverSobre(base, 10, 99)).toBe(base)
  })
})


describe('lo que vale para ciertos puntos (matriz y dibujo por calle)', () => {
  type Punto = { id: number; lat: number | null; lng: number | null }
  const dia: { deposito: { lat: number; lng: number }; destinos: Punto[] } = {
    deposito: { lat: -34.67, lng: -58.42 },
    destinos: [
      { id: 10, lat: -34.645, lng: -58.41 },
      { id: 11, lat: -34.65, lng: -58.4 },
      { id: 12, lat: null, lng: null },
    ],
  }
  const moverPin = (id: number, lat: number) => ({ ...dia, destinos: dia.destinos.map((d) => (d.id === id ? { ...d, lat, lng: -58.4 } : d)) })

  it('la matriz no sirve más si se mueve un pin o el depósito, o si aparece un destino con punto', () => {
    const pedida = firmaPuntos(dia)
    const m = { nodos: [10, 11] }
    expect(matrizVigente(m, pedida, firmaPuntos(dia))).toBe(true)
    // Un pin corregido (aunque el aviso que llegó no haya sido 'destino-editado').
    expect(matrizVigente(m, pedida, firmaPuntos(moverPin(11, -34.7)))).toBe(false)
    // El depósito movido.
    expect(matrizVigente(m, pedida, firmaPuntos({ ...dia, deposito: { lat: -34.7, lng: -58.45 } }))).toBe(false)
    // Un destino que se ubicó.
    expect(matrizVigente(m, pedida, firmaPuntos(moverPin(12, -34.6)))).toBe(false)
    // Un destino que ya no está (se entregó) no obliga a pedirla de nuevo.
    expect(matrizVigente(m, pedida, firmaPuntos({ ...dia, destinos: dia.destinos.slice(0, 1) }))).toBe(true)
    expect(matrizVigente(null, pedida, firmaPuntos(dia))).toBe(false)
  })

  it('el dibujo por calle de una vuelta se identifica también por sus puntos', () => {
    const porId = (d: typeof dia) => new Map(d.destinos.map((x) => [x.id, x]))
    const antes = claveDibujo(dia, porId(dia), [10, 11], false)
    expect(claveDibujo(dia, porId(dia), [10, 11], false)).toBe(antes)
    const movido = moverPin(11, -34.7)
    expect(claveDibujo(movido, porId(movido), [10, 11], false)).not.toBe(antes)
    const otroDeposito = { ...dia, deposito: { lat: -34.7, lng: -58.45 } }
    expect(claveDibujo(otroDeposito, porId(dia), [10, 11], false)).not.toBe(antes)
    expect(claveDibujo(dia, porId(dia), [10, 11], true)).not.toBe(antes)
    expect(leerClaveVuelta('v:10,11')).toEqual({ destinoIds: [10, 11], vuelve: true })
    expect(leerClaveVuelta('f:7')).toEqual({ destinoIds: [7], vuelve: false })
  })
})

describe('cómo están los tiempos de viaje', () => {
  it('si la matriz no se pudo calcular queda en error (no «Calculando…» para siempre) y se reintenta sola', () => {
    expect(estadoTiempos(null, null)).toBe('error')
    expect(reintentarTiempos('error')).toBe(true)
  })

  it('la estimada en línea recta se dice y se vuelve a pedir; la de verdad no', () => {
    expect(estadoTiempos({ estimada: true }, null)).toBe('estimada')
    expect(reintentarTiempos('estimada')).toBe(true)
    expect(estadoTiempos({}, null)).toBe('lista')
    expect(reintentarTiempos('lista')).toBe(false)
    expect(reintentarTiempos('cargando')).toBe(false)
  })

  it('un reintento que falla no borra la que sigue sirviendo para estos puntos', () => {
    expect(estadoTiempos(null, { estimada: true })).toBe('estimada')
    expect(estadoTiempos(null, {})).toBe('lista')
  })
})

describe('planes guardados (mientras no está la matriz)', () => {
  const parada = (id: number, jornadaId: number, destinoId: number, orden: number) => ({ id, jornadaId, destinoId, vuelta: 1, orden, fija: false, ordenFijo: false, etaLlegada: null, etaSalida: null, estado: 'pendiente' })
  const plan = (jornadaId: number, ids: string[]) =>
    ({
      jornadaId: String(jornadaId),
      vueltas: [{ numero: 1, paradas: ids.map((id, i) => ({ id, llegada: 480 + i * 30, inicio: 480 + i * 30, salida: 490 + i * 30 })) }],
    }) as unknown as JornadaPlan
  // El servidor guarda el plan con el id de la PARADA (501, 502), no el del destino (10, 11).
  const dia = {
    jornadas: [
      { id: 1, plan: plan(1, ['501', '502']) },
      { id: 2, plan: plan(2, ['601']) },
    ],
    paradas: [parada(501, 1, 10, 1), parada(502, 1, 11, 2), parada(601, 2, 20, 1)],
  } as unknown as Pick<PlanDia, 'jornadas' | 'paradas'>
  const vista: Asig = [
    { jornadaId: 1, vueltas: [[it_(10), it_(11)]] },
    { jornadaId: 2, vueltas: [[it_(20)]] },
  ]

  it('traen el id del destino (la ruta, la línea de tiempo y la tarjeta los buscan por destino)', () => {
    const ps = planesGuardados(dia, vista)
    expect(ps.get(1)!.vueltas[0].paradas.map((p) => p.id)).toEqual(['10', '11'])
    expect(ps.get(2)!.vueltas[0].paradas.map((p) => p.id)).toEqual(['20'])
  })

  it('un camión que cambió en pantalla no muestra los números viejos', () => {
    const ps = planesGuardados(dia, [{ jornadaId: 1, vueltas: [[it_(11), it_(10)]] }, vista[1]])
    expect(ps.has(1)).toBe(false)
    expect(ps.has(2)).toBe(true)
  })

  it('al guardar, el plan que devuelve el servidor (por destino) queda como lo guarda él (por parada)', () => {
    const conIds = planConIdsDeParada(plan(1, ['10', '11']), 1, dia.paradas)
    expect(conIds.vueltas[0].paradas.map((p) => p.id)).toEqual(['501', '502'])
  })

  it('lo guardado que ya no da lo mismo que la cuenta de ahora (depósito movido) se detecta para volver a guardarlo', () => {
    const guardados = planesGuardados(dia, vista)
    // La misma cuenta (con decimales que se redondean igual): nada que rehacer.
    const iguales = new Map([...guardados].map(([id, p]) => [id, { ...p, vueltas: p.vueltas.map((v) => ({ ...v, paradas: v.paradas.map((x) => ({ ...x, llegada: x.llegada + 0.2 })) })) }]))
    expect(planesDesactualizados(guardados, iguales)).toEqual([])
    // Con el depósito en otro lado, el camión 1 llega 12 minutos más tarde a su primera parada.
    const p1 = guardados.get(1)!
    const movido = new Map(guardados).set(1, { ...p1, vueltas: [{ ...p1.vueltas[0], paradas: p1.vueltas[0].paradas.map((x) => ({ ...x, llegada: x.llegada + 12 })) }] })
    expect(planesDesactualizados(guardados, movido)).toEqual([1])
    // Un camión que no está en lo calculado no cuenta.
    expect(planesDesactualizados(guardados, new Map([[2, guardados.get(2)!]]))).toEqual([])
  })
})

describe('la extra en la barra', () => {
  it('roja sólo si se paga; dentro de la tolerancia es naranja y lo dice', () => {
    expect(extraDelDia(498, 480)).toEqual({ valor: '+8 h 18 min', tono: 'rojo', detalle: 'se pagan 8 h' })
    expect(extraDelDia(9, 0)).toEqual({ valor: '+9 min', tono: 'naranja', detalle: 'no se paga (tolerancia)' })
    expect(extraDelDia(0, 0)).toEqual({ valor: '0', tono: 'verde', detalle: 'sin horas extra' })
    // Menos de medio minuto no cuenta.
    expect(extraDelDia(0.3, 0).tono).toBe('verde')
  })
})

describe('los números que entran en la barra', () => {
  const prioridad = ['costo', 'extra', 'camiones', 'horas', 'paradas']
  const items = [
    { clave: 'camiones', ancho: 105 },
    { clave: 'paradas', ancho: 80 },
    { clave: 'horas', ancho: 130 },
    { clave: 'extra', ancho: 140 },
    { clave: 'costo', ancho: 105 },
  ]
  it('si entra todo, no se esconde nada', () => {
    expect(queNoEntra(items, 560, prioridad).size).toBe(0)
  })
  it('si no entra, se va entero el de menos prioridad (nunca el costo ni la extra)', () => {
    expect([...queNoEntra(items, 540, prioridad)]).toEqual(['paradas'])
    expect([...queNoEntra(items, 400, prioridad)].sort()).toEqual(['horas', 'paradas'])
    expect(queNoEntra(items, 250, prioridad).has('costo')).toBe(false)
    expect(queNoEntra(items, 250, prioridad).has('extra')).toBe(false)
  })
})

describe('la propuesta del sugerido', () => {
  const resumen = { camiones: 4, paradas: 30, bultos: 600, metros: 180_000, pagoMin: 1920, extraMin: 0, extraPagaMin: 0, costo: 2_700_000, productividad: 0.7, sinAsignar: 5 }
  const asig: Asig = [
    { jornadaId: 2, vueltas: [[{ destinoId: 20, fija: false, ordenFijo: false }]] },
    { jornadaId: 1, vueltas: [[{ destinoId: 10, fija: false, ordenFijo: false }]] },
  ]

  it('el antes y el después: "=" sólo si no cambia de verdad', () => {
    const filas = compararResumen(resumen, { ...resumen, metros: 180_020, costo: 2_600_000 })
    expect(filas.find((f) => f.clave === 'metros')).toMatchObject({ igual: true })
    expect(filas.find((f) => f.clave === 'costo')).toMatchObject({ igual: false, mejor: true })
    expect(filas.find((f) => f.clave === 'paradas')).toMatchObject({ igual: true })
  })

  it('sin cambios: la misma asignación (en otro orden o con camiones vacíos) o los mismos números', () => {
    const otroOrden = [asig[1], asig[0], { jornadaId: 3, vueltas: [] }]
    expect(mismaAsignacion(otroOrden, asig)).toBe(true)
    expect(propuestaSinCambios({ asignacion: otroOrden, antes: resumen, despues: { ...resumen, costo: 1 } }, asig)).toBe(true)
    // "Usar menos camiones" que deja los mismos 4 y los mismos números, aunque reordene.
    const reordenada: Asig = [{ jornadaId: 1, vueltas: [[{ destinoId: 20 }]] }, { jornadaId: 2, vueltas: [[{ destinoId: 10 }]] }]
    expect(propuestaSinCambios({ asignacion: reordenada, antes: resumen, despues: { ...resumen } }, asig)).toBe(true)
    expect(propuestaSinCambios({ asignacion: reordenada, antes: resumen, despues: { ...resumen, costo: 2_500_000 } }, asig)).toBe(false)
  })

  it('el motivo de lo que queda afuera, con el nombre del requisito y agrupado', () => {
    expect(motivoLegible('Ningún vehículo tiene lo que pide (no_semi)', ['no_semi'])).toBe('Ningún camión del día cumple lo que pide: No entra semi')
    expect(motivoLegible('Ningún vehículo tiene lo que pide (no_semi, entra_caba)')).toBe('Ningún camión del día cumple lo que pide: No entra semi, Vehículo que entra a CABA')
    expect(motivoLegible('No se llega a tiempo a su horario de recepción')).toBe('No se llega a tiempo a su horario de recepción')
    // Los de bultos van juntos (sin el número) y el general dice lo mismo venga de donde venga.
    expect(motivoLegible('Lleva 1049 bultos y no entra en ningún vehículo')).toBe(motivoLegible('Lleva 296 bultos y no entra en ningún vehículo'))
    expect(motivoLegible('No entra en ninguna jornada sin pasarse de horas, capacidad u horario')).toBe('No entra en ningún camión sin pasarse de horas, capacidad u horario')
    const destinos = new Map([
      [1, { id: 1, nombre: 'CHEN CHU CHU', requiere: ['no_semi'] }],
      [2, { id: 2, nombre: 'A', requiere: [] }],
      [3, { id: 3, nombre: 'B', requiere: [] }],
    ])
    const grupos = agruparSinAsignar(
      [
        { destinoId: 2, motivo: 'No entra en ningún camión sin pasarse de horas, capacidad u horario' },
        { destinoId: 3, motivo: 'No entra en ningún camión sin pasarse de horas, capacidad u horario' },
        { destinoId: 1, motivo: 'Ningún vehículo tiene lo que pide (no_semi)' },
      ],
      destinos,
    )
    // Lo propio de cada destino primero; el "no entra" general, al final.
    expect(grupos.map((g) => [g.motivo, g.destinos.map((d) => d.id)])).toEqual([
      ['Ningún camión del día cumple lo que pide: No entra semi', [1]],
      ['No entra en ningún camión sin pasarse de horas, capacidad u horario', [2, 3]],
    ])
  })
})

describe('el eje de la línea de tiempo', () => {
  const fila = { inicioMin: 420, pagasMin: 480, hasta: 15 * 60, finExtra: null }
  it('de 6 a 19 como mínimo, en horas enteras', () => {
    expect(ejeTiempo([fila], [], 600)).toEqual([360, 1140])
    expect(ejeTiempo([{ ...fila, inicioMin: 330 }], [{ inicioMin: 400, finMin: 1210 }], 600)).toEqual([300, 1260])
  })
  it('con una extra que termina tarde deja lugar para su texto a la derecha', () => {
    // Termina 23:18 (más el regreso que no se paga): el texto empieza en 23:48.
    const tarde = { inicioMin: 930, pagasMin: 60, hasta: 23 * 60 + 48, finExtra: 23 * 60 + 48 }
    for (const ancho of [584, 744, 1224]) {
      const [desde, hasta] = ejeTiempo([fila, tarde], [], ancho)
      const libre = ((hasta - tarde.finExtra) / (hasta - desde)) * ancho
      expect(libre).toBeGreaterThanOrEqual(ANCHO_TEXTO_EXTRA)
      expect(hasta % 60).toBe(0)
    }
  })
})

describe('la numeración de la hoja impresa', () => {
  it('sigue la cuenta de una vuelta a la otra (como el mapa y la app del chofer)', () => {
    const vueltas = [{ paradas: [1, 2, 3] }, { paradas: [4, 5, 6] }, { paradas: [7] }]
    const antes = paradasAntesDeCadaVuelta(vueltas)
    expect(antes).toEqual([0, 3, 6])
    // La primera de la vuelta 2 es la 4, no la 1.
    expect(antes[1] + 1).toBe(4)
  })
})

describe('la tarjeta del mapa', () => {
  // Un mapa de 1376 × 900 con el panel izquierdo (384), la ruta abierta a la derecha (384), arriba 178 y abajo la línea de tiempo (240).
  const mapa = { w: 1376, h: 900 }
  const tarjeta = { ancho: 288, alto: 160 }
  const margen = { left: 384, right: 384, top: 178, bottom: 240 }

  it('a la derecha del punto si entra; si no, a su izquierda', () => {
    expect(lugarTarjeta({ x: 500, y: 400 }, mapa, tarjeta, margen)).toEqual({ left: 518, top: 320 })
    expect(lugarTarjeta({ x: 900, y: 400 }, mapa, tarjeta, margen)).toEqual({ left: 594, top: 320 })
  })

  it('con el punto debajo del panel de la ruta, la tarjeta queda entera a su izquierda (no debajo del panel)', () => {
    const { left } = lugarTarjeta({ x: 1075, y: 400 }, mapa, tarjeta, margen)
    expect(left + tarjeta.ancho).toBeLessThanOrEqual(mapa.w - margen.right)
    expect(left).toBe(704)
  })

  it('con el punto debajo del panel izquierdo, tampoco se mete debajo de él; y en alto queda entre los paneles', () => {
    expect(lugarTarjeta({ x: 100, y: 120 }, mapa, tarjeta, margen)).toEqual({ left: 384, top: 178 })
    expect(lugarTarjeta({ x: 500, y: 880 }, mapa, tarjeta, margen).top).toBe(900 - 240 - 160)
  })
})

describe('la fecha de la URL', () => {
  it('sólo una fecha que existe; lo demás cae al día por defecto', () => {
    expect(fechaValida('2026-10-06')).toBe(true)
    expect(fechaValida('2028-02-29')).toBe(true)
    for (const mala of ['2026-13-45', '2026-02-30', '2027-02-29', 'abc', '', undefined, '2026-1-5', '0000-01-01']) expect(fechaValida(mala)).toBe(false)
  })
})
