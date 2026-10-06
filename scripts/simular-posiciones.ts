/**
 * Simula camiones recorriendo su ruta EN TIEMPO REAL, como lo haría el teléfono: entra con el código
 * de cada jornada, toma un punto cada `--cada` segundos (con la hora de ahora) y lo manda al toque,
 * más un latido cada 60 s. Con --entregar además marca Entregué (a veces No pude) en cada parada y
 * Terminé al final; la llegada y la salida las detecta el servidor solo, por GPS.
 *
 *   npx tsx scripts/simular-posiciones.ts --codigos 259250,386476,646754 [--api http://127.0.0.1:8802]
 *       [--cada 4] [--velocidad 2] [--pausa 90] [--entregar]
 *       [--escenario 259250:parar,386476:desvio,646754:corte]
 *
 *   --cada        segundos entre puntos (tiempo real)
 *   --velocidad   cuántas veces más rápido que un camión a 30 km/h (2 = 60 km/h)
 *   --pausa       segundos quieto en cada parada (más de 60 para que el GPS cuente la llegada; sin
 *                 --entregar, más de 180 para que cuente como visita: lo más corto es el tránsito)
 *   --escenario   código:qué, para ver las alertas: parar (parada no planificada de 4 min),
 *                 desvio (se va 1,5 km de la ruta 3 min), corte (3 min sin señal: junta los puntos y
 *                 los manda todos juntos), rapido (30 s a 110 km/h), gps (apaga el GPS 3 min)
 */
import type { MiJornada } from '../shared/chofer'
import { metrosEntre } from '../shared/chofer'

