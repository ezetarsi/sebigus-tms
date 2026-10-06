/**
 * Arma el polígono por defecto de la zona de reparto (shared/zona/amba.ts): CABA y los 40 partidos del AMBA
 * (Región Metropolitana de Buenos Aires), con los límites oficiales del IGN, unidos en un solo contorno, con ~1 km
 * de margen y simplificado a unos cientos de vértices.
 *
 *   npx tsx scripts/zona-amba.ts            (baja los límites del WFS del IGN; ~3 MB)
 *   IGN_DEPARTAMENTOS=archivo.json npx tsx scripts/zona-amba.ts
 *
 * La unión se hace sobre una grilla (~400 m): cada celda adentro de algún partido es zona; después se agranda el
 * borde (el margen), se rellenan los huecos, se queda la mancha más grande, se sigue su contorno y se simplifica
 * (Douglas-Peucker). Sin librerías de geometría.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const IGN =
  'https://wms.ign.gob.ar/geoserver/ign/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=ign:departamento' +
  '&outputFormat=application/json&bbox=-60.2,-35.8,-57.3,-33.7'

/** Los 40 partidos del AMBA (Región Metropolitana de Buenos Aires). Más las 15 comunas de CABA. */
export const PARTIDOS_ZONA = [
  'Almirante Brown', 'Avellaneda', 'Berazategui', 'Berisso', 'Brandsen', 'Campana', 'Cañuelas', 'Ensenada', 'Escobar',
  'Esteban Echeverría', 'Exaltación de la Cruz', 'Ezeiza', 'Florencio Varela', 'General Las Heras', 'General Rodríguez',
  'General San Martín', 'Hurlingham', 'Ituzaingó', 'José C. Paz', 'La Matanza', 'Lanús', 'La Plata', 'Lomas de Zamora',
  'Luján', 'Malvinas Argentinas', 'Marcos Paz', 'Merlo', 'Moreno', 'Morón', 'Pilar', 'Presidente Perón', 'Quilmes',
  'San Fernando', 'San Isidro', 'San Miguel', 'San Vicente', 'Tigre', 'Tres de Febrero', 'Vicente López', 'Zárate',
]

const PASO = 0.004 // grados (~440 m de latitud, ~370 m de longitud)
const MARGEN_CELDAS = 3 // ~1,2 km
const TOLERANCIA = 0.003 // grados (~300 m), para simplificar

type Anillo = [number, number][]
type Poligono = Anillo[]
type Feature = { properties: { nam: string; gna: string; in1: string }; geometry: { type: 'Polygon' | 'MultiPolygon'; coordinates: unknown } }

