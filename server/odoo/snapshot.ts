/**
 * Odoo "de mentira" a partir de una foto de Producción (data/snapshot-odoo.json, fuera de git).
 *
 * La foto se saca con scripts/foto-odoo.sh (SQL de sólo lectura en el server). Sirve para
 * desarrollar y para las demos con datos reales sin tocar Odoo. Las escrituras quedan en memoria y
 * en el log: nada sale de la PC.
 *
 * Opción `hoy`: corre las fechas de los remitos pendientes para que parezcan de hoy (así siempre hay
 * algo para planificar en una demo).
 */
import fs from 'node:fs'
import type { Logger } from '../log'
import type { HojaRutaOdoo, JornadaParaOdoo, LecturaOdoo, LineaHojaRutaOdoo, OdooTms, RemitoOdoo, ResultadoEscritura } from './tipos'

type Foto = {
  extraido: string
  pickings: RemitoOdoo[]
  partners: LecturaOdoo['contactos']
  transportistas: LecturaOdoo['transportistas']
  vehiculos: LecturaOdoo['vehiculos']
  servicios: LecturaOdoo['servicios']
  citaciones: LecturaOdoo['citaciones']
  hojas_ruta?: HojaRutaOdoo[]
  hojas_ruta_lineas?: LineaHojaRutaOdoo[]
}

export class OdooSnapshot implements OdooTms {
  readonly modo = 'snapshot' as const
  readonly escribe = true
  private proximoId = 900_000
  readonly escrituras: { tipo: string; datos: unknown }[] = []

  constructor(
    private archivo: string,
    private log: Logger,
    private opciones: { pendientesComoHoy?: boolean } = {},
  ) {}

  existe(): boolean {
    return fs.existsSync(this.archivo)
  }

  async leer(): Promise<LecturaOdoo> {
    if (!this.existe()) {
      this.log.warn(`No está la foto de Odoo (${this.archivo}): no hay pedidos para mostrar. Sacala con scripts/foto-odoo.sh.`)
      return { momento: new Date().toISOString(), remitos: [], contactos: [], transportistas: [], vehiculos: [], servicios: [], citaciones: [] }
    }
    const foto = JSON.parse(fs.readFileSync(this.archivo, 'utf8')) as Foto
    let remitos = foto.pickings
    if (this.opciones.pendientesComoHoy) {
      // Los que en la foto ya tienen hoja de ruta se entregaron: para la demo, los últimos 3 días de
      // remitos vuelven a estar pendientes.
      const fechas = [...new Set(remitos.map((r) => (r.create_date ?? '').slice(0, 10)).filter(Boolean))].sort().slice(-3)
      remitos = remitos.map((r) =>
        fechas.includes((r.create_date ?? '').slice(0, 10)) && r.estado_despacho !== 'void'
          ? { ...r, tms_roadmap_id: null, tms_roadmap_line_id: null, tms_citation_id: null, delivery_state: 'no' }
          : r,
      )
    }
    return {
      momento: foto.extraido,
      remitos,
      contactos: foto.partners,
      transportistas: foto.transportistas,
      vehiculos: foto.vehiculos,
      servicios: foto.servicios,
      citaciones: foto.citaciones,
      hojasRuta: foto.hojas_ruta ?? [],
      lineasHojaRuta: foto.hojas_ruta_lineas ?? [],
    }
  }

  async escribirJornada(j: JornadaParaOdoo): Promise<ResultadoEscritura> {
    const citacionId = j.citacionId ?? this.proximoId++
    const hojasRuta = j.vueltas.map(() => this.proximoId++)
    this.escrituras.push({ tipo: 'jornada', datos: { ...j, citacionId, hojasRuta } })
    this.log.info(`[Odoo de la foto] citación ${citacionId} con ${hojasRuta.length} hoja(s) de ruta (no sale de la PC)`)
    return { citacionId, hojasRuta }
  }

  async marcarEntrega(remitoOdooId: number, estado: 'delivered' | 'returned' | 'no', cuando: Date): Promise<void> {
    this.escrituras.push({ tipo: 'entrega', datos: { remitoOdooId, estado, cuando } })
  }

  async cerrarCitacion(citacionId: number, horaFin: number, horasExtra: number): Promise<void> {
    this.escrituras.push({ tipo: 'cierre', datos: { citacionId, horaFin, horasExtra } })
  }
}

/** Odoo apagado: no lee ni escribe nada. */
export class OdooApagado implements OdooTms {
  readonly modo = 'apagado' as const
  readonly escribe = false
  async leer(): Promise<LecturaOdoo> {
    return { momento: new Date().toISOString(), remitos: [], contactos: [], transportistas: [], vehiculos: [], servicios: [], citaciones: [] }
  }
  async escribirJornada(): Promise<ResultadoEscritura> {
    throw new Error('Odoo está apagado (ODOO_MODO=apagado).')
  }
  async marcarEntrega(): Promise<void> {}
  async cerrarCitacion(): Promise<void> {}
}
