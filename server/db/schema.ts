/**
 * Esquema de la base del TMS (PostgreSQL; PGlite en desarrollo).
 *
 * Después de cambiarlo: `npm run db:generate` genera la migración en server/db/migrations (se
 * commitea) y el servidor la aplica sola al arrancar.
 *
 * Convenciones: minutos del día como enteros (420 = 7:00, Buenos Aires); instantes reales como
 * timestamptz; plata en pesos como double (es control de gestión, no contabilidad).
 */
import { sql } from 'drizzle-orm'
import {
  bigserial,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import type { JornadaReal, SinFotoRemito, TipoFoto } from '../../shared/chofer'
import type { ResumenSeguimiento } from '../../shared/seguimiento'
import type { FinModo, JornadaPlan, RedondeoExtra, Ventana } from '../../shared/optimizador/tipos'
import type { DatosCitacionOdoo } from '../../shared/costos'
import type { TipoEntrega } from '../../shared/alcance'

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const creado = () => ts('creado').notNull().defaultNow()

// ───────────────────────────── Usuarios ─────────────────────────────

export type Rol = 'admin' | 'analista' | 'monitor'

export const usuarios = pgTable('usuarios', {
  id: serial('id').primaryKey(),
  usuario: text('usuario').notNull().unique(),
  nombre: text('nombre').notNull(),
  rol: text('rol').$type<Rol>().notNull().default('analista'),
  hash: text('hash').notNull(),
  activo: boolean('activo').notNull().default(true),
  /** 'dark' | 'light' | 'system' */
  tema: text('tema').notNull().default('dark'),
  creado: creado(),
  ultimoIngreso: ts('ultimo_ingreso'),
})

export const sesiones = pgTable(
  'sesiones',
  {
    tokenHash: text('token_hash').primaryKey(),
    usuarioId: integer('usuario_id')
      .notNull()
      .references(() => usuarios.id, { onDelete: 'cascade' }),
    creada: ts('creada').notNull().defaultNow(),
    expira: ts('expira').notNull(),
    ip: text('ip'),
    agente: text('agente'),
    /**
     * Desde cuándo esta sesión está en el modo demo (null = lo real). Con el modo demo prendido la API de esta sesión
     * usa la base aparte de la demo (server/demo): sólo esta persona ve los datos de mentira.
     */
    demo: ts('demo'),
  },
  (t) => [index('sesiones_usuario_idx').on(t.usuarioId)],
)

/** Dispositivos de choferes: entran con el código de la jornada y reciben un token propio. */
export const dispositivos = pgTable(
  'dispositivos',
  {
    tokenHash: text('token_hash').primaryKey(),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    creado: creado(),
    ultimo: ts('ultimo'),
    agente: text('agente'),
    nombre: text('nombre'),
    /**
     * Desde cuándo el token ya no vale (la jornada terminó, se canceló o volvió a borrador). Con la jornada
     * terminada sólo sirve para ver cómo quedó y para mandar lo que se hizo antes del cierre de la jornada (la cola
     * sin señal: ver sesionDeChofer en auth.ts). Un teléfono que logística desconecta se borra.
     */
    revocado: ts('revocado'),
    /** Cuánto atrasa (+) o adelanta (−) el reloj del teléfono, en ms: lo dicen sus latidos (hora del servidor − la suya). */
    desfaseMs: integer('desfase_ms'),
    desfaseEn: ts('desfase_en'),
  },
  (t) => [index('dispositivos_jornada_idx').on(t.jornadaId)],
)

/** Parámetros editables (horas pagas, % de la extra, factores de tráfico…). Ver server/parametros.ts. */
export const config = pgTable('config', {
  clave: text('clave').primaryKey(),
  valor: jsonb('valor').notNull(),
  actualizado: ts('actualizado').notNull().defaultNow(),
  por: integer('por').references(() => usuarios.id, { onDelete: 'set null' }),
})

// ───────────────────────────── Maestros ─────────────────────────────

export const depositos = pgTable('depositos', {
  id: serial('id').primaryKey(),
  nombre: text('nombre').notNull(),
  direccion: text('direccion').notNull().default(''),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  principal: boolean('principal').notNull().default(false),
})

export const transportistas = pgTable('transportistas', {
  id: serial('id').primaryKey(),
  /** tms.transportista de Odoo. */
  odooId: integer('odoo_id').unique(),
  /** res.partner del transportista en Odoo. */
  odooPartnerId: integer('odoo_partner_id'),
  nombre: text('nombre').notNull(),
  cuit: text('cuit'),
  telefono: text('telefono'),
  email: text('email'),
  direccion: text('direccion'),
  activo: boolean('activo').notNull().default(true),
  /** Hace repartos para nosotros (tiene vehículos). Los expresos de destino no. */
  reparte: boolean('reparte').notNull().default(false),
  notas: text('notas'),
  /** Campos que se cambiaron a mano en Flota ('telefono', 'reparte'): la sincronización con Odoo no los pisa. */
  manuales: jsonb('manuales').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
})

export const vehiculos = pgTable('vehiculos', {
  id: serial('id').primaryKey(),
  /** tms.transport de Odoo. */
  odooId: integer('odoo_id').unique(),
  transportistaId: integer('transportista_id').references(() => transportistas.id, { onDelete: 'set null' }),
  nombre: text('nombre').notNull(),
  patente: text('patente'),
  patenteSemi: text('patente_semi'),
  tipo: text('tipo'),
  capacidadBultos: integer('capacidad_bultos'),
  capacidadKg: integer('capacidad_kg'),
  habilidades: jsonb('habilidades').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  /** Lo que cuesta el servicio por día (8 h). null = el de la configuración general. */
  costoServicio: doublePrecision('costo_servicio'),
  /** % del servicio que se paga por hora extra. null = el general (10 %). */
  pctHoraExtra: doublePrecision('pct_hora_extra'),
  color: text('color'),
  /** Retiros, Cabify, Mercado Libre…: no rutea, sólo se registra. */
  esRetiro: boolean('es_retiro').notNull().default(false),
  activo: boolean('activo').notNull().default(true),
  /** Campos que se cambiaron a mano en Flota ('activo', 'esRetiro', 'nombre', 'tipo'): la sincronización con Odoo no los pisa. */
  manuales: jsonb('manuales').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
})

export const destinos = pgTable(
  'destinos',
  {
    id: serial('id').primaryKey(),
    /** `odoo:<partner_id>` o `dir:<dirección normalizada>`. */
    clave: text('clave').notNull().unique(),
    odooPartnerId: integer('odoo_partner_id'),
    nombre: text('nombre').notNull(),
    direccion: text('direccion').notNull(),
    localidad: text('localidad'),
    cp: text('cp'),
    provincia: text('provincia'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    /** 'odoo' | 'georef' | 'nominatim' | 'manual' */
    geoFuente: text('geo_fuente'),
    /** Qué tan seguro es el punto: 'exacta' | 'calle' | 'localidad' | 'manual'. */
    geoPrecision: text('geo_precision'),
    /** El geocodificador dudó: que lo mire una persona. */
    geoRevisar: boolean('geo_revisar').notNull().default(false),
    /** Cómo la entendió el geocodificador ("AV INT RABANAL 2886, Comuna 8, …"). */
    geoNormalizada: text('geo_normalizada'),
    /** Por qué hay que revisarla ("la dirección no dice la localidad", "queda fuera del AMBA"…). */
    geoMotivo: text('geo_motivo'),
    zona: text('zona'),
    /** Es el depósito de un expreso (carga para el interior). */
    esExpreso: boolean('es_expreso').notNull().default(false),
    /** El punto cae fuera de la zona de reparto (Configuración): no se rutea y se avisa para revisarlo. */
    fueraDeZona: boolean('fuera_de_zona').notNull().default(false),
    ventanas: jsonb('ventanas').$type<Ventana[]>().notNull().default(sql`'[]'::jsonb`),
    /** Minutos de atención fijados a mano (manda sobre el aprendido). */
    atencionMin: doublePrecision('atencion_min'),
    /** Promedio real medido con el GPS del chofer. */
    atencionAprendidaMin: doublePrecision('atencion_aprendida_min'),
    requiere: jsonb('requiere').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    telefono: text('telefono'),
    notas: text('notas'),
    actualizado: ts('actualizado').notNull().defaultNow(),
  },
  (t) => [index('destinos_partner_idx').on(t.odooPartnerId)],
)

export const geocache = pgTable('geocache', {
  /** Dirección normalizada. */
  clave: text('clave').primaryKey(),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  fuente: text('fuente').notNull(),
  precision: text('precision'),
  respuesta: jsonb('respuesta'),
  creado: creado(),
})

// ───────────────────────────── Pedidos ─────────────────────────────

export type EstadoPedido = 'pendiente' | 'planificado' | 'en_ruta' | 'entregado' | 'no_entregado' | 'anulado'

export const pedidos = pgTable(
  'pedidos',
  {
    id: serial('id').primaryKey(),
    /** tms.stock.picking de Odoo. */
    odooId: integer('odoo_id').unique(),
    nombre: text('nombre').notNull(),
    fechaCarga: ts('fecha_carga'),
    clienteOdooId: integer('cliente_odoo_id'),
    clienteNombre: text('cliente_nombre').notNull().default(''),
    destinoId: integer('destino_id').references(() => destinos.id, { onDelete: 'set null' }),
    bultos: doublePrecision('bultos').notNull().default(0),
    kg: doublePrecision('kg'),
    lineas: integer('lineas').notNull().default(0),
    /** Expreso que lo lleva al interior (tms.transportista del remito), si va por expreso. */
    expreso: text('expreso'),
    expresoOdooId: integer('expreso_odoo_id'),
    /** Quién lo lleva, según el transportista del remito (shared/alcance.ts): sólo algunos entran al mapa. */
    tipoEntrega: text('tipo_entrega').$type<TipoEntrega>().notNull().default('sin_transportista'),
    venta: text('venta'),
    codigoWms: text('codigo_wms'),
    importe: doublePrecision('importe'),
    /** estado_despacho de Odoo. */
    estadoOdoo: text('estado_odoo'),
    /** estado_digip de Odoo (el WMS de hoy). */
    estadoWms: text('estado_wms'),
    estado: text('estado').$type<EstadoPedido>().notNull().default('pendiente'),
    prioridad: integer('prioridad').notNull().default(1),
    observaciones: text('observaciones'),
    /** Parada en la que va (null = sin planificar). */
    paradaId: integer('parada_id').references(() => paradas.id, { onDelete: 'set null' }),
    /** Hoja de ruta de Odoo en la que ya está (planificado afuera del TMS). */
    odooHojaRutaId: integer('odoo_hoja_ruta_id'),
    /** El WMS avisó que está preparado y listo para despachar (POST /api/integraciones/wms/listos). */
    listoDespacho: ts('listo_despacho'),
    /** Bultos que preparó el WMS (pueden diferir de los del remito). */
    bultosPreparados: doublePrecision('bultos_preparados'),
    creado: creado(),
    actualizado: ts('actualizado').notNull().defaultNow(),
  },
  (t) => [index('pedidos_estado_idx').on(t.estado), index('pedidos_destino_idx').on(t.destinoId), index('pedidos_parada_idx').on(t.paradaId)],
)

// ───────────────────────────── Planificación ─────────────────────────────

export type EstadoPlan = 'borrador' | 'confirmado' | 'en_curso' | 'cerrado'
export type EstadoJornada = 'borrador' | 'confirmada' | 'en_curso' | 'terminada' | 'cancelada'

export const planes = pgTable('planes', {
  id: serial('id').primaryKey(),
  fecha: date('fecha', { mode: 'string' }).notNull().unique(),
  depositoId: integer('deposito_id').references(() => depositos.id, { onDelete: 'set null' }),
  estado: text('estado').$type<EstadoPlan>().notNull().default('borrador'),
  /** Último resultado del optimizador (resumen: costo, sin asignar, ms). */
  ultimaOptimizacion: jsonb('ultima_optimizacion'),
  creadoPor: integer('creado_por').references(() => usuarios.id, { onDelete: 'set null' }),
  creado: creado(),
  confirmadoPor: integer('confirmado_por').references(() => usuarios.id, { onDelete: 'set null' }),
  confirmado: ts('confirmado'),
  /** Versión para escrituras concurrentes (dos analistas en el mismo plan). */
  version: integer('version').notNull().default(1),
})

/** Un vehículo citado en un plan (en Odoo, una citación). */
export const jornadas = pgTable(
  'jornadas',
  {
    id: serial('id').primaryKey(),
    planId: integer('plan_id')
      .notNull()
      .references(() => planes.id, { onDelete: 'cascade' }),
    vehiculoId: integer('vehiculo_id')
      .notNull()
      .references(() => vehiculos.id, { onDelete: 'restrict' }),
    odooCitacionId: integer('odoo_citacion_id'),
    color: text('color').notNull(),
    inicioMin: integer('inicio_min').notNull().default(420),
    cargaMin: integer('carga_min').notNull().default(30),
    cargaMinPorBulto: doublePrecision('carga_min_por_bulto').notNull().default(0),
    pagasMin: integer('pagas_min').notNull().default(480),
    extraMaxMin: integer('extra_max_min').notNull().default(0),
    vueltasMax: integer('vueltas_max').notNull().default(2),
    finModo: text('fin_modo').$type<FinModo>().notNull().default('ultima_entrega'),
    capacidadBultos: integer('capacidad_bultos'),
    capacidadKg: integer('capacidad_kg'),
    costoServicio: doublePrecision('costo_servicio').notNull().default(0),
    costoHoraExtra: doublePrecision('costo_hora_extra').notNull().default(0),
    redondeo: jsonb('redondeo').$type<RedondeoExtra>().notNull(),
    costoRegresoOperario: doublePrecision('costo_regreso_operario').notNull().default(0),
    costoKm: doublePrecision('costo_km').notNull().default(0),
    habilidades: jsonb('habilidades').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    estado: text('estado').$type<EstadoJornada>().notNull().default('borrador'),
    /** Código de 6 dígitos con el que entra el chofer (único entre las jornadas vivas). */
    codigo: text('codigo'),
    choferNombre: text('chofer_nombre'),
    choferTelefono: text('chofer_telefono'),
    acompanantes: integer('acompanantes').notNull().default(0),
    /** Cómo quedó según el plan (lo calcula evaluarJornada). */
    plan: jsonb('plan').$type<JornadaPlan>(),
    /** Geometría de cada vuelta para el mapa: [[lng, lat], …] por vuelta. */
    geometria: jsonb('geometria').$type<[number, number][][]>(),
    /** Con qué puntos (depósito y paradas) se dibujó cada vuelta de la geometría: si un pin se movió, ese dibujo ya no sirve. */
    geometriaPuntos: jsonb('geometria_puntos').$type<string[]>(),
    inicioReal: ts('inicio_real'),
    finReal: ts('fin_real'),
    /** Lo que pasó de verdad (tiempo pago, extra con el redondeo, entregas): lo recalcula la app del chofer. */
    real: jsonb('real').$type<JornadaReal>(),
    /** Seguimiento en vivo (estado actual, km, ETA, tiempos automáticos): lo recalcula el servidor con cada posición. */
    seguimiento: jsonb('seguimiento').$type<ResumenSeguimiento>(),
    /** Lo que se pagó de verdad (lo cierra el analista o viene de la citación de Odoo). */
    costoRealServicio: doublePrecision('costo_real_servicio'),
    costoRealExtra: doublePrecision('costo_real_extra'),
    peajes: doublePrecision('peajes').notNull().default(0),
    notas: text('notas'),
    /**
     * Lo que el analista cargó a mano en Costos ('costoRealServicio', 'costoRealExtra', 'peajes',
     * 'fin', 'notas'): la importación de Odoo no lo pisa. Lo demás refleja lo que dice la citación.
     */
    manuales: jsonb('manuales').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** 'tms' = planificada acá; 'odoo' = citación histórica importada de Odoo (sólo para costos). */
    origen: text('origen').$type<'tms' | 'odoo'>().notNull().default('tms'),
    /** Lo que dijo Odoo de la citación (horas, importes, área) y lo raro que encontramos al importarla. */
    odoo: jsonb('odoo').$type<DatosCitacionOdoo>(),
    creado: creado(),
  },
  (t) => [
    index('jornadas_plan_idx').on(t.planId),
    // Un vehículo, una jornada por día… en el TMS. En Odoo hay días con el mismo vehículo citado dos
    // veces (dos pagos): las citaciones importadas no entran en esta regla.
    uniqueIndex('jornadas_plan_vehiculo_idx').on(t.planId, t.vehiculoId).where(sql`${t.origen} = 'tms'`),
    uniqueIndex('jornadas_codigo_idx').on(t.codigo),
    index('jornadas_odoo_citacion_idx').on(t.odooCitacionId),
  ],
)

/**
 * Hojas de ruta de Odoo (tms.roadmap) de las citaciones importadas: copia de lectura para medir
 * (qué remitos y cuántos bultos llevó cada camión). Las del TMS se escriben en Odoo y vuelven por acá.
 */
export const odooHojasRuta = pgTable(
  'odoo_hojas_ruta',
  {
    id: serial('id').primaryKey(),
    odooId: integer('odoo_id').notNull().unique(),
    jornadaId: integer('jornada_id').references(() => jornadas.id, { onDelete: 'cascade' }),
    odooCitacionId: integer('odoo_citacion_id'),
    nombre: text('nombre').notNull(),
    fecha: date('fecha', { mode: 'string' }),
    area: text('area'),
    estado: text('estado'),
    /** Ayudantes (acompañantes del chofer). */
    ayudantes: integer('ayudantes').notNull().default(0),
    observaciones: text('observaciones'),
  },
  (t) => [index('odoo_hojas_ruta_jornada_idx').on(t.jornadaId)],
)

/** Renglones de las hojas de ruta (tms.roadmap.line): una entrega (o un retiro) con sus bultos y su vuelta. */
export const odooHojasRutaLineas = pgTable(
  'odoo_hojas_ruta_lineas',
  {
    id: serial('id').primaryKey(),
    odooId: integer('odoo_id').notNull().unique(),
    hojaRutaId: integer('hoja_ruta_id')
      .notNull()
      .references(() => odooHojasRuta.id, { onDelete: 'cascade' }),
    /** in_ruta: 1 = primera vuelta, 2 = volvió a cargar y salió de nuevo… */
    vuelta: integer('vuelta').notNull().default(1),
    /** tms.stock.picking (el remito), si está vinculado. */
    remitoOdooId: integer('remito_odoo_id'),
    partnerOdooId: integer('partner_odoo_id'),
    direccion: text('direccion'),
    /** delivery | pickup (retiro: mercadería que vuelve) | samples */
    tipo: text('tipo').notNull().default('delivery'),
    bultosDemandados: doublePrecision('bultos_demandados').notNull().default(0),
    bultosPickeados: doublePrecision('bultos_pickeados').notNull().default(0),
    cancelada: boolean('cancelada').notNull().default(false),
  },
  (t) => [index('odoo_hojas_ruta_lineas_hoja_idx').on(t.hojaRutaId), index('odoo_hojas_ruta_lineas_remito_idx').on(t.remitoOdooId)],
)

export type EstadoParada = 'pendiente' | 'en_camino' | 'en_destino' | 'entregada' | 'parcial' | 'no_entregada'

export const paradas = pgTable(
  'paradas',
  {
    id: serial('id').primaryKey(),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    destinoId: integer('destino_id')
      .notNull()
      .references(() => destinos.id, { onDelete: 'restrict' }),
    vuelta: integer('vuelta').notNull().default(1),
    orden: integer('orden').notNull(),
    /** El analista la fijó a esta jornada: el sugerido no la mueve. */
    fija: boolean('fija').notNull().default(false),
    /** Además fijó el orden. */
    ordenFijo: boolean('orden_fijo').notNull().default(false),
    etaLlegada: integer('eta_llegada'),
    etaSalida: integer('eta_salida'),
    estado: text('estado').$type<EstadoParada>().notNull().default('pendiente'),
    llegadaReal: ts('llegada_real'),
    salidaReal: ts('salida_real'),
    latReal: doublePrecision('lat_real'),
    lngReal: doublePrecision('lng_real'),
    receptor: text('receptor'),
    motivo: text('motivo'),
    nota: text('nota'),
    /**
     * La foto del remito firmado de antes (una sola, relativa a ARCHIVOS_DIR). Las de ahora (varias por entrega) van
     * en `fotos_paradas`; ésta se sigue mostrando con ellas.
     */
    foto: text('foto'),
    /** Cuántas fotos del remito anunció el teléfono (las que van llegando están en `fotos_paradas`). */
    fotosEsperadas: integer('fotos_esperadas').notNull().default(0),
    /** Se entregó sin la foto del remito: el motivo ("No me firmaron el remito"…). Null si tiene foto o no se entregó. */
    sinFoto: jsonb('sin_foto').$type<SinFotoRemito>(),
    bultosEntregados: doublePrecision('bultos_entregados'),
    /** Llegada y salida detectadas por el GPS (geocerca), aparte de las de los botones. */
    llegadaAuto: ts('llegada_auto'),
    salidaAuto: ts('salida_auto'),
  },
  (t) => [index('paradas_jornada_idx').on(t.jornadaId, t.vuelta, t.orden)],
)

/**
 * Las fotos de cada parada: los remitos firmados de la entrega (una por remito, o varios en una) y la del lugar cuando
 * no se pudo entregar. Cada una viene con la marca del chofer que la trajo (`opId`) y su lugar (`orden`): si llega dos
 * veces (la cola sin señal reintenta) queda una sola. El archivo vive en ARCHIVOS_DIR/fotos/<jornada>/.
 */
export const fotosParadas = pgTable(
  'fotos_paradas',
  {
    id: serial('id').primaryKey(),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    /** Si la parada sale del plan, la foto queda (es la prueba de una entrega): sin parada. */
    paradaId: integer('parada_id').references(() => paradas.id, { onDelete: 'set null' }),
    /** La marca del chofer (operaciones_chofer.id) con la que vino: la entrega o el "no pude". */
    opId: text('op_id').notNull(),
    /** Su lugar entre las fotos de esa marca (0, 1, 2…). */
    orden: integer('orden').notNull(),
    tipo: text('tipo').$type<TipoFoto>().notNull(),
    /** Relativo a ARCHIVOS_DIR ("fotos/12/parada-34-<op>-0.jpg"). */
    archivo: text('archivo').notNull(),
    /** La miniatura que hizo el teléfono (las apps viejas no la mandan). */
    miniatura: text('miniatura'),
    bytes: integer('bytes').notNull(),
    /** La hora (del teléfono) de la marca: cuándo se sacó, más o menos. */
    ts: ts('ts').notNull(),
    recibido: ts('recibido').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('fotos_paradas_op_orden_idx').on(t.opId, t.orden), index('fotos_paradas_parada_idx').on(t.paradaId), index('fotos_paradas_jornada_idx').on(t.jornadaId)],
)

// ───────────────────────────── Ejecución ─────────────────────────────

export const posiciones = pgTable(
  'posiciones',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    ts: ts('ts').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    precision: doublePrecision('precision'),
    velocidad: doublePrecision('velocidad'),
    rumbo: doublePrecision('rumbo'),
    bateria: doublePrecision('bateria'),
    /** Cuándo llegó al servidor (si es mucho después de ts, el teléfono estaba sin señal). */
    recibido: ts('recibido').notNull().defaultNow(),
    /**
     * De qué celular vino (el comienzo del hash de su token; '' = de antes de guardarlo) o de qué rastreador GPS
     * ('gps:<id>', shared/rastreo.ts). Si mandan dos (uno olvidado en el depósito, o el viejo y el nuevo), el seguimiento
     * usa una sola traza; con rastreador, la del rastreador, y el teléfono cubre sus huecos.
     */
    dispositivo: text('dispositivo').notNull().default(''),
  },
  // Única: el mismo punto mandado dos veces por el mismo celular (reintentos sin señal, la app y el
  // servicio nativo) entra una sola vez; el de otro celular en el mismo segundo, también. La otra (no
  // única) es para leer por jornada y hora sin el celular: la última posición, la última hora, el
  // recorrido del día.
  (t) => [uniqueIndex('posiciones_jornada_disp_ts_idx').on(t.jornadaId, t.dispositivo, t.ts), index('posiciones_jornada_ts_idx').on(t.jornadaId, t.ts)],
)

export type TipoGasto = 'peaje' | 'combustible' | 'uber' | 'estacionamiento' | 'otro'

export const gastos = pgTable(
  'gastos',
  {
    id: serial('id').primaryKey(),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    tipo: text('tipo').$type<TipoGasto>().notNull(),
    importe: doublePrecision('importe').notNull(),
    nota: text('nota'),
    comprobante: text('comprobante'),
    creado: creado(),
    porUsuario: integer('por_usuario').references(() => usuarios.id, { onDelete: 'set null' }),
    /** Lo cargó el chofer desde la app. */
    porChofer: boolean('por_chofer').notNull().default(false),
  },
  (t) => [index('gastos_jornada_idx').on(t.jornadaId)],
)

/**
 * Lo que mandó la app del chofer, con el id que generó el dispositivo: si llega dos veces (reintentos,
 * cola sin señal) se aplica una sola vez y se responde lo mismo. `ts` es la hora del dispositivo.
 */
export const operacionesChofer = pgTable(
  'operaciones_chofer',
  {
    id: text('id').primaryKey(),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    tipo: text('tipo').notNull(),
    paradaId: integer('parada_id'),
    ts: ts('ts').notNull(),
    recibido: ts('recibido').notNull().defaultNow(),
    datos: jsonb('datos'),
    resultado: jsonb('resultado'),
  },
  (t) => [index('operaciones_chofer_jornada_idx').on(t.jornadaId, t.ts)],
)

/**
 * Lo que hay que escribir en Odoo de lo que marcó el chofer (la entrega de una parada, el cierre de la jornada).
 * Se anota en la misma transacción que la marca y se escribe en orden, de a una, con reintentos: si Odoo está caído
 * no se pierde, y dos marcas seguidas de la misma parada no se pisan. Cada escritura manda el estado de ESE momento.
 */
export const escriturasOdoo = pgTable(
  'escrituras_odoo',
  {
    id: serial('id').primaryKey(),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    /** 'parada' (delivery_state de sus remitos) | 'cierre' (hora de llegada, extra y peajes de la citación). */
    tipo: text('tipo').$type<'parada' | 'cierre'>().notNull(),
    paradaId: integer('parada_id'),
    creado: creado(),
    intentos: integer('intentos').notNull().default(0),
    /** Cuándo se puede volver a intentar. */
    proximo: ts('proximo').notNull().defaultNow(),
    error: text('error'),
    /** Escrita (o descartada: ver `error`). Null = pendiente. */
    hecho: ts('hecho'),
  },
  (t) => [index('escrituras_odoo_pendientes_idx').on(t.hecho, t.id)],
)

/**
 * Latidos del teléfono del chofer (cada ~60 s aunque esté quieto): batería, red, GPS prendido y app
 * en primer plano. Con esto En vivo distingue "sin señal" de "GPS apagado" de "app cerrada".
 */
export const latidos = pgTable(
  'latidos',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    ts: ts('ts').notNull(),
    recibido: ts('recibido').notNull().defaultNow(),
    bateria: doublePrecision('bateria'),
    cargando: boolean('cargando'),
    /** 'wifi' | '4g' | '3g' | '2g' | 'celular' | 'ninguna' | … */
    red: text('red'),
    gps: boolean('gps'),
    primerPlano: boolean('primer_plano'),
    /** 'android' | 'web' */
    app: text('app'),
    version: text('version'),
    /** De qué celular vino (como en posiciones). */
    dispositivo: text('dispositivo').notNull().default(''),
  },
  (t) => [index('latidos_jornada_ts_idx').on(t.jornadaId, t.ts)],
)

