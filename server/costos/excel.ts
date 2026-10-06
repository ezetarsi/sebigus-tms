/**
 * Planillas para bajar: un .xlsx de verdad (sin dependencias: XML de Office + un zip chiquito) y un
 * CSV que abre bien en el Excel en castellano (punto y coma, coma decimal, BOM).
 */
import { deflateRawSync } from 'node:zlib'
import { hhmm } from '../../shared/tiempo'

export type TipoColumna = 'texto' | 'pesos' | 'numero' | 'entero' | 'pct' | 'fecha' | 'hora'
export type Columna<T> = { titulo: string; tipo: TipoColumna; ancho?: number; valor: (fila: T) => string | number | null | undefined }
export type Hoja<T = unknown> = { nombre: string; columnas: Columna<T>[]; filas: T[] }

// ───────────────────────────── zip ─────────────────────────────

const TABLA_CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(b: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < b.length; i++) c = TABLA_CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function zip(archivos: { nombre: string; contenido: string | Buffer }[]): Buffer {
  const locales: Buffer[] = []
  const centrales: Buffer[] = []
  let offset = 0
  const ahora = new Date()
  const hora = (ahora.getHours() << 11) | (ahora.getMinutes() << 5) | Math.floor(ahora.getSeconds() / 2)
  const fecha = ((ahora.getFullYear() - 1980) << 9) | ((ahora.getMonth() + 1) << 5) | ahora.getDate()
  for (const a of archivos) {
    const datos = Buffer.isBuffer(a.contenido) ? a.contenido : Buffer.from(a.contenido, 'utf8')
    const comprimido = deflateRawSync(datos)
    const nombre = Buffer.from(a.nombre, 'utf8')
    const crc = crc32(datos)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(hora, 10)
    local.writeUInt16LE(fecha, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(comprimido.length, 18)
    local.writeUInt32LE(datos.length, 22)
    local.writeUInt16LE(nombre.length, 26)
    local.writeUInt16LE(0, 28)
    locales.push(local, nombre, comprimido)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(hora, 12)
    central.writeUInt16LE(fecha, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(comprimido.length, 20)
    central.writeUInt32LE(datos.length, 24)
    central.writeUInt16LE(nombre.length, 28)
    central.writeUInt32LE(offset, 42)
    centrales.push(central, nombre)
    offset += local.length + nombre.length + comprimido.length
  }
  const tamCentral = centrales.reduce((s, b) => s + b.length, 0)
  const fin = Buffer.alloc(22)
  fin.writeUInt32LE(0x06054b50, 0)
  fin.writeUInt16LE(archivos.length, 8)
  fin.writeUInt16LE(archivos.length, 10)
  fin.writeUInt32LE(tamCentral, 12)
  fin.writeUInt32LE(offset, 16)
  return Buffer.concat([...locales, ...centrales, fin])
}

// ───────────────────────────── xlsx ─────────────────────────────

const xml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')

function letra(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

/** Estilos (índice en cellXfs): 0 normal, 1 encabezado, 2 pesos, 3 decimal, 4 entero, 5 %, 6 fecha, 7 hora. */
const ESTILO: Record<TipoColumna, number> = { texto: 0, pesos: 2, numero: 3, entero: 4, pct: 5, fecha: 6, hora: 7 }

const ESTILOS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="4"><numFmt numFmtId="164" formatCode="&quot;$&quot;\\ #,##0"/><numFmt numFmtId="165" formatCode="#,##0.0#"/><numFmt numFmtId="166" formatCode="dd/mm/yyyy"/><numFmt numFmtId="167" formatCode="[h]:mm"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDF1484"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="8">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
</styleSheet>`

function serialFecha(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000
}

function hojaXml<T>(h: Hoja<T>): string {
  const filas: string[] = []
  const cab = h.columnas.map((c, i) => `<c r="${letra(i)}1" t="inlineStr" s="1"><is><t>${xml(c.titulo)}</t></is></c>`).join('')
  filas.push(`<row r="1">${cab}</row>`)
  h.filas.forEach((f, fi) => {
    const r = fi + 2
    const celdas = h.columnas
      .map((c, i) => {
        const v = c.valor(f)
        const ref = `${letra(i)}${r}`
        if (v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v))) return ''
        if (c.tipo === 'texto' || typeof v === 'string') {
          if (c.tipo === 'fecha' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return `<c r="${ref}" s="6"><v>${serialFecha(v)}</v></c>`
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(String(v))}</t></is></c>`
        }
        const num = c.tipo === 'hora' ? v / 1440 : v
        return `<c r="${ref}" s="${ESTILO[c.tipo]}"><v>${num}</v></c>`
      })
      .join('')
    filas.push(`<row r="${r}">${celdas}</row>`)
  })
  const cols = h.columnas.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.ancho ?? 14}" customWidth="1"/>`).join('')
  const ultima = `${letra(Math.max(0, h.columnas.length - 1))}${h.filas.length + 1}`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${cols}</cols>
<sheetData>${filas.join('')}</sheetData>
<autoFilter ref="A1:${ultima}"/>
</worksheet>`
}

/** Un libro de Excel con una hoja por tabla. */
export function libroXlsx(hojas: Hoja<any>[]): Buffer {
  const nombres = hojas.map((h, i) => xml(h.nombre.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Hoja ${i + 1}`))
  return zip([
    {
      nombre: '[Content_Types].xml',
      contenido: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${hojas
        .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
        .join('')}</Types>`,
    },
    {
      nombre: '_rels/.rels',
      contenido: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      nombre: 'xl/workbook.xml',
      contenido: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${nombres
        .map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets><definedNames>${hojas
        .map((h, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${nombres[i]}'!$A$1:$${letra(Math.max(0, h.columnas.length - 1))}$${h.filas.length + 1}</definedName>`)
        .join('')}</definedNames></workbook>`,
    },
    {
      nombre: 'xl/_rels/workbook.xml.rels',
      contenido: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${hojas
        .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('')}<Relationship Id="rId${hojas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { nombre: 'xl/styles.xml', contenido: ESTILOS },
    ...hojas.map((h, i) => ({ nombre: `xl/worksheets/sheet${i + 1}.xml`, contenido: hojaXml(h) })),
  ])
}

/**
 * CSV para el Excel en castellano: `;`, coma decimal y BOM (para que entienda los acentos). Las horas
 * (minutos del día) van como 07:00. Un texto que empieza con = + - @ (un nombre de vehículo, un aviso…)
 * va con un apóstrofo adelante: si no, Excel lo ejecuta como fórmula.
 */
export function csv<T>(h: Hoja<T>): string {
  const celda = (v: string | number | null | undefined, tipo: TipoColumna): string => {
    if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return ''
    if (typeof v === 'number') {
      if (tipo === 'hora') return hhmm(v)
      const n = tipo === 'pesos' || tipo === 'entero' ? Math.round(v) : tipo === 'pct' ? Math.round(v * 10000) / 100 : Math.round(v * 100) / 100
      return String(n).replace('.', ',')
    }
    const t = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
    return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
  }
  const lineas = [h.columnas.map((c) => celda(c.titulo, 'texto')).join(';'), ...h.filas.map((f) => h.columnas.map((c) => celda(c.valor(f), c.tipo)).join(';'))]
  return '﻿' + lineas.join('\r\n') + '\r\n'
}
