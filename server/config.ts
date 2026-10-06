/**
 * Configuración desde el entorno (y .env). Todo tiene un valor por defecto que sirve para
 * desarrollar en la PC sin tocar nada.
 */
import path from 'node:path'

export type OdooModo = 'apagado' | 'snapshot' | 'jsonrpc'

export type Config = {
  isProduction: boolean
  host: string
  port: number
  dataDir: string
  archivosDir: string
  staticDir: string
  databaseUrl?: string
  /** Origen público (https://tms.sebigus.com.ar) para armar enlaces y el QR del chofer. */
  publicUrl: string
  cookieSecure: boolean
  odoo: {
    modo: OdooModo
    url?: string
    db?: string
    usuario?: string
    clave?: string
    /** Escribe citaciones, hojas de ruta y entregas en Odoo. Apagado por defecto. */
    escritura: boolean
    /**
     * Cuántas hojas de ruta por citación: 'jornada' (una sola, con la vuelta en el `in_ruta` de cada
     * renglón: es como se trabaja hoy en Producción) o 'vuelta' (una hoja por vuelta).
     */
    hojaPor: 'jornada' | 'vuelta'
    snapshot: string
    /** Cada cuántos minutos se lee Odoo (0 = sólo a mano). */
    cadaMin: number
  }
  osrm: {
    /** OSRM propio (http://127.0.0.1:5000). */
    url?: string
    /** Permite el OSRM público de demostración (sólo desarrollo; tiene límites de uso). */
    demo: boolean
  }
  geocoder: {
    /** Orden de los proveedores: georef, nominatim. */
    orden: string[]
    nominatimEmail?: string
  }
  /** Clave para integraciones (WMS, Odoo → TMS). Header X-API-Key. */
  apiKey?: string
  /**
   * Rastreadores GPS (server/rastreo). `clave`: la que manda Traccar al reenviar las posiciones (header
   * `Authorization: Bearer …` o `X-Clave-Rastreo`). `claveOsmand`: la de los equipos que mandan directo por OsmAnd
   * (Traccar Client: va en la URL, `?clave=…`); si no se da, la misma. Sin clave, el ingreso de posiciones está apagado.
   */
  rastreo: { clave?: string; claveOsmand?: string }
}

function bool(v: string | undefined, def: boolean): boolean {
  if (v == null || v.trim() === '') return def
  return ['1', 'true', 'si', 'sí', 'yes', 'on'].includes(v.trim().toLowerCase())
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const isProduction = env.NODE_ENV === 'production'
  const dataDir = path.resolve(env.DATA_DIR ?? path.join('data', 'local'))
  const port = Number(isProduction ? (env.PORT ?? 8099) : (env.API_PORT ?? 8799))
  const odooModo = (env.ODOO_MODO ?? (env.ODOO_URL ? 'jsonrpc' : 'snapshot')) as OdooModo
  return {
    isProduction,
    host: env.HOST ?? (isProduction ? '127.0.0.1' : '0.0.0.0'),
    port,
    dataDir,
    archivosDir: path.resolve(env.ARCHIVOS_DIR ?? path.join(dataDir, 'archivos')),
    staticDir: path.resolve(env.STATIC_DIR ?? 'dist'),
    databaseUrl: env.DATABASE_URL?.trim() || undefined,
    publicUrl: (env.PUBLIC_URL ?? (isProduction ? 'https://tms.sebigus.com.ar' : `http://localhost:${env.WEB_PORT ?? 5190}`)).replace(/\/$/, ''),
    cookieSecure: bool(env.COOKIE_SECURE, isProduction),
    odoo: {
      modo: ['apagado', 'snapshot', 'jsonrpc'].includes(odooModo) ? odooModo : 'snapshot',
      url: env.ODOO_URL?.replace(/\/$/, ''),
      db: env.ODOO_DB,
      usuario: env.ODOO_USUARIO,
      clave: env.ODOO_CLAVE,
      escritura: bool(env.ODOO_ESCRITURA, false),
      hojaPor: env.ODOO_HOJA_POR?.trim().toLowerCase() === 'vuelta' ? 'vuelta' : 'jornada',
      snapshot: path.resolve(env.ODOO_SNAPSHOT ?? path.join('data', 'snapshot-odoo.json')),
      cadaMin: Number(env.ODOO_CADA_MIN ?? (isProduction ? 5 : 0)),
    },
    osrm: {
      url: env.OSRM_URL?.replace(/\/$/, '') || undefined,
      demo: bool(env.OSRM_DEMO, !isProduction),
    },
    geocoder: {
      orden: (env.GEOCODER ?? 'georef,nominatim')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      nominatimEmail: env.NOMINATIM_EMAIL,
    },
    apiKey: env.TMS_API_KEY?.trim() || undefined,
    rastreo: {
      clave: env.RASTREO_CLAVE?.trim() || undefined,
      claveOsmand: env.RASTREO_CLAVE_OSMAND?.trim() || undefined,
    },
  }
}

export function configWarnings(c: Config): string[] {
  const w: string[] = []
  if (c.odoo.modo === 'jsonrpc' && (!c.odoo.url || !c.odoo.db || !c.odoo.usuario || !c.odoo.clave)) {
    w.push('ODOO_MODO=jsonrpc pero faltan ODOO_URL / ODOO_DB / ODOO_USUARIO / ODOO_CLAVE: no se va a poder leer Odoo.')
  }
  if (c.odoo.escritura) w.push('ODOO_ESCRITURA=1: el TMS ESCRIBE en Odoo (citaciones, hojas de ruta y entregas).')
  if (c.isProduction && !c.osrm.url) w.push('Sin OSRM_URL: los tiempos de viaje se estiman por distancia (menos precisos).')
  if (c.isProduction && c.osrm.demo) w.push('OSRM_DEMO=1 en producción: el servidor público de demostración no es para uso real.')
  for (const [nombre, valor] of [
    ['RASTREO_CLAVE', c.rastreo.clave],
    ['RASTREO_CLAVE_OSMAND', c.rastreo.claveOsmand],
  ] as const) {
    if (valor && valor.length < 24) w.push(`${nombre} es muy corta (${valor.length} caracteres): generala con "openssl rand -hex 32".`)
  }
  if (c.rastreo.claveOsmand && !c.rastreo.clave) w.push('RASTREO_CLAVE_OSMAND sin RASTREO_CLAVE: los equipos por OsmAnd entran, pero Traccar no puede reenviar posiciones.')
  return w
}
