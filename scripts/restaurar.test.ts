/**
 * infra/servidor/restaurar.sh (el de emergencia: volver la base a un respaldo). Corre el script de
 * verdad con bash, con sudo, psql, pg_restore, systemctl y curl de mentira: psql lleva la lista de
 * bases y puede fallar a propósito, systemctl lleva si el TMS y el respaldo de cada hora están
 * andando. Lo que importa: si algo falla en el medio del cambio, el TMS no queda frenado ni sin base `tms`.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = path.resolve(__dirname, '..', 'infra', 'servidor', 'restaurar.sh').replace(/\\/g, '/')
const hayBash = spawnSync('bash', ['-c', 'grep --version && sed --version && mktemp --version'], { encoding: 'utf8' }).status === 0

const DE_MENTIRA: Record<string, string> = {
  id: 'echo 0',
  sleep: 'exit 0',
  curl: 'exit 0',
  sudo: '[ "$1" = -u ] && shift 2\nexec "$@"',
  pg_restore: `echo "pg_restore $*" >>"$ESTADO/registro"
for a in "$@"; do
  if [ "$a" = -l ]; then
    printf '%s\\n' ';' '1; 3079 16384 EXTENSION - plpgsql' '2; 0 0 COMMENT - EXTENSION plpgsql' '215; 1259 16390 TABLE public jornadas tms'
    exit 0
  fi
done
exit "\${FALLA_RESTORE:-0}"`,
  psql: `sql=""
while [ $# -gt 0 ]; do if [ "$1" = -c ]; then sql="$2"; shift; fi; shift; done
echo "psql $sql" >>"$ESTADO/registro"
if [ -n "\${FALLA_SQL:-}" ] && printf '%s' "$sql" | grep -qE "$FALLA_SQL"; then
  n=$(cat "$ESTADO/fallas" 2>/dev/null || echo 0)
  if [ -z "\${FALLA_VECES:-}" ] || [ "$n" -lt "$FALLA_VECES" ]; then
    echo $((n + 1)) >"$ESTADO/fallas"
    echo "ERROR: database is being accessed by other users ($sql)" >&2
    exit 1
  fi
fi
B="$ESTADO/bases"
case "$sql" in
  "drop database if exists "*) n="\${sql#drop database if exists }"; { grep -vx "$n" "$B" || true; } >"$B.n"; mv "$B.n" "$B" ;;
  "create database "*) set -- $sql; echo "$3" >>"$B" ;;
  "alter database "*" rename to "*)
    set -- $sql
    grep -qx "$3" "$B" || { echo "ERROR: no existe la base $3" >&2; exit 1; }
    grep -qx "$6" "$B" && { echo "ERROR: ya existe la base $6" >&2; exit 1; }
    sed -i "s/^$3\\$/$6/" "$B" ;;
esac
exit 0`,
  systemctl: `echo "systemctl $*" >>"$ESTADO/registro"
case "$1 $2" in
  "is-active --quiet") [ "$(cat "$ESTADO/$3")" = andando ]; exit ;;
  "stop "*) for u in "\${@:2}"; do echo frenado >"$ESTADO/$u"; done ;;
  "start "*) for u in "\${@:2}"; do echo andando >"$ESTADO/$u"; done ;;
esac
exit 0`,
}

const carpetas: string[] = []
afterEach(() => {
  for (const c of carpetas.splice(0)) fs.rmSync(c, { recursive: true, force: true })
})

function restaurar(fallas: { sql?: string; veces?: number; restore?: number } = {}) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-restaurar-'))
  carpetas.push(raiz)
  const stubs = path.join(raiz, 'bin')
  const estado = path.join(raiz, 'estado')
  fs.mkdirSync(stubs)
  fs.mkdirSync(estado)
  for (const [nombre, cuerpo] of Object.entries(DE_MENTIRA)) fs.writeFileSync(path.join(stubs, nombre), `#!/bin/bash\n${cuerpo}\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(estado, 'bases'), 'postgres\ntms\n')
  fs.writeFileSync(path.join(estado, 'tms.service'), 'andando\n')
  fs.writeFileSync(path.join(estado, 'tms-respaldo.timer'), 'andando\n')
  fs.writeFileSync(path.join(estado, 'tms-respaldo.service'), 'frenado\n')
  fs.writeFileSync(path.join(estado, 'registro'), '')
  const dump = path.join(raiz, 'deploy-20261005-101500.dump')
  fs.writeFileSync(dump, 'PGDMP')
  const posix = (p: string) => p.replace(/\\/g, '/')
  const r = spawnSync('bash', ['-c', 'PATH="$(cd "$1" && pwd):$PATH"; shift; exec bash "$@"', '_', posix(stubs), SCRIPT, posix(dump)], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ESTADO: posix(estado),
      FALLA_SQL: fallas.sql ?? '',
      FALLA_VECES: fallas.veces != null ? String(fallas.veces) : '',
      FALLA_RESTORE: String(fallas.restore ?? 0),
    },
  })
  const leer = (f: string) => fs.readFileSync(path.join(estado, f), 'utf8').trim()
  return {
    codigo: r.status,
    error: r.stderr,
    bases: leer('bases').split('\n').sort(),
    tms: leer('tms.service'),
    respaldo: leer('tms-respaldo.timer'),
    registro: leer('registro').split('\n'),
  }
}

describe.skipIf(!hayBash)('restaurar.sh', () => {
  it('sale bien: la restaurada queda como tms, la de antes guardada, el TMS y el respaldo de cada hora andando', () => {
    const r = restaurar()
    expect(r.error).toBe('')
    expect(r.codigo).toBe(0)
    expect(r.bases).toEqual(['postgres', 'tms', expect.stringMatching(/^tms_antes_\d{8}_\d{6}$/)])
    expect(r.tms).toBe('andando')
    expect(r.respaldo).toBe('andando')
    // El respaldo de cada hora se apaga ANTES de frenar el TMS y renombrar (si no, su pg_dump puede frenar el rename).
    const i = (que: string) => r.registro.findIndex((l) => l.startsWith(que))
    expect(i('systemctl stop tms-respaldo.timer')).toBeGreaterThanOrEqual(0)
    expect(i('systemctl stop tms-respaldo.timer')).toBeLessThan(i('psql alter database tms rename'))
  })

  it('si el respaldo no se puede restaurar, no frena nada ni toca la base en uso', () => {
    const r = restaurar({ restore: 1 })
    expect(r.codigo).toBe(1)
    expect(r.bases).toEqual(['postgres', 'tms'])
    expect(r.registro).not.toContain('systemctl stop tms.service')
    expect(r.tms).toBe('andando')
    expect(r.respaldo).toBe('andando')
  })

  it('alguien que reconecta frena el primer rename una vez: reintenta y sale bien', () => {
    const r = restaurar({ sql: '^alter database tms rename', veces: 1 })
    expect(r.codigo).toBe(0)
    expect(r.error).toMatch(/reintento 1 de 5/)
    expect(r.bases.filter((b) => b.startsWith('tms_antes_'))).toHaveLength(1)
    expect(r.tms).toBe('andando')
  })

  it('si no se puede renombrar la base en uso, vuelve a arrancar el TMS con ella (antes quedaba frenado)', () => {
    const r = restaurar({ sql: '^alter database tms rename' })
    expect(r.codigo).not.toBe(0)
    expect(r.error).toMatch(/vuelvo a dejar todo como estaba/)
    expect(r.bases).toEqual(['postgres', 'tms'])
    expect(r.tms).toBe('andando')
    expect(r.respaldo).toBe('andando')
  })

  it('si falla el segundo rename, la base de antes vuelve a llamarse tms y el TMS arranca (antes quedaba sin base tms)', () => {
    const r = restaurar({ sql: '^alter database tms_restaurando rename' })
    expect(r.codigo).not.toBe(0)
    expect(r.bases).toEqual(['postgres', 'tms'])
    expect(r.registro.some((l) => /^psql alter database tms_antes_\d+_\d+ rename to tms$/.test(l))).toBe(true)
    expect(r.tms).toBe('andando')
    expect(r.respaldo).toBe('andando')
  })
})
