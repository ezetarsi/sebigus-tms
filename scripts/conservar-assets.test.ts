/**
 * scripts/conservar-assets.sh (lo corre el deploy): las pestañas abiertas desde antes de un deploy
 * siguen encontrando los archivos de su versión, aunque esa versión se haya compilado hace un mes.
 * Corre el script de verdad con bash (Git Bash en Windows, el del sistema en Linux).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = path.resolve(__dirname, 'conservar-assets.sh').replace(/\\/g, '/')
const hayBash = spawnSync('bash', ['-c', 'find --version && cp --version'], { encoding: 'utf8' }).status === 0
const DIA = 24 * 60 * 60 * 1000

const carpetas: string[] = []
afterEach(() => {
  for (const c of carpetas.splice(0)) fs.rmSync(c, { recursive: true, force: true })
})

/** Una app con dist/assets: { nombre: días de antigüedad }. */
function app(raiz: string, nombre: string, assets: Record<string, number>, lista?: string[]) {
  const dir = path.join(raiz, nombre)
  fs.mkdirSync(path.join(dir, 'dist', 'assets'), { recursive: true })
  for (const [archivo, dias] of Object.entries(assets)) {
    const f = path.join(dir, 'dist', 'assets', archivo)
    fs.writeFileSync(f, archivo)
    const t = new Date(Date.now() - dias * DIA)
    fs.utimesSync(f, t, t)
  }
  if (lista) fs.writeFileSync(path.join(dir, 'ASSETS'), lista.join('\n') + '\n')
  return dir.replace(/\\/g, '/')
}

function correr(vieja: string, nueva: string) {
  const r = spawnSync('bash', [SCRIPT, vieja, nueva, '7'], { encoding: 'utf8' })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
}
const hay = (dir: string) => fs.readdirSync(path.join(dir, 'dist', 'assets')).sort()
const edadDias = (dir: string, f: string) => (Date.now() - fs.statSync(path.join(dir, 'dist', 'assets', f)).mtimeMs) / DIA

describe.skipIf(!hayBash)('conservar-assets.sh', () => {
  it('conserva TODOS los archivos de la versión en uso aunque se haya compilado hace un mes, y les pone la fecha de hoy', () => {
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-assets-'))
    carpetas.push(raiz)
    // Versión A compilada hace 30 días (tar conserva esa fecha); trae heredados de antes: uno de hace 10 días y otro de 2.
    const vieja = app(raiz, 'app', { 'Costos-A.js': 30, 'index-A.js': 30, 'Flota-V0.js': 10, 'Vivo-V0.js': 2 }, ['Costos-A.js', 'index-A.js'])
    const nueva = app(raiz, 'app.new', { 'Costos-B.js': 0, 'index-B.js': 0 })
    correr(vieja, nueva)
    expect(hay(nueva)).toEqual(['Costos-A.js', 'Costos-B.js', 'Vivo-V0.js', 'index-A.js', 'index-B.js'])
    // Los de A cuentan desde hoy; el heredado conserva su fecha.
    expect(edadDias(nueva, 'Costos-A.js')).toBeLessThan(1)
    expect(edadDias(nueva, 'Vivo-V0.js')).toBeGreaterThan(1.5)
    // La lista de la versión nueva tiene sólo lo suyo (para el próximo deploy).
    expect(fs.readFileSync(path.join(nueva, 'ASSETS'), 'utf8')).toBe('Costos-B.js\nindex-B.js\n')
  })

  it('una versión de antes de esto (sin lista) conserva todo lo que tiene', () => {
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-assets-'))
    carpetas.push(raiz)
    const vieja = app(raiz, 'app', { 'Costos-A.js': 20, 'Flota-A.js': 20 })
    const nueva = app(raiz, 'app.new', { 'Costos-B.js': 0 })
    correr(vieja, nueva)
    expect(hay(nueva)).toEqual(['Costos-A.js', 'Costos-B.js', 'Flota-A.js'])
  })

  it('el primer deploy (sin versión en uso) sólo anota la lista', () => {
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-assets-'))
    carpetas.push(raiz)
    const nueva = app(raiz, 'app.new', { 'Costos-B.js': 0 })
    correr(`${raiz.replace(/\\/g, '/')}/no-existe`, nueva)
    expect(hay(nueva)).toEqual(['Costos-B.js'])
  })
})
