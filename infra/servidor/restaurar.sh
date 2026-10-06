#!/bin/bash
# /opt/tms/restaurar.sh — vuelve la base del TMS a un respaldo de pg_dump (deploy-*.dump o cada-hora/tms-*.dump).
#
#   sudo /opt/tms/restaurar.sh /mnt/datos/tms/respaldos/deploy-20261005-101500.dump
#
# NO restaura encima de la base en uso: `pg_restore --clean` sólo borra lo que está en el respaldo, así que las tablas
# y las claves foráneas que sumó una migración más nueva quedan, los DROP fallan y sale una mezcla de datos nuevos y
# viejos (y pg_restore termina con error). En cambio:
#   1. arma una base NUEVA y vacía (tms_restaurando) con el respaldo, en una sola transacción: si algo falla, se borra
#      y la base en uso queda como estaba;
#   2. frena el TMS, guarda la base en uso como tms_antes_<fecha> y pone la restaurada en su lugar (mismo nombre: el
#      DATABASE_URL del .env no cambia);
#   3. arranca el TMS y espera a que responda.
# La base de antes queda guardada hasta que se borre a mano (lo dice al final).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "✖ Correlo con sudo." >&2; exit 1; }
F="${1:-}"
if [ -z "$F" ] || [ ! -f "$F" ]; then
  echo "Uso: sudo /opt/tms/restaurar.sh <respaldo>.dump   (están en /mnt/datos/tms/respaldos)" >&2
  exit 2
fi
SOCKET=/var/run/postgresql
NUEVA=tms_restaurando
ANTES="tms_antes_$(date +%Y%m%d_%H%M%S)"
SALUD=http://127.0.0.1:8099/api/sistema/salud
P() { sudo -u postgres psql -X -q -t -A -v ON_ERROR_STOP=1 "$@"; }
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
chmod 755 "$T"

# El índice del respaldo, sin la extensión plpgsql (ya viene en toda base nueva y su COMMENT sólo lo puede poner el
# superusuario: con --exit-on-error frenaría todo).
sudo -u tms pg_restore -l "$F" >"$T/indice" 2>"$T/error" || { echo "✖ $F no es un respaldo de pg_dump que se pueda leer: $(cat "$T/error")" >&2; exit 1; }
grep -vE ' (EXTENSION|COMMENT) - (EXTENSION )?plpgsql( |$)' "$T/indice" >"$T/lista"
chmod 644 "$T/lista"

echo "› Armando una base nueva con $F…"
P -c "drop database if exists $NUEVA"
P -c "create database $NUEVA owner tms encoding 'UTF8' template template0"
P -c "revoke connect, temporary on database $NUEVA from public"
P -c "grant connect, temporary on database $NUEVA to tms"
if ! sudo -u tms pg_restore --no-owner --exit-on-error --single-transaction -L "$T/lista" -d "postgresql://tms@/$NUEVA?host=$SOCKET" "$F"; then
  P -c "drop database if exists $NUEVA"
  echo "✖ El respaldo no se pudo restaurar: no se cambió nada (la base en uso quedó como estaba)." >&2
  exit 1
fi

echo "› Frenando el TMS y cambiando de base…"
systemctl stop tms.service
# Que no quede nadie conectado (el respaldo de cada hora, una consola): si no, no se puede renombrar.
P -c "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('tms', '$NUEVA') and pid <> pg_backend_pid()" >/dev/null
P -c "alter database tms rename to $ANTES"
P -c "alter database $NUEVA rename to tms"
systemctl start tms.service
for _ in $(seq 1 60); do curl -fs "$SALUD" >/dev/null && break; sleep 1; done
if curl -fs "$SALUD" >/dev/null; then
  echo "✓ La base volvió a $F y el TMS está andando."
else
  echo "⚠ La base volvió a $F pero el TMS no responde: sudo journalctl -u tms -n 50" >&2
fi
echo "  La base que estaba en uso quedó guardada como $ANTES. Para volver a ella: frenar el TMS y renombrar al revés."
echo "  Cuando ya no haga falta: sudo -u postgres dropdb $ANTES"
