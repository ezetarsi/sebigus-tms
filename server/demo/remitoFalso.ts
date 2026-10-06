/**
 * La "foto" de un remito firmado para el modo demo: un PNG liviano hecho acá mismo (sin librerías de imágenes), con
 * la hoja un poco torcida sobre la mesa, sus remitos y bultos de verdad (los de la demo), la firma en birome azul, la
 * aclaración y el sello de recibido. Para que En vivo y Planificar muestren algo creíble.
 *
 * La letra es una de 5×7 puntos (mayúsculas, números y algo de puntuación), escalada.
 */
import { crc32, deflateSync } from 'node:zlib'

export type DatosRemitoFalso = {
  /** Los remitos de la foto, con sus bultos. */
  remitos: { nombre: string; bultos: number }[]
  cliente: string
  direccion: string
  /** AAAA-MM-DD */
  fecha: string
  receptor: string
  /** La foto 1 de 2 (una parada con muchos remitos se fotografía en partes). */
  parte?: { n: number; de: number }
  /** Para que cada foto salga un poco distinta (el ángulo, la firma). */
  semilla: number
  /** Lado mayor de la imagen (la de la historia es más chica). */
  alto?: number
}

// ───────────────────────────── La letra ─────────────────────────────

const LETRA: Record<string, string> = {
  A: '.###.#...##...#######...##...##...#',
  B: '####.#...##...#####.#...##...#####.',
  C: '.###.#...##....#....#....#...#.###.',
  D: '###..#..#.#...##...##...##..#.###..',
  E: '######....#....####.#....#....#####',
  F: '######....#....####.#....#....#....',
  G: '.###.#...##....#.####...##...#.####',
  H: '#...##...##...#######...##...##...#',
  I: '.###...#....#....#....#....#...###.',
  J: '..###...#....#....#....#.#..#..##..',
  K: '#...##..#.#.#..##...#.#..#..#.#...#',
  L: '#....#....#....#....#....#....#####',
  M: '#...###.###.#.##.#.##...##...##...#',
  N: '#...##...###..##.#.##..###...##...#',
  O: '.###.#...##...##...##...##...#.###.',
  P: '####.#...##...#####.#....#....#....',
  Q: '.###.#...##...##...##.#.##..#..##.#',
  R: '####.#...##...#####.#.#..#..#.#...#',
  S: '.#####....#.....###.....#....#####.',
  T: '#####..#....#....#....#....#....#..',
  U: '#...##...##...##...##...##...#.###.',
  V: '#...##...##...##...##...#.#.#...#..',
  W: '#...##...##...##.#.##.#.##.#.#.#.#.',
  X: '#...##...#.#.#...#...#.#.#...##...#',
  Y: '#...##...#.#.#...#....#....#....#..',
  Z: '#####....#...#...#...#...#....#####',
  '0': '.###.#...##..###.#.###..##...#.###.',
  '1': '..#...##....#....#....#....#...###.',
  '2': '.###.#...#....#...#...#...#...#####',
  '3': '####.....#....#.###.....#....#####.',
  '4': '...#...##..#.#.#..#.#####...#....#.',
  '5': '######....####.....#....##...#.###.',
  '6': '..##..#...#....####.#...##...#.###.',
  '7': '#####....#...#...#...#....#....#...',
  '8': '.###.#...##...#.###.#...##...#.###.',
  '9': '.###.#...##...#.####....#...#..##..',
  '.': '..........................##...##..',
  ',': '....................##....#...#....',
  ':': '......##...##.........##...##......',
  '-': '...............#####...............',
  '/': '....#....#...#...#...#...#....#....',
  '°': '.##..#..#..##......................',
  '#': '.#.#..#.#.#####.#.#.#####.#.#..#.#.',
  '(': '...#...#...#....#....#.....#.....#.',
  ')': '.#.....#.....#....#....#...#...#...',
  '$': '..#...#####.#...###...#.#####...#..',
  '*': '.......#.#.#.#.###.#.#.#.#.........',
  ' ': '...................................',
}

/** Mayúsculas sin acentos, y lo que la letra no tiene, como espacio. */
const normal = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 .,:\-/°#()$*]/g, ' ')

