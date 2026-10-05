#!/usr/bin/env bash
# Instala el OSRM propio del TMS en el servidor de Azure (mapa vial: tiempos y recorridos reales por calle). Desde
# Git Bash, una vez (repetirlo no rompe nada; con otra OSRM_VERSION, la actualiza):
#
#   bash scripts/osrm/instalar.sh
#
# Sube scripts/osrm/{servidor,actualizar}.sh y las unidades de infra/systemd/osrm*, y corre servidor.sh con sudo
# como un servicio pasajero de systemd (osrm-instalar): si se corta la conexión, la instalación sigue. Muestra el
# avance; si se corta, retomarlo con:  ssh admin@191.239.245.105 sudo journalctl -u osrm-instalar -f
#
# Tarda ~45 min la primera vez (compilar OSRM ~30 min + bajar Argentina y armar el AMBA ~10 min) con prioridad baja.
# Al terminar: OSRM en 127.0.0.1:5000 (osrm.service) y osrm-actualizar.timer los domingos 04:30. El TMS lo usa con
# OSRM_URL=http://127.0.0.1:5000 (ya está en .env.ejemplo); si el TMS ya andaba: sudo systemctl restart tms.
#
# Variables: TMS_HOST (admin@191.239.245.105), TMS_KEY (~/.ssh/id_ed25519), OSRM_VERSION (v6.0.0), HILOS (4).
set -euo pipefail
HOST="${TMS_HOST:-admin@191.239.245.105}"
KEY="${TMS_KEY:-$HOME/.ssh/id_ed25519}"
OSRM_VERSION="${OSRM_VERSION:-v6.0.0}"
HILOS="${HILOS:-4}"
case "$OSRM_VERSION" in v[0-9]*) ;; *) echo "✖ OSRM_VERSION inválida: $OSRM_VERSION" >&2; exit 2 ;; esac
case "$HILOS" in '' | *[!0-9]*) echo "✖ HILOS tiene que ser un número." >&2; exit 2 ;; esac
cd "$(dirname "$0")/../.."

T="$(mktemp -d)"
cp scripts/osrm/servidor.sh scripts/osrm/actualizar.sh infra/systemd/osrm.service infra/systemd/osrm-actualizar.service infra/systemd/osrm-actualizar.timer "$T/"
tar -czf "$T/osrm.tgz" -C "$T" servidor.sh actualizar.sh osrm.service osrm-actualizar.service osrm-actualizar.timer
scp -q -i "$KEY" -o BatchMode=yes "$T/osrm.tgz" "$HOST:/tmp/tms-osrm.tgz"
rm -rf "$T"

ssh -i "$KEY" -o BatchMode=yes "$HOST" "OSRM_VERSION=$OSRM_VERSION HILOS=$HILOS bash -s" <<'REMOTO'
instalar() {
set -euo pipefail
if systemctl is-active --quiet osrm-instalar; then
  echo "⚠ Ya hay una instalación corriendo: muestro su avance." >&2
else
  sudo -n install -d -m 755 /mnt/datos/osrm-instalador
  sudo -n tar -xzf /tmp/tms-osrm.tgz -C /mnt/datos/osrm-instalador
  rm -f /tmp/tms-osrm.tgz
  sudo -n systemctl reset-failed osrm-instalar 2>/dev/null || true
  sudo -n systemd-run --unit=osrm-instalar --description="Instalación del OSRM del TMS" \
    --property=TimeoutStartSec=4h --setenv=OSRM_VERSION="$OSRM_VERSION" --setenv=HILOS="$HILOS" \
    /bin/bash /mnt/datos/osrm-instalador/servidor.sh /mnt/datos/osrm-instalador >/dev/null
fi
sudo -n journalctl -u osrm-instalar -f -o cat --since "-5min" &
SEGUIR=$!
while sudo -n systemctl is-active --quiet osrm-instalar; do sleep 5; done
sleep 2
kill $SEGUIR 2>/dev/null || true
RESULTADO=$(sudo -n systemctl show -p Result --value osrm-instalar 2>/dev/null || echo "?")
sudo -n systemctl reset-failed osrm-instalar 2>/dev/null || true
if curl -fs "http://127.0.0.1:5000/route/v1/driving/-58.3816,-34.6037;-58.4183,-34.6466?overview=false" >/dev/null; then
  echo "✓ OSRM instalado y respondiendo en 127.0.0.1:5000."
else
  echo "✖ La instalación terminó ($RESULTADO) pero OSRM no responde: sudo journalctl -u osrm-instalar -u osrm -n 80" >&2
  exit 1
fi
}
instalar </dev/null
REMOTO
