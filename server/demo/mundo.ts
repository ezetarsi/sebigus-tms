/**
 * Lo que se inventa en el Odoo de la demo (server/demo/odooDemo.ts): la flota (las empresas que nos reparten y sus
 * camiones), los expresos con su depósito y los remitos de cada día, a clientes de mentira en el AMBA (jugueterías,
 * bazares, cadenas…) o del interior (que van por expreso). Las direcciones se pegan a calles de verdad con el OSRM
 * propio (direcciones.ts); su punto queda en el mundo para que la demo no tenga que geocodificar nada.
 */
import { normalizarClave } from '../geo/geocodificador'
import type { Logger } from '../log'
import type { ContactoOdoo, RemitoOdoo } from '../odoo/tipos'
import type { Azar } from './azar'
import { CLIENTES_INTERIOR, COMERCIOS, EXPRESOS, FLOTA, patente, ZONAS_CLIENTES, ZONAS_EXPRESOS, type Zona } from './catalogo'
import { inventarDireccion, type DireccionDemo } from './direcciones'
import type { MundoDemo, OdooDemo } from './odooDemo'

/** El transportista de los remitos que llevan nuestros camiones (en Odoo se llama así; ver shared/alcance.ts). */
export const NOMBRE_REPARTO_PROPIO = 'Reparto Propio'

function contacto(m: MundoDemo, datos: Partial<ContactoOdoo> & { name: string }): ContactoOdoo {
  const c: ContactoOdoo = {
    id: m.proximoId++,
    display_name: datos.display_name ?? datos.name,
    parent_id: null,
    type: 'contact',
    is_company: true,
    street: null,
    street2: null,
    city: null,
    zip: null,
    state: null,
    lat: null,
    lng: null,
    phone: null,
    vat: null,
    industry_id: null,
    transportista_id: null,
    ...datos,
  }
  m.contactos.push(c)
  return c
}

const telefono = (azar: Azar) => `11 ${azar.entre(4000, 6999)}-${String(azar.entre(0, 9999)).padStart(4, '0')}`
const cuit = (azar: Azar) => `30-${azar.entre(50_000_000, 71_999_999)}-${azar.entre(0, 9)}`

/** Elige una zona según su peso. */
const zonaAlAzar = (azar: Azar, zonas: Zona[]) => azar.pesado(zonas.map((z) => [z, z.peso] as const))

/** Un transportista con su contacto (el nombre y, si tiene, la dirección de su depósito). */
function transportista(m: MundoDemo, nombre: string, extra: Partial<ContactoOdoo> = {}) {
  const c = contacto(m, { ...extra, name: nombre })
  const id = m.proximoId++
  m.transportistas.push({ id, partner_id: c.id })
  c.transportista_id = id
  return { id, contacto: c }
}

/**
 * El mundo de una demo recién creada: las empresas que nos reparten con sus camiones (los de la demo) y el
 * transportista "Reparto Propio" de los remitos que llevan nuestros camiones. Sin remitos.
 */
export function sembrarFlota(m: MundoDemo, azar: Azar): void {
  if (!m.transportistas.some((t) => m.contactos.find((c) => c.id === t.partner_id)?.name === NOMBRE_REPARTO_PROPIO)) {
    transportista(m, NOMBRE_REPARTO_PROPIO)
  }
  for (const empresa of FLOTA) {
    if (m.contactos.some((c) => c.name === empresa.empresa)) continue
    const t = transportista(m, empresa.empresa, { phone: telefono(azar), vat: cuit(azar), street: 'Av. Mosconi 2840', zip: '1870', city: 'Avellaneda' })
    for (const v of empresa.vehiculos) {
      m.vehiculos.push({
        id: m.proximoId++,
        name: v.nombre,
        patente_trc: patente(azar),
        patente_semi: v.tipo === 'Semi' ? patente(azar) : null,
        active: true,
        transport_type_id: null,
        tipo: v.tipo,
        transportista_id: t.id,
        weight_capacity_limit: null,
        package_limit: v.capacidad,
      })
    }
  }
}

/** Los expresos de la demo con su depósito (Pompeya, Soldati, Barracas…), una sola vez por mundo. */
async function asegurarExpresos(odoo: OdooDemo, azar: Azar, osrmUrl: string | null, log?: Logger): Promise<void> {
  const faltan = EXPRESOS.filter((n) => !odoo.mundo.contactos.some((c) => c.name === n))
  if (!faltan.length) return
  const direcciones: { nombre: string; d: DireccionDemo }[] = []
  for (const nombre of faltan) direcciones.push({ nombre, d: await inventarDireccion(azar, zonaAlAzar(azar, ZONAS_EXPRESOS), osrmUrl, log) })
  await odoo.cambiar((m) => {
    for (const { nombre, d } of direcciones) {
      const t = transportista(m, nombre, { street: `${d.calle} ${d.altura}`, zip: d.cp, city: d.localidad, phone: telefono(azar), vat: cuit(azar) })
      m.puntos[normalizarClave(direccionDe(t.contacto))] = { lat: d.lat, lng: d.lng }
    }
  })
}