// ───────────────────────────── El lienzo ─────────────────────────────

type Color = [number, number, number]

class Lienzo {
  readonly px: Float32Array
  /** Cuánto tapa cada punto (0 = nada): el sello y la hoja se pegan con esto. */
  readonly alfa: Float32Array
  constructor(
    readonly w: number,
    readonly h: number,
    fondo: Color | null,
  ) {
    this.px = new Float32Array(w * h * 3)
    this.alfa = new Float32Array(w * h)
    if (fondo) {
      for (let i = 0; i < w * h; i++) {
        this.px.set(fondo, i * 3)
        this.alfa[i] = 1
      }
    }
  }

  punto(x: number, y: number, c: Color, a = 1) {
    x = Math.round(x)
    y = Math.round(y)
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return
    const i = y * this.w + x
    for (let k = 0; k < 3; k++) this.px[i * 3 + k] = this.px[i * 3 + k] * (1 - a) + c[k] * a
    this.alfa[i] = Math.max(this.alfa[i], a)
  }

  rect(x: number, y: number, w: number, h: number, c: Color, a = 1) {
    for (let j = Math.max(0, Math.floor(y)); j < Math.min(this.h, Math.ceil(y + h)); j++) for (let i = Math.max(0, Math.floor(x)); i < Math.min(this.w, Math.ceil(x + w)); i++) this.punto(i, j, c, a)
  }

  /** Texto con la letra de 5×7, cada punto de `e`×`e`. `mano`: inclinada y despareja (escrita a mano). */
  texto(s: string, x: number, y: number, e: number, c: Color, mano: (() => number) | null = null): number {
    let cx = x
    for (const ch of normal(s)) {
      const g = LETRA[ch] ?? LETRA[' ']
      const dy = mano ? (mano() - 0.5) * e * 1.2 : 0
      for (let f = 0; f < 7; f++)
        for (let k = 0; k < 5; k++) {
          if (g[f * 5 + k] !== '#') continue
          const inclinacion = mano ? (6 - f) * e * 0.28 : 0
          this.rect(cx + k * e + inclinacion, y + f * e + dy, e, e, c, mano ? 0.9 : 1)
        }
      cx += 6 * e
    }
    return cx
  }

