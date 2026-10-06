/**
 * Los comandos de package.json apuntan a archivos que existen (`npm run sync` apuntaba a un
 * server/cli/sync.ts que nunca existió).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const raiz = path.resolve(__dirname, '..')
const paquete = JSON.parse(fs.readFileSync(path.join(raiz, 'package.json'), 'utf8')) as { scripts: Record<string, string> }

function existe(relativo: string): boolean {
  if (!relativo.includes('*')) return fs.existsSync(path.join(raiz, relativo))
  const dir = path.join(raiz, path.dirname(relativo))
  const patron = new RegExp('^' + path.basename(relativo).replace(/[.]/g, '\\.').replace(/\*/g, '.*') + '$')
  return fs.existsSync(dir) && fs.readdirSync(dir).some((f) => patron.test(f))
}

describe('package.json', () => {
  it('cada archivo del repo que nombra un comando existe', () => {
    const faltan: string[] = []
    for (const [nombre, comando] of Object.entries(paquete.scripts)) {
      for (const [archivo] of comando.matchAll(/(?<![\w/-])(?:server|scripts|shared|src)\/[\w./*-]+\.(?:ts|tsx|js|sh)\b/g)) {
        if (!existe(archivo)) faltan.push(`npm run ${nombre} → ${archivo}`)
      }
    }
    expect(faltan).toEqual([])
  })
})
