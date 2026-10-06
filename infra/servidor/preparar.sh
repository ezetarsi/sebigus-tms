#!/bin/bash
# Prepara el servidor para el TMS (una sola vez; correrlo de nuevo no rompe nada). Lo sube y lo corre
# scripts/preparar-servidor.sh desde la PC; a mano: sudo bash preparar.sh <carpeta con infra/>.
#
# Qué hace:
#   - usuario de sistema `tms` (sin login) y /opt/tms (app, node, .env, scripts)
#   - Dueños: /opt/tms, /mnt/datos/tms, Node y los scripts son de root; tms sólo escribe en la app (la cambia el
#     deploy), en /mnt/datos/tms/{data,archivos,respaldos,npm} y lee el .env por grupo. Así lo que corre como tms
#     (el npm ci del deploy, usuarios.sh) no puede cambiar ni reemplazar lo que root ejecuta o reescribe con sudo.
#   - Node en /opt/tms/node (copia del de /opt/pizarra o /opt/walden-erp si es >= 22.13; si no, lo baja de nodejs.org
#     y verifica el SHA-256)
#   - /mnt/datos/tms/{data,archivos,respaldos} (disco de datos de 1 TB; el del sistema tiene 30 GB)
#   - /opt/tms/.env desde .env.ejemplo si no existe (root:tms 640). Si existe, NO cambia lo que tiene (sí los permisos).
#   - /opt/tms/cargar-variable.sh, /opt/tms/respaldo.sh, /opt/tms/restaurar.sh y /opt/tms/usuarios.sh
#   - tms.service, tms-respaldo.service y tms-respaldo.timer (habilita el timer; el servicio lo habilita el deploy)
#
# Qué NO hace: nginx ni certificados (ver docs/deploy.md), la base (scripts/crear-base.sh), la app (scripts/deploy.sh).
set -euo pipefail
ORIGEN="${1:-$(cd "$(dirname "$0")/../.." && pwd)}"
NODE_VERSION="${NODE_VERSION:-24.19.0}"
[ "$(id -u)" = 0 ] || { echo "✖ Correlo con sudo." >&2; exit 1; }
[ -f "$ORIGEN/infra/systemd/tms.service" ] || { echo "✖ No encuentro infra/systemd/tms.service en $ORIGEN." >&2; exit 1; }
mountpoint -q /mnt/datos || { echo "✖ /mnt/datos no está montado: el TMS guarda ahí la base y las fotos." >&2; exit 1; }

echo "› Usuario tms"
if ! id tms >/dev/null 2>&1; then
  useradd --system --home-dir /opt/tms --shell /usr/sbin/nologin --user-group tms
fi
# Las carpetas donde root ejecuta o reescribe cosas son de root: el dueño de una carpeta puede renombrar y reemplazar
# cualquier archivo de adentro (aunque sea de root), y un enlace en lugar del .env haría que root escriba otro archivo.
install -d -m 755 -o root -g root /opt/tms /mnt/datos/tms
chown root:root /opt/tms /mnt/datos/tms
chmod 755 /opt/tms /mnt/datos/tms
install -d -m 755 -o tms -g tms /opt/tms/app
install -d -m 700 -o tms -g tms /mnt/datos/tms/data /mnt/datos/tms/archivos /mnt/datos/tms/respaldos /mnt/datos/tms/npm
# La caché de npm de antes (HOME=/opt/tms): ahora va en /mnt/datos/tms/npm.
rm -rf /opt/tms/.npm