  /** Un trazo de birome: discos a lo largo de la curva. */
  trazo(pts: [number, number][], r: number, c: Color) {
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1]
      const [x1, y1] = pts[i]
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (r * 0.6)))
      for (let t = 0; t <= n; t++) {
        const x = x0 + ((x1 - x0) * t) / n
        const y = y0 + ((y1 - y0) * t) / n
        for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) if (dx * dx + dy * dy <= r * r) this.punto(x + dx, y + dy, c, 0.85)
      }
    }
  }

  /** Lo que hay en (x, y) de este lienzo, mezclando los cuatro puntos de alrededor: queda en `m` (r, g, b, alfa). */
  readonly m = new Float32Array(4)
  muestra(x: number, y: number): Float32Array {
    const x0 = Math.floor(x)
    const y0 = Math.floor(y)
    const fx = x - x0
    const fy = y - y0
    let r = 0
    let g = 0
    let b = 0
    let a = 0
    for (let k = 0; k < 4; k++) {
      const xx = x0 + (k & 1)
      const yy = y0 + (k >> 1)
      if (xx < 0 || yy < 0 || xx >= this.w || yy >= this.h) continue
      const p = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy)
      if (p === 0) continue
      const i = yy * this.w + xx
      const q = this.alfa[i] * p
      if (q === 0) continue
      r += this.px[i * 3] * q
      g += this.px[i * 3 + 1] * q
      b += this.px[i * 3 + 2] * q
      a += q
    }
    const m = this.m
    if (a > 0) {
      m[0] = r / a
      m[1] = g / a
      m[2] = b / a
    }
    m[3] = a
    return m
  }

  /** Pega `otro` centrado en (cx, cy), girado `ang` radianes (con su transparencia y una `opacidad`). */
  pegar(otro: Lienzo, cx: number, cy: number, ang: number, opacidad = 1, luz: ((u: number, v: number) => number) | null = null) {
    const cos = Math.cos(ang)
    const sin = Math.sin(ang)
    // Sólo el rectángulo que ocupa la hoja girada (no el círculo que la contiene).
    const mx = (otro.w / 2) * Math.abs(cos) + (otro.h / 2) * Math.abs(sin) + 2
    const my = (otro.w / 2) * Math.abs(sin) + (otro.h / 2) * Math.abs(cos) + 2
    for (let y = Math.max(0, Math.floor(cy - my)); y < Math.min(this.h, Math.ceil(cy + my)); y++)
      for (let x = Math.max(0, Math.floor(cx - mx)); x < Math.min(this.w, Math.ceil(cx + mx)); x++) {
        const dx = x - cx
        const dy = y - cy
        const u = dx * cos + dy * sin + otro.w / 2
        const v = -dx * sin + dy * cos + otro.h / 2
        if (u < -1 || v < -1 || u > otro.w || v > otro.h) continue
        const m = otro.muestra(u, v)
        const a = m[3] * opacidad
        if (a <= 0) continue
        const l = luz ? luz(u / otro.w, v / otro.h) : 1
        const i = y * this.w + x
        for (let k = 0; k < 3; k++) this.px[i * 3 + k] = this.px[i * 3 + k] * (1 - a) + m[k] * l * a
        this.alfa[i] = Math.max(this.alfa[i], a)
      }
  }

  /** PNG (RGB, filtro "Sub" por renglón: los degradés comprimen bien). */
  png(): Buffer {
    const fila = this.w * 3 + 1
    const bytes = Uint8ClampedArray.from(this.px)
    const crudo = Buffer.alloc(fila * this.h)
    for (let y = 0; y < this.h; y++) {
      const o = y * this.w * 3
      crudo[y * fila] = 1
      for (let i = 0; i < this.w * 3; i++) crudo[y * fila + 1 + i] = (bytes[o + i] - (i >= 3 ? bytes[o + i - 3] : 0)) & 0xff
    }
    const pedazo = (tipo: string, datos: Buffer) => {
      const largo = Buffer.alloc(4)
      largo.writeUInt32BE(datos.length)
      const cuerpo = Buffer.concat([Buffer.from(tipo, 'ascii'), datos])
      const crc = Buffer.alloc(4)
      crc.writeUInt32BE(crc32(cuerpo) >>> 0)
      return Buffer.concat([largo, cuerpo, crc])
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(this.w, 0)
    ihdr.writeUInt32BE(this.h, 4)
    ihdr.set([8, 2, 0, 0, 0], 8)
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pedazo('IHDR', ihdr), pedazo('IDAT', deflateSync(crudo, { level: 6 })), pedazo('IEND', Buffer.alloc(0))])
  }
}

// ───────────────────────────── El remito ─────────────────────────────

const NEGRO: Color = [38, 36, 42]
const GRIS: Color = [120, 116, 124]
const BIROME: Color = [28, 52, 150]
const SELLO: Color = [186, 32, 74]
const MAGENTA: Color = [223, 20, 132]

/** Un azar chiquito y repetible (la misma semilla, la misma foto). */
function azarDe(semilla: number) {
  let s = (Math.abs(Math.floor(semilla)) % 2147483646) + 1
  return () => {
    s = (s * 48271) % 2147483647
    return (s - 1) / 2147483646
  }
}

const recortar = (s: string, n: number) => (normal(s).length > n ? normal(s).slice(0, n - 1) + '.' : normal(s))
const fmtBultos = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace('.', ','))