const args = process.argv.slice(2)
const opcion = (n: string, def?: string) => {
  const i = args.indexOf(`--${n}`)
  return i >= 0 ? args[i + 1] : def
}
const API = (opcion('api', 'http://127.0.0.1:8802') ?? '').replace(/\/$/, '')
const codigos = (opcion('codigos') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
const cada = Number(opcion('cada', '4'))
const velocidad = Number(opcion('velocidad', '2'))
const pausa = Number(opcion('pausa', '90'))
const entregar = args.includes('--entregar')
const escenarios = new Map(
  (opcion('escenario') ?? '')
    .split(',')
    .filter(Boolean)
    .map((x) => x.split(':') as [string, string]),
)
if (!codigos.length) {
  console.error('Uso: npx tsx scripts/simular-posiciones.ts --codigos 123456,654321 [--entregar] [--escenario 123456:parar]')
  process.exit(1)
}

const dormir = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
const idOp = () => crypto.randomUUID()

async function pedir<T>(ruta: string, token: string | null, cuerpo?: unknown): Promise<T> {
  const r = await fetch(API + ruta, {
    method: cuerpo === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Chofer ${token}` } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  })
  const t = await r.text()
  if (!r.ok) throw new Error(`${ruta}: ${r.status} ${t}`)
  return JSON.parse(t) as T
}

type Punto = { lat: number; lng: number }

function rumbo(a: Punto, b: Punto): number {
  const rad = Math.PI / 180
  const y = Math.sin((b.lng - a.lng) * rad) * Math.cos(b.lat * rad)
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lng - a.lng) * rad)
  return (Math.atan2(y, x) / rad + 360) % 360
}

async function simular(codigo: string) {
  const { token } = await pedir<{ token: string }>('/api/chofer/ingresar', null, { codigo, nombre: `Simulador ${codigo.slice(-2)}` })
  const j = await pedir<MiJornada>('/api/chofer/jornada', token)
  const tag = `[${codigo} ${j.vehiculo.nombre}]`
  if (j.estado === 'terminada') return console.log(`${tag} ya terminó`)
  const escenario = escenarios.get(codigo) ?? null
  const paradas = j.vueltas.flatMap((v) => v.paradas)
  // Recorrido: la geometría de cada vuelta (o líneas rectas si no hay).
  const camino: Punto[] = (j.geometria?.length ? j.geometria : j.vueltas.map((v) => [[j.deposito.lng, j.deposito.lat], ...v.paradas.map((p) => [p.destino.lng ?? 0, p.destino.lat ?? 0])]))
    .flat()
    .map(([lng, lat]) => ({ lat, lng }))
  const acum = [0]
  for (let i = 1; i < camino.length; i++) acum.push(acum[i - 1] + metrosEntre(camino[i - 1], camino[i]))
  const total = acum.at(-1)!
  // Dónde cae cada parada en el recorrido (en orden).
  let desde = 0
  const marcas = paradas.map((p) => {
    let mejor = desde
    let dist = Infinity
    for (let i = desde; i < camino.length; i++) {
      const d = metrosEntre(camino[i], { lat: p.destino.lat ?? 0, lng: p.destino.lng ?? 0 })
      if (d < dist) {
        dist = d
        mejor = i
      }
      // La primera vez que pasa cerca (la ruta puede volver a pasar por ahí más tarde).
      if (dist < 60 && d > dist + 100) break
    }
    desde = mejor
    return { parada: p, metros: acum[mejor] }
  })
  if (j.estado === 'confirmada') await pedir('/api/chofer/iniciar', token, { id: idOp(), ts: Date.now() })
  const cerradas = marcas.filter((m) => ['entregada', 'parcial', 'no_entregada'].includes(m.parada.estado))
  let recorrido = cerradas.length ? cerradas.at(-1)!.metros + 1 : 0
  let proxima = cerradas.length
  const vel = (30 / 3.6) * velocidad
  const paso = vel * cada
  let bateria = 85
  let latido = 0
  let enCorte: { hasta: number; puntos: unknown[] } | null = null
  let gpsApagadoHasta = 0
  let hecho = false
  console.log(`${tag} ${paradas.length} paradas, ${(total / 1000).toFixed(1)} km${escenario ? ` · escenario: ${escenario}` : ''}`)

  const latir = async () => {
    latido = Date.now()
    bateria = Math.max(5, bateria - 0.3)
    await pedir('/api/chofer/latido', token, { ts: Date.now(), bateria: Math.round(bateria), red: '4g', gps: Date.now() >= gpsApagadoHasta, primerPlano: true, app: 'android', version: 'simulador' }).catch(() => {})
  }
  const enviar = async (p: Punto, r: number, v: number) => {
    if (Date.now() - latido >= 60_000) await latir()
    if (Date.now() < gpsApagadoHasta) return
    const pos = { ts: Date.now(), lat: p.lat, lng: p.lng, precision: 6 + Math.random() * 6, velocidad: v, rumbo: r, bateria: Math.round(bateria) }
    if (enCorte) {
      enCorte.puntos.push(pos)
      if (Date.now() < enCorte.hasta) return
      const lote = enCorte.puntos
      enCorte = null
      console.log(`${tag} volvió la señal: manda ${lote.length} puntos juntos`)
      await pedir('/api/chofer/posiciones', token, { posiciones: lote }).catch((e) => console.error(tag, e.message))
      return
    }
    await pedir('/api/chofer/posiciones', token, { posiciones: [pos] }).catch((e) => console.error(tag, e.message))
  }
  const posicionEn = (m: number) => {
    let i = acum.findIndex((x) => x >= m)
    if (i <= 0) i = 1
    const f = (m - acum[i - 1]) / Math.max(1, acum[i] - acum[i - 1])
    return { p: { lat: camino[i - 1].lat + (camino[i].lat - camino[i - 1].lat) * f, lng: camino[i - 1].lng + (camino[i].lng - camino[i - 1].lng) * f }, r: rumbo(camino[i - 1], camino[i]) }
  }

  while (recorrido < total) {
    recorrido = Math.min(total, recorrido + paso)
    const { p: pos, r } = posicionEn(recorrido)

    // Escenarios a mitad de camino (una sola vez).
    if (!hecho && escenario && recorrido > total * 0.35) {
      hecho = true
      if (escenario === 'parar') {
        console.log(`${tag} parada no planificada (4 min)`)
        for (let k = 0; k < (4 * 60) / cada; k++) {
          await enviar(pos, r, 0)
          await dormir(cada * 1000)
        }
      } else if (escenario === 'desvio') {
        console.log(`${tag} se desvía 1,5 km de la ruta por 3 min`)
        const lejos = { lat: pos.lat + 1500 / 110_540, lng: pos.lng }
        for (let k = 0; k < (3 * 60) / cada; k++) {
          const f = Math.min(1, k / 6)
          await enviar({ lat: pos.lat + (lejos.lat - pos.lat) * f, lng: pos.lng + ((k % 10) - 5) * 0.0004 }, 0, vel)
          await dormir(cada * 1000)
        }
      } else if (escenario === 'corte') {
        console.log(`${tag} se queda sin señal 3 min (junta los puntos)`)
        enCorte = { hasta: Date.now() + 3 * 60_000, puntos: [] }
      } else if (escenario === 'rapido') {
        console.log(`${tag} va a 110 km/h 30 s`)
        for (let k = 0; k < 30 / cada; k++) {
          recorrido = Math.min(total, recorrido + (110 / 3.6) * cada)
          const x = posicionEn(recorrido)
          await enviar(x.p, x.r, 110 / 3.6)
          await dormir(cada * 1000)
        }
      } else if (escenario === 'gps') {
        console.log(`${tag} apaga el GPS 3 min`)
        gpsApagadoHasta = Date.now() + 3 * 60_000
        await latir()
      }
    }

    await enviar(pos, r, vel)
    if (proxima < marcas.length && recorrido >= marcas[proxima].metros) {
      const p = marcas[proxima].parada
      const lugar = { lat: p.destino.lat ?? pos.lat, lng: p.destino.lng ?? pos.lng }
      console.log(`${tag} en ${p.destino.nombre} (${pausa} s)`)
      for (let k = 0; k < pausa / cada; k++) {
        await enviar({ lat: lugar.lat + (Math.random() - 0.5) * 0.00008, lng: lugar.lng + (Math.random() - 0.5) * 0.00008 }, 0, 0)
        await dormir(cada * 1000)
        if (entregar && k === Math.floor((pausa / cada) * 0.7)) {
          if (Math.random() < 0.12) await pedir(`/api/chofer/paradas/${p.id}/no-entregada`, token, { id: idOp(), ts: Date.now(), motivo: 'cerrado', nota: 'Simulación', ...lugar }).catch(() => {})
          else await pedir(`/api/chofer/paradas/${p.id}/entregada`, token, { id: idOp(), ts: Date.now(), receptor: 'Simulación', ...lugar }).catch(() => {})
        }
      }
      proxima++
      continue
    }
    await dormir(cada * 1000)
  }
  if (entregar) {
    await pedir('/api/chofer/terminar', token, { id: idOp(), ts: Date.now() })
    console.log(`${tag} terminó`)
  } else console.log(`${tag} llegó al final del recorrido`)
}

await Promise.all(codigos.map((c) => simular(c).catch((e) => console.error(`[${c}]`, (e as Error).message))))
