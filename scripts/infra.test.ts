/**
 * Lo que tienen que cumplir los scripts del servidor (no se pueden correr acá: piden systemd, sudo y
 * PostgreSQL). Cada regla es un problema que pasó o que se encontró revisando.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const raiz = path.resolve(__dirname, '..')
const leer = (f: string) => fs.readFileSync(path.join(raiz, f), 'utf8')
/** Sin los comentarios (lo que de verdad se ejecuta). */
const codigo = (f: string) =>
  leer(f)
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n')
const hayBash = spawnSync('bash', ['-c', 'true']).status === 0

describe('scripts del servidor', () => {
  it.skipIf(!hayBash)('todos tienen la sintaxis bien (bash -n)', () => {
    const scripts = ['scripts', 'scripts/osrm', 'infra/servidor'].flatMap((d) =>
      fs
        .readdirSync(path.join(raiz, d))
        .filter((f) => f.endsWith('.sh'))
        .map((f) => `${d}/${f}`),
    )
    for (const s of scripts) {
      const r = spawnSync('bash', ['-n', path.join(raiz, s).replace(/\\/g, '/')], { encoding: 'utf8' })
      expect(r.stderr, s).toBe('')
    }
  })

  it('volver la base atrás: nunca pg_restore --clean sobre la base en uso, sino una base nueva en una transacción', () => {
    for (const f of ['scripts/deploy.sh', 'infra/servidor/respaldo.sh', 'infra/servidor/restaurar.sh', 'docs/deploy.md']) {
      const recomendado = leer(f)
        .split('\n')
        .filter((l) => /pg_restore\b.*--clean/.test(l) && !/\bNO\b|\*\*No\*\*/.test(l))
      expect(recomendado, f).toEqual([])
    }
    const restaurar = codigo('infra/servidor/restaurar.sh')
    expect(restaurar).toMatch(/create database \$NUEVA/)
    expect(restaurar).toMatch(/pg_restore --no-owner --exit-on-error --single-transaction/)
    expect(restaurar).toMatch(/alter database tms rename to \$ANTES/)
    expect(codigo('scripts/deploy.sh')).toContain('sudo /opt/tms/restaurar.sh $PGBK')
    expect(codigo('infra/servidor/preparar.sh')).toContain('/opt/tms/restaurar.sh')
  })

  it('el deploy conserva los archivos de la versión en uso sin mirar cuándo se compilaron', () => {
    const deploy = codigo('scripts/deploy.sh')
    expect(deploy).toContain('scripts/conservar-assets.sh')
    expect(deploy).toMatch(/tar -czf "\$PKG" [^\n]*scripts\/conservar-assets\.sh/)
    expect(deploy).not.toMatch(/-mtime/)
  })
})