// ───────────────────────────── Rastreadores GPS ─────────────────────────────

/**
 * Rastreadores GPS portátiles de Sebigus (Teltonika TMT250, Queclink GL320MG…): se entregan en el depósito al cargar y
 * vuelven al final del día. Mandan a Traccar, que reenvía cada posición al TMS (/api/rastreo/traccar), o directo por
 * OsmAnd (/api/rastreo/osmand). Lo último que mandó queda acá, tenga jornada o no (ver server/rastreo).
 */
export const rastreadores = pgTable('rastreadores', {
  id: serial('id').primaryKey(),
  /** Con qué se identifica el equipo: el IMEI (el "uniqueId" de Traccar, el "id" de OsmAnd). */
  identificador: text('identificador').notNull().unique(),
  /** Cómo le dice logística ("GPS 1"): va en la hoja de ruta y en En vivo. */
  nombre: text('nombre').notNull().unique(),
  modelo: text('modelo'),
  activo: boolean('activo').notNull().default(true),
  nota: text('nota'),
  /** Su última posición (la hora es la del GPS). */
  ultimaTs: ts('ultima_ts'),
  ultimaLat: doublePrecision('ultima_lat'),
  ultimaLng: doublePrecision('ultima_lng'),
  /** m/s */
  ultimaVelocidad: doublePrecision('ultima_velocidad'),
  ultimoRumbo: doublePrecision('ultimo_rumbo'),
  ultimaPrecision: doublePrecision('ultima_precision'),
  /** Batería en % (la del mensaje más nuevo que la dijo). */
  bateria: doublePrecision('bateria'),
  cargando: boolean('cargando'),
  /** La última vez que se supo algo del equipo, aunque sea sin posición (bajo techo): hora del servidor. */
  ultimaSenal: ts('ultima_senal'),
  /** Por dónde mandó lo último ('traccar' u 'osmand') y el protocolo del equipo en Traccar ("traccar · teltonika"). */
  ultimoProtocolo: text('ultimo_protocolo'),
  creado: creado(),
})

