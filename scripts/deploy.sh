#!/usr/bin/env bash
# Sube una versión nueva del TMS al servidor y la reinicia (servicio tms, 127.0.0.1:8099 detrás de nginx:
# https://tms.sebigus.com.ar). Desde Git Bash, en la carpeta del repo o en cualquier lado:
#
#   bash scripts/deploy.sh
#
# Antes, una sola vez: scripts/preparar-servidor.sh y scripts/crear-base.sh (ver docs/deploy.md).
#
# Compila y prueba acá, sube el paquete (web + servidor + migraciones), hace un pg_dump de la base, instala las
# dependencias en una carpeta nueva, cambia de versión y reinicia. Las migraciones las aplica el TMS al arrancar.
# Si la versión nueva no arranca, vuelve sola a la anterior (la base NO se restaura sola: las migraciones suman
# columnas y tablas y la versión anterior anda igual; si hiciera falta, queda impreso el comando para volverla al
# respaldo: sudo /opt/tms/restaurar.sh <respaldo>).
#
# Variables: TMS_HOST (admin@191.239.245.105), TMS_KEY (~/.ssh/id_ed25519), SIN_TESTS=1 (saltea los tests),
# TMS_PERMITIR_PGLITE=1 (deja arrancar sin DATABASE_URL, con la base embebida en /mnt/datos/tms/data: sólo pruebas).
set -euo pipefail

HOST="${TMS_HOST:-admin@191.239.245.105}"
KEY="${TMS_KEY:-$HOME/.ssh/id_ed25519}"
SSH=(ssh -i "$KEY" -o BatchMode=yes "$HOST")

cd "$(dirname "$0")/.."
[ -d "/c/Program Files/nodejs" ] && export PATH="/c/Program Files/nodejs:$PATH"

VERSION="$(git describe --always --dirty 2>/dev/null || echo sin-git)"
if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
  echo "⚠ Hay cambios sin commitear: se sube igual, como $VERSION." >&2
fi

echo "› Compilando ($VERSION)…"
npm run build >/dev/null
if [ "${SIN_TESTS:-0}" != 1 ]; then
  echo "› Probando…"
  npx vitest run --reporter=dot >/dev/null || { echo "✖ Fallan los tests: no se sube nada (SIN_TESTS=1 para saltearlos)." >&2; exit 1; }
fi

T="$(mktemp -d)"
printf '%s\n' "$VERSION" >"$T/VERSION"
PKG="$T/tms-app.tgz"
tar -czf "$PKG" dist dist-server server/db/migrations package.json package-lock.json scripts/conservar-assets.sh -C "$T" VERSION
echo "› Subiendo ($(du -h "$PKG" | cut -f1))…"
scp -q -i "$KEY" -o BatchMode=yes "$PKG" "$HOST:/tmp/tms-app.tgz"
rm -rf "$T"

