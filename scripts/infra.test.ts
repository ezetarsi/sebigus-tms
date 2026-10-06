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
    expect(restaurar).toMatch(/renombrar tms "\$ANTES"/)
    // Lo que pasa si falla en el medio del cambio se prueba corriendo el script: scripts/restaurar.test.ts.
    expect(restaurar).toMatch(/trap al_salir EXIT/)
    expect(codigo('scripts/deploy.sh')).toContain('sudo /opt/tms/restaurar.sh $PGBK')
    expect(codigo('infra/servidor/preparar.sh')).toContain('/opt/tms/restaurar.sh')
  })

  it('lo que root ejecuta o reescribe con sudo no está en carpetas de tms ni se puede cambiar por un enlace', () => {
    const preparar = codigo('infra/servidor/preparar.sh')
    // /opt/tms y /mnt/datos/tms de root (el dueño de una carpeta puede reemplazar cualquier archivo de adentro).
    expect(preparar).toMatch(/install -d -m 755 -o root -g root \/opt\/tms \/mnt\/datos\/tms\n/)
    expect(preparar).not.toMatch(/-o tms -g tms \/opt\/tms(\s|$)/)
    expect(preparar).not.toMatch(/-o tms -g tms \/mnt\/datos\/tms(\s|$)/)
    expect(preparar).not.toMatch(/chown -R tms:tms \/opt\/tms\/node/)
    // El .env: root:tms 640, nunca de tms, nunca siguiendo un enlace.
    for (const f of ['infra/servidor/preparar.sh', 'infra/servidor/cargar-variable.sh', 'scripts/crear-base.sh']) {
      const c = codigo(f)
      expect(c, f).not.toMatch(/chown (-h )?tms:tms [^\n]*(\.env|\$E|\\\$E)/)
      expect(c, f).not.toMatch(/-m 600 -o tms -g tms [^\n]*\.env|install -m 600 -o tms -g tms \/dev\/null "\$E"/)
      expect(c, f).toMatch(/\[ -L [^\]]*(\.env|\$E)/)
      expect(c, f).toMatch(/chown -h root:tms/)
    }
    // El npm ci del deploy (corre los scripts de instalación de las dependencias como tms) no usa /opt/tms de casa.
    const deploy = codigo('scripts/deploy.sh')
    expect(deploy).not.toMatch(/HOME=\$R\b/)
    expect(deploy).toMatch(/sudo -n -u tms bash \$R\/app\.new\/scripts\/conservar-assets\.sh/)
  })

  it('otra versión de OSRM no se pone en uso antes de tener un mapa armado y probado con ella', () => {
    const servidor = codigo('scripts/osrm/servidor.sh')
    // Con un mapa de otra versión, el programa nuevo queda pendiente (no se cambia "actual" de una).
    expect(servidor).toMatch(/if \[ -e "\$B\/actual\/mapa\.osrm\.mldgr" \] && \[ -n "\$EN_USO" \] && \[ "\$EN_USO" != "\$OSRM_VERSION" \]; then\n\s+ln -sfn "\$OSRM_VERSION" "\$B\/programa\/pendiente\.nuevo"/)
    expect(servidor).not.toMatch(/rm -rf \/opt\/osrm\.viejo|rm -rf "\$B\/programa"\s/)
    // actualizar.sh arma con la pendiente y cambia programa y mapa juntos (y vuelve los dos si falla).
    const actualizar = codigo('scripts/osrm/actualizar.sh')
    expect(actualizar).toMatch(/if \[ -x "\$PENDIENTE\/osrm-routed" \]; then PROGRAMA="\$PENDIENTE"/)
    expect(actualizar).toMatch(/mv -T "\$PENDIENTE" "\$B\/programa\/actual"\nsystemctl restart osrm\.service/)
    expect(actualizar).toMatch(/ln -sfn "\$PROGRAMA_ANTERIOR" "\$B\/programa\/actual\.nuevo"/)
  })

  it('el deploy conserva los archivos de la versión en uso sin mirar cuándo se compilaron', () => {
    const deploy = codigo('scripts/deploy.sh')
    expect(deploy).toContain('scripts/conservar-assets.sh')
    expect(deploy).toMatch(/tar -czf "\$PKG" [^\n]*scripts\/conservar-assets\.sh/)
    expect(deploy).not.toMatch(/-mtime/)
  })
})