/**
 * Qué rastreador lleva cada jornada y desde/hasta cuándo (el registro queda). Un rastreador está en una sola jornada a
 * la vez y una jornada lleva uno solo a la vez (índices únicos sobre las vigentes); al terminar la jornada se libera
 * solo. Una posición del rastreador va a la jornada cuya asignación la contiene (desde ≤ hora < hasta).
 */
export const rastreadorAsignaciones = pgTable(
  'rastreador_asignaciones',
  {
    id: serial('id').primaryKey(),
    rastreadorId: integer('rastreador_id')
      .notNull()
      .references(() => rastreadores.id, { onDelete: 'cascade' }),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    desde: ts('desde').notNull(),
    /** null = la sigue llevando. */
    hasta: ts('hasta'),
    /** Por qué terminó (shared/rastreo.ts, MotivoFinAsignacion). */
    motivoFin: text('motivo_fin'),
    porUsuario: integer('por_usuario').references(() => usuarios.id, { onDelete: 'set null' }),
    creado: creado(),
  },
  (t) => [
    uniqueIndex('rastreador_asignaciones_rastreador_vigente_idx').on(t.rastreadorId).where(sql`${t.hasta} is null`),
    uniqueIndex('rastreador_asignaciones_jornada_vigente_idx').on(t.jornadaId).where(sql`${t.hasta} is null`),
    index('rastreador_asignaciones_rastreador_idx').on(t.rastreadorId, t.desde),
    index('rastreador_asignaciones_jornada_idx').on(t.jornadaId),
  ],
)