/** La hoja del remito, derecha (sin la mesa). Mide 500 × 690. */
function hoja(d: DatosRemitoFalso, azar: () => number): Lienzo {
  const W = 500
  const H = 690
  const h = new Lienzo(W, H, [250, 248, 242])
  const m = 26
  // Encabezado: la marca, y la caja de "R" de los remitos argentinos.
  h.rect(m, m, 12, 28, MAGENTA)
  h.texto('SEBIGUS', m + 20, m, 4, NEGRO)
  h.texto('JUGUETES Y LIBRERIA', m + 20, m + 34, 1.6, GRIS)
  h.rect(W / 2 - 18, m - 4, 36, 40, NEGRO)
  h.rect(W / 2 - 15, m - 1, 30, 34, [250, 248, 242])
  h.texto('R', W / 2 - 9, m + 3, 3.4, NEGRO)
  h.texto('REMITO', W - m - 6 * 2.4 * 6 + 2, m, 2.4, NEGRO)
  const numero = `N° ${recortar(d.remitos[0]?.nombre ?? 'R-00000', 16)}`
  h.texto(numero, W - m - 6 * 1.7 * normal(numero).length, m + 26, 1.7, NEGRO)
  let y = m + 58
  h.rect(m, y, W - 2 * m, 2, NEGRO)
  y += 12
  const [a, mes, dia] = d.fecha.split('-')
  h.texto(`FECHA: ${dia}/${mes}/${a}`, m, y, 2, NEGRO)
  if (d.parte && d.parte.de > 1) h.texto(`HOJA ${d.parte.n}/${d.parte.de}`, W - m - 6 * 2 * 8, y, 2, NEGRO)
  y += 24
  h.texto(`CLIENTE: ${recortar(d.cliente, 30)}`, m, y, 2, NEGRO)
  y += 22
  h.texto(`DOMICILIO: ${recortar(d.direccion, 28)}`, m, y, 2, NEGRO)
  y += 26
  h.rect(m, y, W - 2 * m, 1.5, NEGRO)
  y += 10
  // Los remitos de la foto, con sus bultos.
  h.texto('REMITO', m + 4, y, 2, GRIS)
  h.texto('BULTOS', W - m - 6 * 2 * 6 - 4, y, 2, GRIS)
  y += 20
  h.rect(m, y, W - 2 * m, 1, GRIS)
  y += 8
  const filas = d.remitos.slice(0, 9)
  for (const r of filas) {
    h.texto(recortar(r.nombre, 22), m + 4, y, 2, NEGRO)
    const b = fmtBultos(r.bultos)
    h.texto(b, W - m - 6 * 2 * b.length - 4, y, 2, NEGRO)
    y += 22
  }
  if (d.remitos.length > filas.length) {
    h.texto(`Y ${d.remitos.length - filas.length} MAS`, m + 4, y, 2, GRIS)
    y += 22
  }
  // Renglones vacíos hasta el pie (como en el papel de verdad).
  while (y < 430) {
    h.rect(m, y + 14, W - 2 * m, 1, [222, 220, 214])
    y += 22
  }
  y = Math.max(y, 436)
  h.rect(m, y, W - 2 * m, 1.5, NEGRO)
  y += 10
  const total = d.remitos.reduce((s, r) => s + r.bultos, 0)
  h.texto(`TOTAL BULTOS: ${fmtBultos(total)}`, m, y, 2.2, NEGRO)
  // Pie: la firma, la aclaración y el sello.
  const base = H - 92
  const x0 = m + 18
  const largo = 190
  // La firma: rulos que avanzan (más grandes al principio), con una segunda onda que la hace despareja.
  const pts: [number, number][] = []
  const vueltas = 3 + Math.floor(azar() * 3)
  const fase = azar() * Math.PI * 2
  const onda = 1.5 + azar() * 2
  for (let t = 0; t <= 1; t += 0.002) {
    const giro = t * Math.PI * 2 * vueltas + fase
    const alto = 20 * (1 - 0.55 * t) + 6 * Math.sin(t * Math.PI * onda)
    const x = x0 + t * largo + Math.cos(giro) * (largo / (Math.PI * 2 * vueltas)) * 1.7
    const yy = base - 30 - Math.sin(giro) * alto - 9 * Math.sin(t * Math.PI * 1.3) + t * 6
    pts.push([x, yy])
  }
  h.trazo(pts, 1.5, BIROME)
  h.trazo(
    [
      [x0 + largo * 0.15, base - 8],
      [x0 + largo * 1.05, base - 18],
    ],
    1.3,
    BIROME,
  )
  h.rect(m, base, 230, 1.5, NEGRO)
  h.texto('RECIBI CONFORME', m, base + 8, 1.8, NEGRO)
  h.texto('ACLARACION:', m, base + 34, 1.8, NEGRO)
  h.texto(recortar(d.receptor, 14), m + 6 * 1.8 * 12 + 4, base + 28, 2.4, BIROME, azar)
  // El sello, torcido y medio gastado.
  const sello = new Lienzo(172, 72, null)
  sello.rect(0, 0, 172, 4, SELLO)
  sello.rect(0, 68, 172, 4, SELLO)
  sello.rect(0, 0, 4, 72, SELLO)
  sello.rect(168, 0, 4, 72, SELLO)
  sello.texto('RECIBIDO', 15, 12, 3, SELLO)
  sello.texto(`${dia}/${mes}/${a}`, 27, 45, 2, SELLO)
  h.pegar(sello, W - m - 90, base - 12, (azar() - 0.5) * 0.5, 0.72)
  return h
}