echo "› Node"
version_ok() { # $1 = binario de node; ok si es >= 22.13
  local v
  v=$("$1" -v 2>/dev/null | tr -d v) || return 1
  local ma mi
  ma=${v%%.*}
  mi=${v#*.}
  mi=${mi%%.*}
  [ "$ma" -gt 22 ] || { [ "$ma" -eq 22 ] && [ "$mi" -ge 13 ]; }
}
if [ -x /opt/tms/node/bin/node ] && version_ok /opt/tms/node/bin/node; then
  echo "  ya está: $(/opt/tms/node/bin/node -v)"
else
  COPIADO=""
  for otro in /opt/pizarra/node /opt/walden-erp/node; do
    if [ -x "$otro/bin/node" ] && version_ok "$otro/bin/node"; then
      rm -rf /opt/tms/node.nuevo
      cp -a "$otro" /opt/tms/node.nuevo
      COPIADO="$otro"
      break
    fi
  done
  if [ -z "$COPIADO" ]; then
    T=$(mktemp -d)
    ARCH=linux-x64
    ARCHIVO="node-v$NODE_VERSION-$ARCH.tar.xz"
    curl -fsSL -o "$T/$ARCHIVO" "https://nodejs.org/dist/v$NODE_VERSION/$ARCHIVO"
    curl -fsSL -o "$T/SHASUMS256.txt" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
    (cd "$T" && grep " $ARCHIVO\$" SHASUMS256.txt | sha256sum -c -) || { echo "✖ El SHA-256 de Node no coincide." >&2; exit 1; }
    mkdir -p /opt/tms/node.nuevo
    tar -xJf "$T/$ARCHIVO" -C /opt/tms/node.nuevo --strip-components=1
    rm -rf "$T"
    COPIADO="nodejs.org v$NODE_VERSION"
  fi
  chown -R root:root /opt/tms/node.nuevo
  chmod -R go-w /opt/tms/node.nuevo
  rm -rf /opt/tms/node
  mv /opt/tms/node.nuevo /opt/tms/node
  echo "  $(/opt/tms/node/bin/node -v) (de $COPIADO)"
fi
# tms sólo lo ejecuta (las instalaciones de antes lo dejaban de tms).
chown -R root:root /opt/tms/node
chmod -R go-w /opt/tms/node

echo "› .env"
# root:tms 640: systemd lo lee como root; respaldo.sh y usuarios.sh (como tms) lo leen por grupo; sólo root lo cambia.
[ -L /opt/tms/.env ] && { echo "✖ /opt/tms/.env es un enlace: no lo toco (revisar a mano quién lo puso)." >&2; exit 1; }
if [ -f /opt/tms/.env ]; then
  echo "  /opt/tms/.env ya existe: no cambio lo que tiene."
else
  install -m 640 -o root -g tms "$ORIGEN/.env.ejemplo" /opt/tms/.env
  echo "  /opt/tms/.env creado desde .env.ejemplo (completar con cargar-variable.sh y scripts/crear-base.sh)."
fi
chown -h root:tms /opt/tms/.env
chmod 640 /opt/tms/.env
for f in /opt/tms/env.antes-*; do
  if [ -f "$f" ] && [ ! -L "$f" ]; then chown -h root:tms "$f"; chmod 640 "$f"; fi
done

echo "› Scripts del servidor"
install -m 755 -o root -g root "$ORIGEN/infra/servidor/cargar-variable.sh" /opt/tms/cargar-variable.sh
install -m 755 -o root -g root "$ORIGEN/infra/servidor/respaldo.sh" /opt/tms/respaldo.sh
install -m 755 -o root -g root "$ORIGEN/infra/servidor/restaurar.sh" /opt/tms/restaurar.sh
install -m 755 -o root -g root "$ORIGEN/infra/servidor/usuarios.sh" /opt/tms/usuarios.sh

echo "› systemd"
for u in tms.service tms-respaldo.service tms-respaldo.timer; do
  install -m 644 -o root -g root "$ORIGEN/infra/systemd/$u" "/etc/systemd/system/$u"
done
systemctl daemon-reload
# tms.service se habilita en el primer deploy (sin la app, al reiniciar el servidor quedaría reintentando).
systemctl enable --now tms-respaldo.timer >/dev/null
echo "✓ Servidor preparado. Sigue: scripts/crear-base.sh y scripts/deploy.sh (ver docs/deploy.md)."