/** Como la arma Odoo para el remito (y la sincronización para el destino): calle y número, CP, localidad. */
export function direccionDe(c: Pick<ContactoOdoo, 'street' | 'zip' | 'city'>): string {
  return [c.street, c.zip, c.city].filter((x) => x && String(x).trim()).join(', ')
}

/** Bultos de un remito: casi todos entre 5 y 30, algunos grandes (hasta 60). */
export function bultosAlAzar(azar: Azar): number {
  const r = azar()
  if (r < 0.6) return azar.entre(5, 20)
  if (r < 0.9) return azar.entre(21, 38)
  return azar.entre(39, 60)
}

const OBSERVACIONES = [
  'Entregar por el portón de atrás',
  'Llamar antes de llegar',
  'Frágil: no apilar más de 4',
  'Pedir firma y sello',
  'Descarga en el subsuelo (hay montacargas)',
  'Preguntar por el encargado de depósito',
]

export type OpcionesPedidos = {
  /** El día de los remitos (fecha de carga), aaaa-mm-dd. */
  fecha: string
  cantidad: number
  /** El OSRM propio para pegar las direcciones a una calle (null: calles de respaldo). */
  osrmUrl: string | null
  /** Parte que va por expreso (el resto, reparto propio a comercios del AMBA). */
  expresos?: number
  /** Probabilidad de que el pedido sea de un cliente que ya compró (la historia: los mismos clientes vuelven a pedir). */
  reusar?: number
  /** Clientes y expresos que no hay que usar (los que tienen algo pendiente de otro día). */
  evitar?: Set<string>
  /** Todos con la fecha de carga de ese día (la historia); si no, alguno de ayer o de antes de ayer. */
  mismoDia?: boolean
  log?: Logger
}

export type ResumenPedidos = { remitos: number; clientes: number; bultos: number; porExpreso: number }

/**
 * Remitos nuevos de mentira para entregar: la mayoría a comercios del AMBA (reparto propio) y una parte a clientes del
 * interior que van por expreso (el camión los deja en el depósito del expreso). Algunos clientes tienen dos remitos.
 */
