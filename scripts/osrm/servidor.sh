#!/bin/bash
# Instala el OSRM propio del TMS en el servidor (lo corre scripts/osrm/instalar.sh con sudo; repetirlo no rompe nada).
# SIN compilar y SIN apt: usa los binarios ya armados que publica Project-OSRM para Linux.
#
#   - usuario de sistema osrm (sin login) y /mnt/datos/tms/osrm (todo en el disco de datos)
#   - baja OSRM $OSRM_VERSION ya compilado (release de GitHub, ~7,7 MB; verifica el SHA-256) y sus perfiles (paquete
#     npm @project-osrm/osrm, verifica el SHA-256) en /mnt/datos/tms/osrm/programa/<versión>; los binarios traen su
#     libtbb.so.12 en la misma carpeta (LD_LIBRARY_PATH) y el resto enlazado estático. Los de v6 y v26 NO sirven acá:
#     piden glibc 2.38 o más y Debian 12 tiene la 2.36.
#   - /opt/osrm/actualizar.sh (arma el mapa vial) y las unidades osrm.service y osrm-actualizar.{service,timer}
#   - arma el primer mapa (~5–10 min) y deja OSRM andando en 127.0.0.1:5000
#
# Variables: OSRM_VERSION (v5.27.1), OSRM_SHA256 y OSRM_PERFILES_SHA256 (los de v5.27.1; con otra versión hay que
# pasarlos), HILOS (4).
set -euo pipefail
ORIGEN="${1:?Uso: servidor.sh <carpeta con actualizar.sh, tms.lua y las unidades>}"
OSRM_VERSION="${OSRM_VERSION:-v5.27.1}"
HILOS="${HILOS:-4}"
if [ "$OSRM_VERSION" = v5.27.1 ]; then
  OSRM_SHA256="${OSRM_SHA256:-a77a2cada900ecb0725a776dc6317a0c8312c5e49ec8b20776d06ffb90f356f8}"
  OSRM_PERFILES_SHA256="${OSRM_PERFILES_SHA256:-f5d12a8f96ac8136e5e1747793cde150a54c6d702c195507e58303d18706831d}"
fi
: "${OSRM_SHA256:?Con otra OSRM_VERSION hay que pasar OSRM_SHA256 (sha256sum del .tar.gz de la release)}"
: "${OSRM_PERFILES_SHA256:?Con otra OSRM_VERSION hay que pasar OSRM_PERFILES_SHA256 (sha256sum del .tgz de npm)}"
URL_BINARIOS="https://github.com/Project-OSRM/osrm-backend/releases/download/$OSRM_VERSION/node_osrm-$OSRM_VERSION-node-v108-linux-x64-Release.tar.gz"
URL_PERFILES="https://registry.npmjs.org/@project-osrm/osrm/-/osrm-${OSRM_VERSION#v}.tgz"
B=/mnt/datos/tms/osrm
P="$B/programa/$OSRM_VERSION"
log() { echo "[$(date '+%F %T')] $*"; }
como() { setpriv --reuid=osrm --regid=osrm --init-groups -- "$@"; }

[ "$(id -u)" = 0 ] || { echo "✖ Correlo con sudo." >&2; exit 1; }
mountpoint -q /mnt/datos || { echo "✖ /mnt/datos no está montado." >&2; exit 1; }
for f in actualizar.sh tms.lua osrm.service osrm-actualizar.service osrm-actualizar.timer; do
  [ -f "$ORIGEN/$f" ] || { echo "✖ Falta $ORIGEN/$f." >&2; exit 1; }
done
for c in curl tar sha256sum md5sum setpriv ionice python3; do
  command -v "$c" >/dev/null || { echo "✖ Falta el comando $c (no se instala nada con apt: avisá)." >&2; exit 1; }
done

log "Usuario osrm y carpetas"
id osrm >/dev/null 2>&1 || useradd --system --home-dir "$B" --no-create-home --shell /usr/sbin/nologin --user-group osrm
install -d -m 755 /mnt/datos/tms
install -d -m 755 -o root -g root "$B" "$B/programa"
install -d -m 755 -o osrm -g osrm "$B/pbf" "$B/versiones"

# Los programas son de root (osrm sólo los ejecuta: no los puede cambiar); los datos, de osrm.
if [ -x "$P/osrm-routed" ] && [ -f "$P/perfiles/car.lua" ]; then
  log "OSRM $OSRM_VERSION ya está bajado en $P."