/**
 * Hitos del seguimiento: lo que detecta el servidor solo con el GPS (llegada al depósito y
 * puntualidad, carga, salida y regreso de cada vuelta, llegada y salida de cada parada, paradas no
 * planificadas, desvíos, exceso de velocidad, huecos sin señal o con el GPS apagado, entregas fuera
 * de secuencia, tramos plan contra real). La `clave` es estable: se recalcula sin duplicar.
 */
export const hitos = pgTable(
  'hitos',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    jornadaId: integer('jornada_id')
      .notNull()
      .references(() => jornadas.id, { onDelete: 'cascade' }),
    clave: text('clave').notNull(),
    tipo: text('tipo').notNull(),
    ts: ts('ts').notNull(),
    hasta: ts('hasta'),
    paradaId: integer('parada_id'),
    vuelta: integer('vuelta'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    /** 'auto' (GPS) | 'boton' (lo tocó el chofer). */
    origen: text('origen').notNull().default('auto'),
    datos: jsonb('datos'),
    actualizado: ts('actualizado').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('hitos_jornada_clave_idx').on(t.jornadaId, t.clave), index('hitos_tipo_ts_idx').on(t.tipo, t.ts)],
)

/** Bitácora de todo lo que pasa (quién, qué, cuándo). */
export const eventos = pgTable(
  'eventos',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    ts: ts('ts').notNull().defaultNow(),
    usuarioId: integer('usuario_id').references(() => usuarios.id, { onDelete: 'set null' }),
    jornadaId: integer('jornada_id').references(() => jornadas.id, { onDelete: 'set null' }),
    tipo: text('tipo').notNull(),
    entidad: text('entidad'),
    entidadId: text('entidad_id'),
    datos: jsonb('datos'),
  },
  (t) => [index('eventos_ts_idx').on(t.ts), index('eventos_jornada_idx').on(t.jornadaId)],
)

/** Estado de cada sincronización con Odoo. */
export const sincronizaciones = pgTable('sincronizaciones', {
  id: serial('id').primaryKey(),
  inicio: ts('inicio').notNull().defaultNow(),
  fin: ts('fin'),
  origen: text('origen').notNull(),
  ok: boolean('ok'),
  resumen: jsonb('resumen'),
  error: text('error'),
})
