#!/bin/bash
# Instala el OSRM propio del TMS en el servidor (lo corre scripts/osrm/instalar.sh con sudo; repetirlo no rompe nada).
#
#   - paquetes de Debian para compilar OSRM (los mismos que usa la imagen oficial de OSRM sobre bookworm: Debian 12
#     no trae OSRM empaquetado y en el servidor no hay Docker) y osmium-tool para recortar el AMBA
#   - compila OSRM $OSRM_VERSION en /mnt/datos/osrm/compilar (disco de datos) y lo instala en /opt/osrm
#     (sólo si no está esa versión; tarda ~30 min con 4 núcleos y prioridad baja)
#   - usuario de sistema osrm; /mnt/datos/osrm (datos); /opt/osrm/actualizar.sh
#   - osrm.service (127.0.0.1:5000) y osrm-actualizar.{service,timer} (domingos 04:30)
#   - arma el primer mapa (~10 min) y deja OSRM andando
set -euo pipefail
ORIGEN="${1:?Uso: servidor.sh <carpeta con actualizar.sh y las unidades>}"
OSRM_VERSION="${OSRM_VERSION:-v6.0.0}"
HILOS="${HILOS:-4}"
B=/mnt/datos/osrm
log() { echo "[$(date '+%F %T')] $*"; }

[ "$(id -u)" = 0 ] || { echo "✖ Correlo con sudo." >&2; exit 1; }
mountpoint -q /mnt/datos || { echo "✖ /mnt/datos no está montado." >&2; exit 1; }
for f in actualizar.sh osrm.service osrm-actualizar.service osrm-actualizar.timer; do
  [ -f "$ORIGEN/$f" ] || { echo "✖ Falta $ORIGEN/$f." >&2; exit 1; }
done

log "Usuario osrm y carpetas"
id osrm >/dev/null 2>&1 || useradd --system --home-dir "$B" --no-create-home --shell /usr/sbin/nologin --user-group osrm
install -d -m 755 -o osrm -g osrm "$B" "$B/pbf" "$B/versiones"

log "Paquetes"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends --no-install-suggests \
  ca-certificates curl git cmake make g++ gcc pkg-config python3 osmium-tool \
  libboost-date-time1.81-dev libboost-iostreams1.81-dev libboost-program-options1.81-dev \
  libboost-thread1.81-dev libboost-test1.81-dev \
  libbz2-dev liblua5.4-dev lua5.4 libtbb-dev libxml2-dev libzip-dev zlib1g-dev libexpat1-dev >/dev/null

if [ "$(cat /opt/osrm/VERSION 2>/dev/null || true)" = "$OSRM_VERSION" ] && [ -x /opt/osrm/bin/osrm-routed ]; then
  log "OSRM $OSRM_VERSION ya está instalado."
else
  log "Compilando OSRM $OSRM_VERSION (con prioridad baja, $HILOS núcleos)…"
  C="$B/compilar"
  rm -rf "$C"
  install -d -o osrm -g osrm "$C"
  como() { setpriv --reuid=osrm --regid=osrm --init-groups -- env HOME="$C" "$@"; }
  como git clone -q --depth 1 --branch "$OSRM_VERSION" https://github.com/Project-OSRM/osrm-backend.git "$C/src"
  # Los mismos avisos apagados que la imagen oficial (GCC 12 los da en código de terceros y no compila con -Werror).
  como env CXXFLAGS="-Wno-array-bounds -Wno-uninitialized -Wno-stringop-overflow" \
    cmake -S "$C/src" -B "$C/obj" -DCMAKE_BUILD_TYPE=Release -DENABLE_LTO=OFF -DENABLE_CCACHE=OFF \
    -DCMAKE_INSTALL_PREFIX=/opt/osrm >/dev/null
  como nice -n 15 ionice -c3 cmake --build "$C/obj" -j "$HILOS"
  # Se instala en una carpeta aparte y se cambia de golpe: los binarios en uso no se pisan.
  rm -rf "$C/destino"
  DESTDIR="$C/destino" cmake --install "$C/obj" >/dev/null
  strip "$C/destino/opt/osrm/bin/"* 2>/dev/null || true
  printf '%s\n' "$OSRM_VERSION" >"$C/destino/opt/osrm/VERSION"
  rm -rf /opt/osrm.nuevo /opt/osrm.viejo
  cp -a "$C/destino/opt/osrm" /opt/osrm.nuevo
  chown -R root:root /opt/osrm.nuevo
  [ -f /opt/osrm/actualizar.env ] && cp -p /opt/osrm/actualizar.env /opt/osrm.nuevo/
  [ -d /opt/osrm ] && mv /opt/osrm /opt/osrm.viejo
  mv /opt/osrm.nuevo /opt/osrm
  rm -rf /opt/osrm.viejo "$C"
  log "OSRM $(cat /opt/osrm/VERSION) instalado en /opt/osrm."
fi
/opt/osrm/bin/osrm-routed --version >/dev/null
[ -f /opt/osrm/share/osrm/profiles/car.lua ] || { echo "✖ Falta el perfil car.lua en /opt/osrm/share/osrm/profiles." >&2; exit 1; }

log "Script de actualización y systemd"
install -m 755 -o root -g root "$ORIGEN/actualizar.sh" /opt/osrm/actualizar.sh
for u in osrm.service osrm-actualizar.service osrm-actualizar.timer; do
  install -m 644 -o root -g root "$ORIGEN/$u" "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable osrm.service osrm-actualizar.timer >/dev/null 2>&1
systemctl start osrm-actualizar.timer

if [ -e "$B/actual/mapa.osrm.hsgr" ]; then
  systemctl restart osrm.service
  log "Ya había un mapa armado: OSRM reiniciado con la versión instalada."
else
  log "Armando el primer mapa (baja Argentina de Geofabrik, recorta el AMBA y lo procesa)…"
  systemctl start osrm-actualizar.service
fi

for _ in $(seq 1 60); do curl -fs "http://127.0.0.1:5000/route/v1/driving/-58.3816,-34.6037;-58.4183,-34.6466?overview=false" >/dev/null && break; sleep 1; done
R=$(curl -fsS "http://127.0.0.1:5000/route/v1/driving/-58.3816,-34.6037;-58.4183,-34.6466?overview=false") || { echo "✖ OSRM no responde en 127.0.0.1:5000: sudo journalctl -u osrm -n 50" >&2; exit 1; }
python3 -c 'import json,sys; r=json.loads(sys.argv[1])["routes"][0]; print("✓ OSRM andando: Obelisco → Pompeya %.1f km, %d min (sin tráfico)." % (r["distance"]/1000, round(r["duration"]/60)))' "$R"
