/**
 * El panel del camión elegido en En vivo: la línea de tiempo sigue a "Repetir el día" y los gastos
 * del chofer se ven con la foto del ticket.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AlertaVivo, DetalleJornada, JornadaVivo } from '@shared/chofer'
import { SIN_FILTROS } from './filtros'
import { alertaMasGrave, BarraFiltros, PanelCamion, TarjetaCamion, textoGrupo, type Apretada } from './Paneles'

const j = {
  id: 7,
  color: '#df1484',
  codigo: '123456',
  estado: 'terminada',
  vehiculo: 'Camión 3',
  patente: 'AB123CD',
  transportista: 'Expreso Sur',
  chofer: 'Carlos',
  telefono: null,
  finModo: 'ultima_entrega',
  inicioMin: 420,
  pagasMin: 480,
  inicioReal: '2026-10-05T10:05:00.000Z',
  finReal: '2026-10-05T18:30:00.000Z',
  paradas: { total: 0, cerradas: 0, entregadas: 0, parciales: 0, noEntregadas: 0, enDestino: 0 },
  bultos: { plan: 0, entregados: 0 },
  avance: 1,
  proxima: null,
  ultimaPosicion: null,
  atrasoMin: 0,
  finPlan: 900,
  finProyectado: null,
  pagoConsumidoMin: 480,
  extraProyectadaMin: 0,
  extraPagaProyectadaMin: 0,
  costoExtraProyectado: 0,
  costoHoraExtra: 0,
  alertas: [],
  seguimiento: null,
  rutaViva: null,
  zona: null,
  actual: null,
  proximaVivo: null,
} as JornadaVivo

const d: DetalleJornada = {
  id: 7,
  fecha: '2026-10-05',
  color: '#df1484',
  estado: 'terminada',
  inicioMin: 420,
  pagasMin: 480,
  cargaMin: 45,
  finModo: 'ultima_entrega',
  inicioReal: '2026-10-05T10:05:00.000Z',
  finReal: '2026-10-05T18:30:00.000Z',
  plan: null,
  real: null,
  paradas: [],
  geometria: null,
  recorrido: [],
  gastos: [
    { id: 1, tipo: 'peaje', importe: 15000, nota: 'Riccheri', ts: '2026-10-05T12:00:00.000Z', foto: '/api/vivo/fotos/7/gasto-abc.jpg' },
    { id: 2, tipo: 'estacionamiento', importe: 1200, nota: null, ts: '2026-10-05T14:00:00.000Z', foto: null },
  ],
  hitos: [],
  segmentos: [],
  seguimiento: null,
}

const panel = (repetir: number | null) => renderToStaticMarkup(createElement(PanelCamion, { j, d, repetir, seguir: false, alSeguir: () => {}, alCerrar: () => {} }))

describe('panel del camión en En vivo', () => {
  it('repitiendo el día, la línea de tiempo marca la hora que se repite (no la de ahora)', () => {
    // 13:15 UTC = 10:15 en Buenos Aires, del día de la jornada (ya terminada).
    const html = panel(Date.parse('2026-10-05T13:15:00.000Z'))
    expect(html).toContain('data-marca="repetir"')
    expect(html).toMatch(/data-marca="repetir"[^>]*>\s*<span[^>]*>10:15<\/span>/)
  })

  it('sin repetir, una jornada terminada no muestra la marca de ahora', () => {
    expect(panel(null)).not.toContain('data-marca=')
  })

  it('los gastos del chofer se ven, con el link a la foto del ticket', () => {
    const html = panel(null)
    expect(html).toContain('Gastos del chofer')
    expect(html).toContain('href="/api/vivo/fotos/7/gasto-abc.jpg"')
    expect(html).toContain('Riccheri')
    expect(html).toContain('sin ticket')
  })

  it('la etiqueta del estado dice por qué no hay señal si se sabe (GPS apagado, app cerrada)', () => {
    expect(textoGrupo('sin_senal', 'gps_apagado')).toBe('GPS apagado')
    expect(textoGrupo('sin_senal', 'app_cerrada')).toBe('App cerrada')
    expect(textoGrupo('sin_senal', 'sin_senal')).toBe('Sin señal')
    expect(textoGrupo('en_ruta', 'manejando')).toBe('En ruta')
  })
})

describe('pantalla de control: las tarjetas entran todas', () => {
  const enRuta = {
    ...j,
    estado: 'en_curso',
    finReal: null,
    paradas: { total: 4, cerradas: 1, entregadas: 1, parciales: 0, noEntregadas: 0, enDestino: 0 },
    finProyectado: 900,
    proximaVivo: { id: 1, nombre: 'EXPRESO EL PAQUETE', lat: null, lng: null, etaPlan: 600, etaVivo: Date.now() + 10 * 60_000, atrasoMin: 0, fueraDeVentana: false },
  } as JornadaVivo
  const alerta = (tipo: AlertaVivo['tipo'], nivel: AlertaVivo['nivel'], texto: string): AlertaVivo => ({ clave: `7:${tipo}`, jornadaId: 7, tipo, nivel, texto, desde: null })
  const tarjeta = (x: JornadaVivo, apretada: Apretada = 0) => renderToStaticMarkup(createElement(TarjetaCamion, { j: x, compacta: true, apretada, elegida: false, alElegir: () => {} }))

  it('la alerta más grave va en el renglón del chofer (la tarjeta no crece) y dice cuántas más hay', () => {
    const extra = alerta('extra', 'atencion', 'Se proyecta 1 h de extra')
    const atraso = alerta('atraso', 'grave', 'Va 47 min atrasado contra el plan')
    expect(alertaMasGrave([extra, atraso])).toBe(atraso)
    const html = tarjeta({ ...enRuta, alertas: [extra, atraso] })
    expect(html).toContain('>Va 47 min atrasado contra el plan<')
    expect(html).not.toContain('>Se proyecta 1 h de extra<')
    expect(html).toContain('>+1<')
    expect(html).not.toContain('>Carlos · Expreso Sur<')
    // Sin alertas, el chofer en ese mismo renglón.
    expect(tarjeta(enRuta)).toContain('>Carlos · Expreso Sur<')
  })

  it('si no entran, se aprietan: sin la línea de la próxima (el fin pasa al avance), y en dos renglones', () => {
    const normal = tarjeta(enRuta, 0)
    expect(normal).toContain('EXPRESO EL PAQUETE')
    expect(normal).toContain('Fin 15:00')
    const sinProxima = tarjeta(enRuta, 1)
    expect(sinProxima).not.toContain('EXPRESO EL PAQUETE')
    expect(sinProxima).toContain('Fin 15:00')
    const dos = tarjeta(enRuta, 2)
    expect(dos).not.toContain('EXPRESO EL PAQUETE')
    expect(dos).not.toContain('Fin ')
    expect(dos).toContain('>1/4<')
  })
})

describe('repetir el día: los estados del filtro', () => {
  it('cuentan cómo estaba cada camión a la hora que se repite, y la muestran', () => {
    const js = [7, 8].map((id) => ({ ...j, id, estado: 'en_curso', finReal: null }) as JornadaVivo)
    const barra = (repitiendo: number | null, grupo?: (x: JornadaVivo) => 'en_cliente') =>
      renderToStaticMarkup(createElement(BarraFiltros, { jornadas: js, filtros: SIN_FILTROS, cambiar: () => {}, limpiar: () => {}, visibles: 2, repitiendo, grupo }))
    // Ahora: sin seguimiento ni posición, "Sin iniciar".
    expect(barra(null)).toContain('Sin iniciar<span class="numeros opacity-70">2</span>')
    // A las 10:15 (13:15 UTC) los dos estaban en el cliente.
    const repitiendo = barra(Date.parse('2026-10-05T13:15:00.000Z'), () => 'en_cliente')
    expect(repitiendo).toContain('En cliente<span class="numeros opacity-70">2</span>')
    expect(repitiendo).not.toContain('Sin iniciar')
    expect(repitiendo).toContain('>10:15<')
  })
})