/** La foto: la hoja sobre la mesa, un poco torcida, con su sombra y la luz despareja de un celular. PNG. */
export function remitoFalso(d: DatosRemitoFalso): Buffer {
  const azar = azarDe(d.semilla)
  const papel = hoja(d, azar)
  // La hoja sola mide 500 × 690; la foto es 600 × 800 (o la escala que se pida).
  const escala = (d.alto ?? 800) / 800
  const W = Math.round(600 * escala)
  const H = Math.round(800 * escala)
  const foto = new Lienzo(W, H, null)
  // La mesa: un degradé de madera clara, más oscuro abajo.
  for (let y = 0; y < H; y++) {
    // Degradé de arriba a abajo, de a escalones (renglones iguales comprimen mucho mejor).
    const v = Math.round((1 - 0.24 * (y / H)) * 40) / 40
    for (let x = 0; x < W; x++) {
      const i = y * W + x
      foto.px[i * 3] = 158 * v
      foto.px[i * 3 + 1] = 132 * v
      foto.px[i * 3 + 2] = 108 * v
      foto.alfa[i] = 1
    }
  }
  const reducida = conSombra(escala === 1 ? papel : reducir(papel, escala), Math.round(7 * escala), Math.round(9 * escala))
  const ang = (azar() - 0.5) * 0.09
  const cx = W / 2 + (azar() - 0.5) * 16 * escala
  const cy = H / 2 + (azar() - 0.5) * 12 * escala
  // La hoja, con la luz de arriba a la izquierda.
  foto.pegar(reducida, cx, cy, ang, 1, (u, v) => Math.round((1.02 - 0.1 * (u * 0.4 + v * 0.6)) * 50) / 50)
  return foto.png()
}

/** La hoja con su sombra (corrida dx, dy y transparente) en un lienzo un poco más grande: se pega de una vez. */
function conSombra(hoja: Lienzo, dx: number, dy: number): Lienzo {
  const l = new Lienzo(hoja.w + dx, hoja.h + dy, null)
  for (let y = dy; y < l.h; y++)
    for (let x = dx; x < l.w; x++) {
      const i = y * l.w + x
      l.px[i * 3] = 40
      l.px[i * 3 + 1] = 30
      l.px[i * 3 + 2] = 24
      l.alfa[i] = 0.35
    }
  for (let y = 0; y < hoja.h; y++)
    for (let x = 0; x < hoja.w; x++) {
      const j = y * hoja.w + x
      const a = hoja.alfa[j]
      if (a <= 0) continue
      const i = y * l.w + x
      for (let k = 0; k < 3; k++) l.px[i * 3 + k] = l.px[i * 3 + k] * (1 - a) + hoja.px[j * 3 + k] * a
      l.alfa[i] = Math.max(l.alfa[i], a)
    }
  return l
}

/** Achica la hoja (para las fotos chicas de la historia). */
function reducir(l: Lienzo, escala: number): Lienzo {
  const w = Math.max(1, Math.round(l.w * escala))
  const h = Math.max(1, Math.round(l.h * escala))
  const r = new Lienzo(w, h, null)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const m = l.muestra((x + 0.5) / escala - 0.5, (y + 0.5) / escala - 0.5)
      const i = y * w + x
      r.px[i * 3] = m[0]
      r.px[i * 3 + 1] = m[1]
      r.px[i * 3 + 2] = m[2]
      r.alfa[i] = m[3]
    }
  return r
}
