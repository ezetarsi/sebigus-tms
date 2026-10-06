#!/usr/bin/env bash
# Prepara el servidor de Azure para el TMS (una sola vez; repetirlo no rompe nada). Desde Git Bash:
#
#   bash scripts/preparar-servidor.sh
#
# Sube infra/ y .env.ejemplo y corre infra/servidor/preparar.sh con sudo: usuario tms, /opt/tms (Node, .env,
# cargar-variable.sh, respaldo.sh, restaurar.sh), /mnt/datos/tms y las unidades de systemd. No toca nginx, ni la base, ni la app.
#
# Variables: TMS_HOST (admin@191.239.245.105), TMS_KEY (~/.ssh/id_ed25519).
set -euo pipefail
HOST="${TMS_HOST:-admin@191.239.245.105}"
KEY="${TMS_KEY:-$HOME/.ssh/id_ed25519}"
cd "$(dirname "$0")/.."

PKG="$(mktemp -d)/tms-infra.tgz"
tar -czf "$PKG" infra .env.ejemplo
scp -q -i "$KEY" -o BatchMode=yes "$PKG" "$HOST:/tmp/tms-infra.tgz"
rm -f "$PKG"
ssh -i "$KEY" -o BatchMode=yes "$HOST" 'set -e
  T=$(mktemp -d)
  tar -xzf /tmp/tms-infra.tgz -C "$T"
  rm -f /tmp/tms-infra.tgz
  sudo -n bash "$T/infra/servidor/preparar.sh" "$T"
  rm -rf "$T"'