export async function inventarPedidos(odoo: OdooDemo, azar: Azar, o: OpcionesPedidos): Promise<ResumenPedidos> {
  await asegurarExpresos(odoo, azar, o.osrmUrl, o.log)
  const m0 = odoo.mundo
  const usados = new Set(m0.contactos.map((c) => c.name))
  const evitar = o.evitar ?? new Set<string>()
  const expresos = m0.transportistas
    .map((t) => ({ t, c: m0.contactos.find((c) => c.id === t.partner_id)! }))
    .filter((x) => x.c && EXPRESOS.includes(x.c.name ?? '') && !evitar.has(x.c.name ?? ''))
  const reparto = m0.transportistas.find((t) => m0.contactos.find((c) => c.id === t.partner_id)?.name === NOMBRE_REPARTO_PROPIO)
  if (!reparto) throw new Error('El mundo de la demo no tiene el transportista "Reparto Propio".')
  // Los clientes que ya compraron (con el transportista de su último remito), para volver a pedir.
  const ultimoCarrier = new Map<number, number>()
  for (const r of m0.remitos) if (r.partner_id != null && r.carrier_id != null) ultimoCarrier.set(r.partner_id, r.carrier_id)
  const conocidos = m0.contactos.filter((c) => ultimoCarrier.has(c.id) && !evitar.has(c.name ?? '') && (c.lat != null || expresos.some((x) => x.t.id === ultimoCarrier.get(c.id))))

  // Los clientes del AMBA, con su dirección pegada a una calle (lo único que tarda: se pide de a uno al OSRM).
  type Nuevo =
    | { tipo: 'amba'; nombre: string; d: DireccionDemo; remitos: number }
    | { tipo: 'interior'; nombre: string; ciudad: string; cp: string; remitos: number; expreso: number }
    | { tipo: 'conocido'; contactoId: number; carrier: number; remitos: number; expreso: boolean }
  const nuevos: Nuevo[] = []
  let faltan = o.cantidad
  const parteExpreso = o.expresos ?? 0.3
  let intentos = 0
  while (faltan > 0 && intentos++ < o.cantidad * 4) {
    const remitos = Math.min(faltan, azar.chance(0.18) ? 2 : 1)
    const libresConocidos = conocidos.filter((c) => !nuevos.some((x) => x.tipo === 'conocido' && x.contactoId === c.id))
    if (o.reusar && libresConocidos.length && azar.chance(o.reusar)) {
      const c = azar.elegir(libresConocidos)
      const carrier = ultimoCarrier.get(c.id)!
      nuevos.push({ tipo: 'conocido', contactoId: c.id, carrier, remitos, expreso: carrier !== reparto.id })
    } else if (azar() < parteExpreso && expresos.length) {
      const libres = CLIENTES_INTERIOR.filter((c) => !usados.has(c.nombre))
      const cli = libres.length ? azar.elegir(libres) : azar.elegir(CLIENTES_INTERIOR)
      const nombre = libres.length ? cli.nombre : `${cli.nombre} (${cli.ciudad})`
      if (usados.has(nombre)) continue
      usados.add(nombre)
      nuevos.push({ tipo: 'interior', nombre, ciudad: cli.ciudad, cp: cli.cp, remitos, expreso: azar.elegir(expresos).t.id })
    } else {
      const comercio = azar.pesado(COMERCIOS.map((x) => [x, x.peso] as const))
      const zona = zonaAlAzar(azar, ZONAS_CLIENTES)
      const base = azar.elegir(comercio.nombres)
      const nombre = comercio.cadena ? `${base} ${zona.nombre}` : base
      if (usados.has(nombre)) continue
      usados.add(nombre)
      nuevos.push({ tipo: 'amba', nombre, d: await inventarDireccion(azar, zona, o.osrmUrl, o.log), remitos: comercio.tipo === 'Mayorista' || comercio.cadena ? remitos + (azar.chance(0.3) ? 1 : 0) : remitos })
    }
    faltan -= nuevos.at(-1)!.remitos
  }

  return odoo.cambiar((m) => {
    let bultosTotal = 0
    let n = 0
    let porExpreso = 0
    const [y, mo, d] = o.fecha.split('-').map(Number)
    for (const x of nuevos) {
      let cliente: ContactoOdoo
      let entrega: ContactoOdoo
      let carrier: number
      if (x.tipo === 'conocido') {
        cliente = m.contactos.find((c) => c.id === x.contactoId)!
        carrier = x.carrier
        entrega = x.expreso ? m.contactos.find((c) => c.id === m.transportistas.find((t) => t.id === carrier)?.partner_id)! : cliente
        if (x.expreso) porExpreso += x.remitos
      } else if (x.tipo === 'amba') {
        cliente = contacto(m, { name: x.nombre, street: `${x.d.calle} ${x.d.altura}`, zip: x.d.cp, city: x.d.localidad, lat: x.d.lat, lng: x.d.lng, phone: telefono(azar), vat: cuit(azar) })
        m.puntos[normalizarClave(direccionDe(cliente))] = { lat: x.d.lat, lng: x.d.lng }
        entrega = cliente
        carrier = reparto.id
      } else {
        cliente = contacto(m, { name: x.nombre, street: `San Martín ${azar.entre(100, 2400)}`, zip: x.cp, city: x.ciudad, phone: `${azar.entre(220, 399)} ${azar.entre(400, 499)}-${azar.entre(1000, 9999)}`, vat: cuit(azar) })
        const t = m.transportistas.find((t) => t.id === x.expreso)!
        entrega = m.contactos.find((c) => c.id === t.partner_id)!
        carrier = t.id
        porExpreso += x.remitos
      }
      for (let i = 0; i < x.remitos; i++) {
        const numero = m.numeroRemito++
        const bultos = bultosAlAzar(azar)
        bultosTotal += bultos
        n++
        // La fecha de carga: casi todo de hoy; algo de ayer o de antes de ayer (más urgente). En la historia, ese día.
        const DIAS_ANTES = [
          [0, 7],
          [1, 2],
          [2, 1],
        ] as const
        const diasAntes = o.mismoDia ? 0 : azar.pesado(DIAS_ANTES)
        const carga = new Date(Date.UTC(y, mo - 1, d - diasAntes, 11 + azar.entre(0, 8), azar.entre(0, 59)))
        const remito: RemitoOdoo = {
          id: m.proximoId++,
          name: `RI/9${String(numero).padStart(4, '0')}`,
          create_date: carga.toISOString().slice(0, 19),
          fecha_entrega: carga.toISOString().slice(0, 19),
          fecha_despacho: null,
          codigo_wms: `T9${String(numero).padStart(4, '0')}`,
          doc_origen: `S9${String(numero).padStart(4, '0')} - P`,
          partner_id: cliente.id,
          partner_address_id: cliente.id,
          cantidad_bultos: bultos,
          cantidad_lineas: azar.entre(2, 40),
          carrier_id: carrier,
          observaciones: azar.chance(0.15) ? azar.elegir(OBSERVACIONES) : '',
          estado_digip: 'sent',
          estado_despacho: 'prepared',
          delivery_state: 'no',
          direccion_entrega: direccionDe(entrega),
          contacto_calle: entrega.street,
          contacto_cp: entrega.zip,
          contacto_ciudad: entrega.city,
          company_id: 1,
          sale_id: m.proximoId++,
          sale_name: `S9${String(numero).padStart(4, '0')} - P`,
          amount_totals: Math.round(bultos * azar.entre(28, 62)) * 1000,
          tms_roadmap_line_id: null,
          tms_roadmap_id: null,
          tms_citation_id: null,
        }
        m.remitos.push(remito)
      }
    }
    return { remitos: n, clientes: nuevos.length, bultos: bultosTotal, porExpreso }
  })
}
