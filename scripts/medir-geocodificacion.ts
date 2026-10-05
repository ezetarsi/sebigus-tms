/**
 * Mide qué tan bien geocodifica el TMS: todas las `direccion_entrega` distintas de la foto de Odoo
 * pasan por el geocodificador (Georef → Nominatim, sin caché previo) y se clasifican en
 *   exacta (altura encontrada, sin dudas) · calle (sólo la calle) · dudosa (que la mire una persona)
 *   · no encontrada.
 *
 *   npx tsx scripts/medir-geocodificacion.ts [foto.json] [--salida resultado.json] [--sin-nominatim]
 *
 * Pega contra Georef (API pública del Estado) y, si hace falta, Nominatim (1 consulta por segundo):
 * tarda unos minutos. No toca ninguna base: usa una PGlite en memoria.
 */
import fs from 'node:fs'
import { openDatabase } from '../server/db/client'
import { GeocodificadorEncadenado, normalizarClave } from '../server/geo/geocodificador'
import type { ResultadoGeo } from '../server/geo/tipos'
import { consoleLogger } from '../server/log'

type Foto = { pickings: { direccion_entrega: string | null }[] }

const args = process.argv.slice(2)
const archivo = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--salida') ?? process.env.ODOO_SNAPSHOT ?? 'data/snapshot-odoo.json'
const iSalida = args.indexOf('--salida')
const salida = iSalida >= 0 ? args[iSalida + 1] : null
const orden = args.includes('--sin-nominatim') ? ['georef'] : ['georef', 'nominatim']

const foto = JSON.parse(fs.readFileSync(archivo, 'utf8')) as Foto
const porClave = new Map<string, { texto: string; remitos: number }>()
for (const p of foto.pickings) {
  const t = (p.direccion_entrega ?? '').replace(/\s+/g, ' ').trim()
  if (!t) continue
  const k = normalizarClave(t)
  const ya = porClave.get(k)
  if (ya) ya.remitos++
  else porClave.set(k, { texto: t, remitos: 1 })
}

const database = await openDatabase({ pgliteDir: null })
const geo = new GeocodificadorEncadenado(database.db, { ...consoleLogger, info: () => {} }, { orden })

type Clase = 'exacta' | 'calle' | 'dudosa' | 'no_encontrada'
const clasificar = (r: ResultadoGeo | null): Clase => (!r ? 'no_encontrada' : r.dudosa ? 'dudosa' : r.precision === 'exacta' ? 'exacta' : 'calle')

const filas: { texto: string; remitos: number; clase: Clase; r: ResultadoGeo | null }[] = []
const t0 = Date.now()
let i = 0
for (const { texto, remitos } of porClave.values()) {
  i++
  let r: ResultadoGeo | null = null
  try {
    r = await geo.geocodificar({ texto })
  } catch (err) {
    console.error(`✖ ${texto}: ${(err as Error).message}`)
  }
  filas.push({ texto, remitos, clase: clasificar(r), r })
  if (i % 20 === 0) console.error(`  … ${i}/${porClave.size} (${Math.round((Date.now() - t0) / 1000)} s)`)
}
await database.close()

const clases: Clase[] = ['exacta', 'calle', 'dudosa', 'no_encontrada']
const totalRemitos = filas.reduce((s, f) => s + f.remitos, 0)
const pct = (n: number, d: number) => `${((100 * n) / d).toFixed(1)} %`
console.log(`\nDirecciones distintas: ${filas.length} (${totalRemitos} remitos) · ${Math.round((Date.now() - t0) / 1000)} s · proveedores: ${orden.join(' → ')}\n`)
console.log('clase           direcciones        remitos')
for (const c of clases) {
  const d = filas.filter((f) => f.clase === c)
  const rem = d.reduce((s, f) => s + f.remitos, 0)
  console.log(`${c.padEnd(15)} ${String(d.length).padStart(4)} ${pct(d.length, filas.length).padStart(8)}   ${String(rem).padStart(4)} ${pct(rem, totalRemitos).padStart(8)}`)
}
const fuera = filas.filter((f) => f.r && !(f.r.lat > -35.4 && f.r.lat < -34.2 && f.r.lng > -59.3 && f.r.lng < -57.8))
console.log(`\nFuera de AMBA (legítimas o no): ${fuera.length}`)
console.log('\nLas que no son exactas:')
for (const f of filas.filter((x) => x.clase !== 'exacta').sort((a, b) => a.clase.localeCompare(b.clase))) {
  console.log(`  ${f.clase.padEnd(13)} ${f.texto}  →  ${f.r ? `${f.r.normalizada ?? ''} [${f.r.fuente}${f.r.motivo ? `: ${f.r.motivo}` : ''}]` : '—'}`)
}
if (salida) fs.writeFileSync(salida, JSON.stringify(filas, null, 1))
