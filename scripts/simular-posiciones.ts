/**
 * Simula camiones recorriendo su ruta: entra con el código de cada jornada (como el teléfono) y manda
 * posiciones a lo largo del recorrido planificado, para ver En vivo moverse. Con --entregar además
 * marca Llegué / Entregué (a veces No pude) en cada parada y Terminé al final.
 *
 *   npx tsx scripts/simular-posiciones.ts --codigos 259250,386476 [--api http://127.0.0.1:8802]
 *       [--cada 2] [--velocidad 12] [--entregar] [--pausa 6]
 *
 *   --cada        segundos entre posiciones (reales)
 *   --velocidad   cuántas veces más rápido que un camión a 30 km/h
 *   --pausa       ticks quieto en cada parada antes de entregar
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
const cada = Number(opcion('cada', '2'))
const velocidad = Number(opcion('velocidad', '12'))
const pausa = Number(opcion('pausa', '6'))
const entregar = args.includes('--entregar')
if (!codigos.length) {
  console.error('Uso: npx tsx scripts/simular-posiciones.ts --codigos 123456,654321 [--entregar]')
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
  const paradas = j.vueltas.flatMap((v) => v.paradas)
  // Recorrido: la geometría de cada vuelta (o líneas rectas si no hay).
  const camino: Punto[] = (j.geometria?.length ? j.geometria : j.vueltas.map((v) => [[j.deposito.lng, j.deposito.lat], ...v.paradas.map((p) => [p.destino.lng ?? 0, p.destino.lat ?? 0])]))
    .flat()
    .map(([lng, lat]) => ({ lat, lng }))
  const acum = [0]
  for (let i = 1; i < camino.length; i++) acum.push(acum[i - 1] + metrosEntre(camino[i - 1], camino[i]))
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
    }
    desde = mejor
    return { parada: p, metros: acum[mejor] }
  })
  if (entregar && j.estado === 'confirmada') await pedir('/api/chofer/iniciar', token, { id: idOp(), ts: Date.now() })
  // Si ya venía haciendo paradas, arranca desde la última cerrada.
  const cerradas = marcas.filter((m) => ['entregada', 'parcial', 'no_entregada'].includes(m.parada.estado))
  let recorrido = cerradas.length ? cerradas.at(-1)!.metros : 0
  let proxima = cerradas.length
  const paso = (30_000 / 3600) * velocidad * cada
  console.log(`${tag} ${paradas.length} paradas, ${(acum.at(-1)! / 1000).toFixed(1)} km`)

  const enviar = async (p: Punto, r: number, vel: number) => {
    await pedir('/api/chofer/posiciones', token, { posiciones: [{ ts: Date.now(), lat: p.lat, lng: p.lng, precision: 8, velocidad: vel, rumbo: r, bateria: 80 }] })
  }

  while (recorrido < acum.at(-1)!) {
    recorrido = Math.min(acum.at(-1)!, recorrido + paso)
    let i = acum.findIndex((m) => m >= recorrido)
    if (i <= 0) i = 1
    const f = (recorrido - acum[i - 1]) / Math.max(1, acum[i] - acum[i - 1])
    const pos = { lat: camino[i - 1].lat + (camino[i].lat - camino[i - 1].lat) * f, lng: camino[i - 1].lng + (camino[i].lng - camino[i - 1].lng) * f }
    await enviar(pos, rumbo(camino[i - 1], camino[i]), 8.3).catch((e) => console.error(tag, e.message))
    if (entregar && proxima < marcas.length && recorrido >= marcas[proxima].metros) {
      const p = marcas[proxima].parada
      const lugar = { lat: p.destino.lat ?? pos.lat, lng: p.destino.lng ?? pos.lng }
      await pedir(`/api/chofer/paradas/${p.id}/llegue`, token, { id: idOp(), ts: Date.now(), ...lugar })
      console.log(`${tag} llegó a ${p.destino.nombre}`)
      for (let k = 0; k < pausa; k++) {
        await dormir(cada * 1000)
        await enviar(lugar, 0, 0).catch(() => {})
      }
      if (Math.random() < 0.15) {
        await pedir(`/api/chofer/paradas/${p.id}/no-entregada`, token, { id: idOp(), ts: Date.now(), motivo: 'cerrado', nota: 'Simulación' })
        console.log(`${tag}   no pudo entregar (cerrado)`)
      } else {
        await pedir(`/api/chofer/paradas/${p.id}/entregada`, token, { id: idOp(), ts: Date.now(), receptor: 'Simulación' })
        console.log(`${tag}   entregó`)
      }
      proxima++
    }
    await dormir(cada * 1000)
  }
  if (entregar) {
    await pedir('/api/chofer/terminar', token, { id: idOp(), ts: Date.now() })
    console.log(`${tag} terminó`)
  } else console.log(`${tag} llegó al final del recorrido`)
}

await Promise.all(codigos.map((c) => simular(c).catch((e) => console.error(`[${c}]`, (e as Error).message))))