else
  log "Bajando OSRM $OSRM_VERSION ya compilado (sin compilar nada)…"
  T="$(mktemp -d)"
  trap 'rm -rf "$T"' EXIT
  curl -fsSL --retry 3 --retry-delay 10 -o "$T/osrm.tar.gz" "$URL_BINARIOS"
  echo "$OSRM_SHA256  $T/osrm.tar.gz" | sha256sum -c --quiet - || { echo "✖ El SHA-256 de los binarios no coincide: no instalo nada." >&2; exit 1; }
  curl -fsSL --retry 3 --retry-delay 10 -o "$T/perfiles.tgz" "$URL_PERFILES"
  echo "$OSRM_PERFILES_SHA256  $T/perfiles.tgz" | sha256sum -c --quiet - || { echo "✖ El SHA-256 de los perfiles no coincide: no instalo nada." >&2; exit 1; }
  install -d -m 755 "$T/nuevo" "$T/npm"
  tar -xzf "$T/osrm.tar.gz" -C "$T"
  tar -xzf "$T/perfiles.tgz" -C "$T/npm"
  for b in osrm-extract osrm-partition osrm-customize osrm-contract osrm-routed; do install -m 755 "$T/binding/$b" "$T/nuevo/$b"; done
  for l in "$T"/binding/libtbb*.so*; do install -m 644 "$l" "$T/nuevo/"; done
  cp -r "$T/npm/package/profiles" "$T/nuevo/perfiles"
  printf '%s\n' "$OSRM_VERSION" >"$T/nuevo/VERSION"
  chown -R root:root "$T/nuevo"
  chmod -R go-w "$T/nuevo"
  rm -rf "$P.nuevo"
  mv "$T/nuevo" "$P.nuevo"
  # Que arranque en esta máquina (glibc 2.36) antes de dejarlo.
  V=$(como env LD_LIBRARY_PATH="$P.nuevo" "$P.nuevo/osrm-routed" --version 2>&1) || { echo "✖ osrm-routed no arranca en este servidor: $V" >&2; rm -rf "$P.nuevo"; exit 1; }
  rm -rf "$P"
  mv "$P.nuevo" "$P"
  rm -rf "$T"
  trap - EXIT
  log "OSRM $V en $P."
fi
install -m 644 -o root -g root "$ORIGEN/tms.lua" "$P/perfiles/tms.lua"
como env LD_LIBRARY_PATH="$P" "$P/osrm-routed" --version >/dev/null
# Con un mapa ya armado por OTRA versión, los programas nuevos no lo pueden leer (OSRM controla la versión de los
# datos): "actual" no se toca todavía. Queda como "pendiente" y actualizar.sh arma el mapa con la versión nueva, lo
# prueba en otro puerto y recién ahí cambia programa y mapa juntos (si falla, sigue andando el de antes). Los
# programas de cada versión quedan en programa/<versión> para poder volver.
EN_USO=$(readlink "$B/programa/actual" 2>/dev/null || true)
if [ -e "$B/actual/mapa.osrm.mldgr" ] && [ -n "$EN_USO" ] && [ "$EN_USO" != "$OSRM_VERSION" ]; then
  ln -sfn "$OSRM_VERSION" "$B/programa/pendiente.nuevo"
  mv -T "$B/programa/pendiente.nuevo" "$B/programa/pendiente"
  log "OSRM $EN_USO sigue en uso hasta que el mapa esté armado y probado con $OSRM_VERSION."
else
  ln -sfn "$OSRM_VERSION" "$B/programa/actual.nuevo"
  mv -T "$B/programa/actual.nuevo" "$B/programa/actual"
  rm -f "$B/programa/pendiente"
fi

log "Script de actualización y systemd"
install -d -m 755 -o root -g root /opt/osrm
install -m 755 -o root -g root "$ORIGEN/actualizar.sh" /opt/osrm/actualizar.sh
[ -f /opt/osrm/actualizar.env ] || printf '# Ajustes de /opt/osrm/actualizar.sh (ver docs/deploy.md): OSRM_PBF_URL, OSRM_BBOX, HILOS.\nHILOS=%s\n' "$HILOS" >/opt/osrm/actualizar.env
for u in osrm.service osrm-actualizar.service osrm-actualizar.timer; do
  install -m 644 -o root -g root "$ORIGEN/$u" "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable osrm.service osrm-actualizar.timer >/dev/null 2>&1
systemctl start osrm-actualizar.timer

if [ -e "$B/actual/mapa.osrm.mldgr" ] && [ "$(cat "$B/actual/VERSION_OSRM" 2>/dev/null)" = "$OSRM_VERSION" ]; then
  systemctl restart osrm.service
  log "Ya había un mapa armado con esta versión: OSRM reiniciado."
else
  log "Armando el mapa (baja Argentina de Geofabrik, recorta el AMBA y lo procesa con MLD; prioridad baja)…"
  if ! systemctl start osrm-actualizar.service; then
    journalctl -u osrm-actualizar -n 40 --no-pager -o cat >&2
    [ -L "$B/programa/pendiente" ] && echo "  OSRM $EN_USO sigue andando con su mapa; $OSRM_VERSION quedó pendiente (se reintenta con osrm-actualizar)." >&2
    exit 1
  fi
fi

for _ in $(seq 1 60); do curl -fs "http://127.0.0.1:5000/route/v1/driving/-58.3816,-34.6037;-58.4183,-34.6466?overview=false" >/dev/null && break; sleep 1; done
R=$(curl -fsS "http://127.0.0.1:5000/route/v1/driving/-58.3816,-34.6037;-58.4183,-34.6466?overview=false") || { echo "✖ OSRM no responde en 127.0.0.1:5000: sudo journalctl -u osrm -n 50" >&2; exit 1; }
python3 -c 'import json,sys; r=json.loads(sys.argv[1])["routes"][0]; print("✓ OSRM andando: Obelisco → Pompeya %.1f km, %d min (sin tráfico)." % (r["distance"]/1000, round(r["duration"]/60)))' "$R"