function adentroAnillo(x: number, y: number, a: Anillo): boolean {
  let dentro = false
  for (let i = 0, j = a.length - 1; i < a.length; j = i++) {
    const [xi, yi] = a[i]
    const [xj, yj] = a[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro
  }
  return dentro
}

function adentroPoligono(x: number, y: number, p: Poligono): boolean {
  if (!adentroAnillo(x, y, p[0])) return false
  for (let k = 1; k < p.length; k++) if (adentroAnillo(x, y, p[k])) return false
  return true
}

/** Douglas-Peucker sobre un anillo cerrado (el primero y el último iguales). */
function simplificar(puntos: Anillo, tol: number): Anillo {
  const n = puntos.length
  const queda = new Uint8Array(n)
  queda[0] = queda[n - 1] = 1
  // Partir el anillo en dos mitades para que no colapse.
  const medio = Math.floor(n / 2)
  queda[medio] = 1
  const pila: [number, number][] = [
    [0, medio],
    [medio, n - 1],
  ]
  while (pila.length) {
    const [a, b] = pila.pop()!
    const [ax, ay] = puntos[a]
    const [bx, by] = puntos[b]
    const dx = bx - ax
    const dy = by - ay
    const largo = Math.hypot(dx, dy) || 1e-12
    let max = -1
    let idx = -1
    for (let i = a + 1; i < b; i++) {
      const [px, py] = puntos[i]
      const d = Math.abs(dy * px - dx * py + bx * ay - by * ax) / largo
      if (d > max) {
        max = d
        idx = i
      }
    }
    if (max > tol && idx > 0) {
      queda[idx] = 1
      pila.push([a, idx], [idx, b])
    }
  }
  return puntos.filter((_, i) => queda[i])
}

async function main() {
  const texto = process.env.IGN_DEPARTAMENTOS ? readFileSync(process.env.IGN_DEPARTAMENTOS, 'utf8') : await (await fetch(IGN)).text()
  const features = (JSON.parse(texto) as { features: Feature[] }).features
  const plano = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const buscados = new Set(PARTIDOS_ZONA.map(plano))
  const elegidos = features.filter((f) => (f.properties.gna === 'Comuna' && f.properties.in1.startsWith('02')) || (f.properties.gna === 'Partido' && buscados.has(plano(f.properties.nam))))
  const encontrados = new Set(elegidos.filter((f) => f.properties.gna === 'Partido').map((f) => plano(f.properties.nam)))
  const faltan = PARTIDOS_ZONA.filter((p) => !encontrados.has(plano(p)))
  const comunas = elegidos.filter((f) => f.properties.gna === 'Comuna').length
  if (faltan.length || comunas !== 15) throw new Error(`Faltan partidos (${faltan.join(', ')}) o comunas (${comunas} de 15)`)

  const poligonos: { p: Poligono; caja: [number, number, number, number] }[] = []
  for (const f of elegidos) {
    const lista = (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) as Poligono[]
    for (const p of lista) {
      const xs = p[0].map((c) => c[0])
      const ys = p[0].map((c) => c[1])
      poligonos.push({ p, caja: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] })
    }
  }
  const oeste = Math.min(...poligonos.map((p) => p.caja[0])) - PASO * (MARGEN_CELDAS + 2)
  const sur = Math.min(...poligonos.map((p) => p.caja[1])) - PASO * (MARGEN_CELDAS + 2)
  const este = Math.max(...poligonos.map((p) => p.caja[2])) + PASO * (MARGEN_CELDAS + 2)
  const norte = Math.max(...poligonos.map((p) => p.caja[3])) + PASO * (MARGEN_CELDAS + 2)
  const ancho = Math.ceil((este - oeste) / PASO)
  const alto = Math.ceil((norte - sur) / PASO)
  const idx = (i: number, j: number) => j * ancho + i

  // 1. Celdas adentro de algún partido o comuna.
  let grilla = new Uint8Array(ancho * alto)
  for (let j = 0; j < alto; j++) {
    const y = sur + (j + 0.5) * PASO
    for (let i = 0; i < ancho; i++) {
      const x = oeste + (i + 0.5) * PASO
      for (const { p, caja } of poligonos) {
        if (x < caja[0] || x > caja[2] || y < caja[1] || y > caja[3]) continue
        if (adentroPoligono(x, y, p)) {
          grilla[idx(i, j)] = 1
          break
        }
      }
    }
  }

  // 2. Margen: se agranda en un círculo de MARGEN_CELDAS.
  const agrandada = new Uint8Array(grilla.length)
  for (let j = 0; j < alto; j++)
    for (let i = 0; i < ancho; i++) {
      if (!grilla[idx(i, j)]) continue
      for (let dj = -MARGEN_CELDAS; dj <= MARGEN_CELDAS; dj++)
        for (let di = -MARGEN_CELDAS; di <= MARGEN_CELDAS; di++) {
          if (di * di + dj * dj > MARGEN_CELDAS * MARGEN_CELDAS) continue
          const ii = i + di
          const jj = j + dj
          if (ii >= 0 && jj >= 0 && ii < ancho && jj < alto) agrandada[idx(ii, jj)] = 1
        }
    }
  grilla = agrandada

  // 3. La mancha más grande (4-vecinos) y sin huecos (lo que no se alcanza desde el borde de afuera es zona).
  const mancha = new Int32Array(grilla.length).fill(-1)
  let mejor = -1
  let tamMejor = 0
  let numero = 0
  for (let k = 0; k < grilla.length; k++) {
    if (!grilla[k] || mancha[k] >= 0) continue
    let tam = 0
    const pila = [k]
    mancha[k] = numero
    while (pila.length) {
      const c = pila.pop()!
      tam++
      const i = c % ancho
      const j = (c - i) / ancho
      for (const [ii, jj] of [
        [i + 1, j],
        [i - 1, j],
        [i, j + 1],
        [i, j - 1],
      ]) {
        if (ii < 0 || jj < 0 || ii >= ancho || jj >= alto) continue
        const v = idx(ii, jj)
        if (grilla[v] && mancha[v] < 0) {
          mancha[v] = numero
          pila.push(v)
        }
      }
    }
    if (tam > tamMejor) {
      tamMejor = tam
      mejor = numero
    }
    numero++
  }
  const afuera = new Uint8Array(grilla.length)
  const pila: number[] = []
  for (let i = 0; i < ancho; i++) pila.push(idx(i, 0), idx(i, alto - 1))
  for (let j = 0; j < alto; j++) pila.push(idx(0, j), idx(ancho - 1, j))
  while (pila.length) {
    const c = pila.pop()!
    if (afuera[c] || mancha[c] === mejor) continue
    afuera[c] = 1
    const i = c % ancho
    const j = (c - i) / ancho
    if (i + 1 < ancho) pila.push(idx(i + 1, j))
    if (i > 0) pila.push(idx(i - 1, j))
    if (j + 1 < alto) pila.push(idx(i, j + 1))
    if (j > 0) pila.push(idx(i, j - 1))
  }
  const zona = (i: number, j: number) => i >= 0 && j >= 0 && i < ancho && j < alto && !afuera[idx(i, j)]

  // 4. Contorno: aristas entre una celda de zona y una de afuera, con la zona a la izquierda (antihorario).
  // Vértices de la grilla (i, j) = esquina de abajo a la izquierda de la celda (i, j).
  const siguiente = new Map<number, number[]>()
  const clave = (i: number, j: number) => j * (ancho + 1) + i
  const sumar = (a: number, b: number) => {
    const l = siguiente.get(a) ?? []
    l.push(b)
    siguiente.set(a, l)
  }
  for (let j = 0; j < alto; j++)
    for (let i = 0; i < ancho; i++) {
      if (!zona(i, j)) continue
      if (!zona(i, j - 1)) sumar(clave(i, j), clave(i + 1, j)) // abajo: hacia el este
      if (!zona(i + 1, j)) sumar(clave(i + 1, j), clave(i + 1, j + 1)) // derecha: hacia el norte
      if (!zona(i, j + 1)) sumar(clave(i + 1, j + 1), clave(i, j + 1)) // arriba: hacia el oeste
      if (!zona(i - 1, j)) sumar(clave(i, j + 1), clave(i, j)) // izquierda: hacia el sur
    }
  const inicio = Math.min(...siguiente.keys())
  const anillo: Anillo = []
  let actual = inicio
  let previo = -1
  for (let guarda = 0; guarda < 1_000_000; guarda++) {
    const i = actual % (ancho + 1)
    const j = (actual - i) / (ancho + 1)
    anillo.push([oeste + i * PASO, sur + j * PASO])
    const opciones = siguiente.get(actual)!
    let elegido = opciones[0]
    if (opciones.length > 1 && previo >= 0) {
      // En una esquina en diagonal, doblar a la izquierda (sigue pegado a la misma mancha).
      const pi = previo % (ancho + 1)
      const pj = (previo - pi) / (ancho + 1)
      const [dx, dy] = [i - pi, j - pj]
      elegido = opciones.find((o) => {
        const oi = o % (ancho + 1)
        const oj = (o - oi) / (ancho + 1)
        return (oi - i) * dy - (oj - j) * dx < 0 // giro a la izquierda: (dx,dy) × (ex,ey) > 0
      }) ?? opciones[0]
    }
    siguiente.set(actual, opciones.filter((o) => o !== elegido))
    previo = actual
    actual = elegido
    if (actual === inicio) break
  }
  anillo.push(anillo[0])

  // Sin escalones: el punto medio de cada arista de la grilla, y recién ahí simplificar.
  const suave: Anillo = anillo.slice(0, -1).map(([x, y], k) => {
    const [x2, y2] = anillo[k + 1]
    return [(x + x2) / 2, (y + y2) / 2]
  })
  suave.push(suave[0])
  const simple = simplificar(suave, TOLERANCIA).map(([x, y]) => [Math.round(x * 10_000) / 10_000, Math.round(y * 10_000) / 10_000] as [number, number])
  const salida = fileURLToPath(new URL('../shared/zona/amba.ts', import.meta.url))
  const filas: string[] = []
  for (let k = 0; k < simple.length; k += 6) filas.push('  ' + simple.slice(k, k + 6).map(([x, y]) => `[${x}, ${y}]`).join(', ') + ',')
  writeFileSync(
    salida,
    `/**
 * Zona de reparto por defecto: CABA y los 40 partidos del AMBA (${PARTIDOS_ZONA.slice(0, 3).join(', ')}… La Plata,
 * Escobar, Pilar, Cañuelas, Zárate), unidos en un contorno con ~1 km de margen. Generado por scripts/zona-amba.ts con
 * los límites del IGN (${new Date().toISOString().slice(0, 10)}); no editar a mano. Se puede cambiar en Configuración.
 *
 * Anillo exterior en [lng, lat] (GeoJSON), ${simple.length} vértices.
 */
export const ANILLO_AMBA: [number, number][] = [
${filas.join('\n')}
]
`,
  )
  console.log(`Zona AMBA: ${elegidos.length} partidos y comunas, grilla ${ancho}×${alto}, contorno ${anillo.length} → ${simple.length} vértices → ${salida}`)
}

await main()
