#!/usr/bin/env bash
# Crea la base del TMS en el PostgreSQL del servidor (el mismo de Odoo, otra base) y la anota en /opt/tms/.env.
# Una sola vez, después de scripts/preparar-servidor.sh. Desde Git Bash:
#
#   bash scripts/crear-base.sh
#
# Rol `tms` (sin contraseña: entra por el socket local con "peer", o sea sólo el usuario del sistema tms) dueño de
# la base `tms`. Las tablas las crea el TMS al arrancar (migraciones). Si el rol o la base ya existen, no los toca.
# El rol no es superusuario ni puede crear bases ni roles, y no tiene permisos sobre odoo_prod.
#
# Variables: TMS_HOST (admin@191.239.245.105), TMS_KEY (~/.ssh/id_ed25519).
set -euo pipefail
HOST="${TMS_HOST:-admin@191.239.245.105}"
KEY="${TMS_KEY:-$HOME/.ssh/id_ed25519}"

ssh -i "$KEY" -o BatchMode=yes "$HOST" 'set -e
  id tms >/dev/null 2>&1 || { echo "✖ Falta el usuario tms: correr antes scripts/preparar-servidor.sh." >&2; exit 1; }
  sudo -n test -f /opt/tms/.env || { echo "✖ Falta /opt/tms/.env: correr antes scripts/preparar-servidor.sh." >&2; exit 1; }
  P() { sudo -n -u postgres psql -X -q -t -A -v ON_ERROR_STOP=1 "$@"; }
  if [ "$(P -c "select 1 from pg_roles where rolname = '\''tms'\''")" = 1 ]; then
    echo "  el rol tms ya existe"
  else
    P -c "create role tms login nosuperuser nocreatedb nocreaterole noinherit"
    echo "  rol tms creado"
  fi
  if [ "$(P -c "select 1 from pg_database where datname = '\''tms'\''")" = 1 ]; then
    echo "  la base tms ya existe"
  else
    P -c "create database tms owner tms encoding '\''UTF8'\'' template template0"
    echo "  base tms creada"
  fi
  # Nadie más que tms (y postgres) se conecta a esta base.
  P -c "revoke connect, temporary on database tms from public"
  P -c "grant connect, temporary on database tms to tms"
  URL="postgresql://tms@/tms?host=/var/run/postgresql"
  if sudo -n grep -q "^DATABASE_URL=." /opt/tms/.env; then
    echo "  /opt/tms/.env ya tiene DATABASE_URL: no lo toco."
  else
    printf "%s" "$URL" | sudo -n sh -c "
      set -e
      E=/opt/tms/.env
      [ -L \$E ] && { echo \"✖ \$E es un enlace: no lo toco.\" >&2; exit 1; }
      cp -p \$E /opt/tms/env.antes-\$(date +%Y%m%d-%H%M%S)
      V=\$(cat)
      if grep -q \"^DATABASE_URL=\" \$E; then sed -i \"s|^DATABASE_URL=.*|DATABASE_URL=\$V|\" \$E; else printf \"\nDATABASE_URL=%s\n\" \"\$V\" >> \$E; fi
      chown -h root:tms \$E; chmod 640 \$E"
    echo "  DATABASE_URL anotada en /opt/tms/.env"
  fi
  # Prueba: el usuario tms entra y ve su base.
  sudo -n -u tms psql -X -q -t -A -d "$URL" -c "select '\''✓ tms entra a la base '\'' || current_database() || '\'' (PostgreSQL '\'' || current_setting('\''server_version'\'') || '\'')'\''"'