echo "› Instalando en el servidor…"
# El script va por la entrada estándar adentro de una función que se llama en la última línea: bash la lee entera
# antes de correr nada (si no, un comando que lea la entrada, como npm, se comería el resto del script).
"${SSH[@]}" "PERMITIR_PGLITE=${TMS_PERMITIR_PGLITE:-0}" 'bash -s' <<'REMOTO'
instalar() {
set -euo pipefail
R=/opt/tms
D=/mnt/datos/tms
SALUD=http://127.0.0.1:8099/api/sistema/salud
anda() { curl -fs "$SALUD" >/dev/null; }
esperar() { for _ in $(seq 1 60); do anda && return 0; sleep 1; done; return 1; }

# Lo que tiene que estar antes (scripts/preparar-servidor.sh y scripts/crear-base.sh).
[ -x $R/node/bin/node ] || { echo "✖ Falta $R/node: correr scripts/preparar-servidor.sh." >&2; exit 1; }
[ -f /etc/systemd/system/tms.service ] || { echo "✖ Falta tms.service: correr scripts/preparar-servidor.sh." >&2; exit 1; }
URL=$(sudo -n sed -n "s/^DATABASE_URL=//p" $R/.env | tail -1)
if [ -z "$URL" ] && [ "$PERMITIR_PGLITE" != 1 ]; then
  echo "✖ /opt/tms/.env no tiene DATABASE_URL: correr scripts/crear-base.sh (o TMS_PERMITIR_PGLITE=1 para probar)." >&2
  exit 1
fi

# Copia de la base antes de tocar nada (con el servicio andando: pg_dump saca una foto consistente).
PGBK=""
if [ -n "$URL" ] && sudo -n -u tms psql -X -q -t -A -d "$URL" -c "select 1 from drizzle.__drizzle_migrations limit 1" >/dev/null 2>&1; then
  PGBK="$D/respaldos/deploy-$(date +%Y%m%d-%H%M%S).dump"
  sudo -n -u tms pg_dump -Fc --no-owner -d "$URL" -f "$PGBK"
  echo "  respaldo: $PGBK ($(sudo -n du -h "$PGBK" | cut -f1))"
  sudo -n sh -c "ls -1t $D/respaldos/deploy-*.dump 2>/dev/null | tail -n +31 | xargs -r rm -f"
fi

sudo -n rm -rf $R/app.new $R/app.old
# Se extrae en una carpeta nueva de root y recién después pasa a tms (lo que sigue corre como tms, no como root: la
# app en uso es de tms y root no tiene por qué leer ni copiar nada de ahí).
sudo -n install -d -m 755 -o root -g root $R/app.new
sudo -n tar -xzf /tmp/tms-app.tgz -C $R/app.new
rm -f /tmp/tms-app.tgz
sudo -n chown -R tms:tms $R/app.new
# Lo que corre como tms no puede volver a /home/admin (el cwd de la sesión ssh): find se queja y set -e corta.
cd /tmp
# Las pestañas abiertas desde antes del deploy siguen pidiendo los archivos de la versión en uso (/assets con hash):
# se conservan todos (y los heredados de antes, una semana) para que no den 404 al cambiar de sección.
sudo -n -u tms bash $R/app.new/scripts/conservar-assets.sh $R/app $R/app.new 7
cd $R/app.new
# npm corre como tms con su casa y su caché en el disco de datos: /opt/tms es de root (tms no escribe ahí).
sudo -n install -d -m 700 -o tms -g tms $D/npm
sudo -n -u tms env HOME=$D/npm npm_config_cache=$D/npm/cache PATH=$R/node/bin:/usr/bin:/bin npm ci --omit=dev --no-audit --no-fund --loglevel=error
ANTES=$(cat $R/app/VERSION 2>/dev/null || echo "ninguna")
PRIMERA=0
[ -d $R/app/dist-server ] || PRIMERA=1
if [ $PRIMERA = 1 ]; then sudo -n rm -rf $R/app; else sudo -n mv $R/app $R/app.old; fi
sudo -n mv $R/app.new $R/app
sudo -n install -d -m 700 -o tms -g tms $D/data $D/archivos $D/respaldos
sudo -n systemctl enable tms.service >/dev/null 2>&1
sudo -n systemctl restart tms.service
if esperar; then
  sudo -n rm -rf $R/app.old
  echo "✓ Versión $(cat $R/app/VERSION) andando (antes: $ANTES)."
  sudo -n journalctl -u tms.service --since "2 min ago" --no-pager -o cat | grep -E "⚠|✖" | tail -n 8 || true
  if [ $PRIMERA = 1 ] && sudo -n test -f $D/data/credenciales-iniciales.txt; then
    echo "  Primera vez: los usuarios iniciales están en $D/data/credenciales-iniciales.txt"
    echo "  (verlos con: sudo cat $D/data/credenciales-iniciales.txt — y después borrar el archivo)."
  fi
else
  echo "✖ La versión nueva no arrancó: vuelvo a la anterior." >&2
  sudo -n journalctl -u tms.service -o cat --no-pager -n 30 >&2
  sudo -n systemctl stop tms.service
  sudo -n rm -rf $R/app.failed
  sudo -n mv $R/app $R/app.failed
  if [ -d $R/app.old ]; then
    sudo -n mv $R/app.old $R/app
    if [ -n "$PGBK" ]; then
      echo "  La base quedó como la dejó la versión nueva (la anterior anda igual). Si hiciera falta volverla al respaldo" >&2
      echo "  de antes del deploy (arma una base nueva con el respaldo, la cambia por la actual y reinicia el TMS):" >&2
      echo "    sudo /opt/tms/restaurar.sh $PGBK" >&2
    fi
    sudo -n systemctl start tms.service
    if esperar; then echo "  La versión anterior ($ANTES) quedó andando." >&2
    else echo "  ⚠ La versión anterior TAMPOCO arrancó: revisar con sudo journalctl -u tms -n 100" >&2; fi
  else
    echo "  Era la primera instalación: no hay versión anterior. Lo que no arrancó quedó en $R/app.failed." >&2
  fi
  exit 1
fi
}
instalar </dev/null
REMOTO

# Desde afuera (nginx + certificado). Si todavía no están, sólo avisa.
if curl -fsS --max-time 10 https://tms.sebigus.com.ar/api/sistema/salud >/dev/null 2>&1; then
  echo "  https://tms.sebigus.com.ar ✓"
else
  echo "  ⚠ https://tms.sebigus.com.ar no responde todavía (¿falta el bloque de nginx o el certificado? ver docs/deploy.md)."
fi
