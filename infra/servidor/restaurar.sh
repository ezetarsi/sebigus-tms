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
# Si algo falla en el medio del cambio (paso 2), vuelve todo como estaba: la base en uso con su nombre, el TMS andando
# y el respaldo de cada hora prendido. Nunca deja el TMS frenado ni sin base `tms`.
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

# Renombra una base echando antes a los que estén conectados. Reintenta: una consola psql o un cliente que reconecta
# solo pueden volver a entrar entre el pg_terminate_backend y el rename.
renombrar() {
  local i
  for i in 1 2 3 4 5; do
    P -c "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$1' and pid <> pg_backend_pid()" >/dev/null || true
    if P -c "alter database $1 rename to $2"; then return 0; fi
    echo "  (no se pudo renombrar $1: reintento $i de 5)" >&2
    sleep 2
  done
  return 1
}

# Dónde va el cambio de base, para deshacerlo si algo falla en el medio: "" (todavía no se tocó nada), frenado (el TMS
# está frenado y la base en uso sigue siendo tms), renombrada (la base en uso ya es $ANTES y no hay tms) o lista.
PASO=""
RESPALDO_PRENDIDO=0
al_salir() {
  local cod=$?
  set +e
  case "$PASO" in
    frenado | renombrada)
      echo "✖ Falló el cambio de base: vuelvo a dejar todo como estaba." >&2
      local volvio=1
      if [ "$PASO" = renombrada ]; then
        if renombrar "$ANTES" tms; then volvio=1; else volvio=0; fi
      fi
      if [ "$volvio" = 1 ]; then
        P -c "drop database if exists $NUEVA" >/dev/null 2>&1
        systemctl start tms.service || echo "✖ El TMS no arrancó: sudo systemctl start tms; sudo journalctl -u tms -n 50" >&2
        echo "  La base en uso no cambió (sigue siendo tms) y el TMS está arrancando de nuevo." >&2
      else
        echo "✖ No pude volver a llamar tms a $ANTES (la base de antes del intento). Hacelo a mano y arrancá el TMS:" >&2
        echo "    sudo -u postgres psql -c 'alter database $ANTES rename to tms' && sudo systemctl start tms" >&2
      fi
      [ "$cod" = 0 ] && cod=1
      ;;
  esac
  if [ "$RESPALDO_PRENDIDO" = 1 ]; then systemctl start tms-respaldo.timer || echo "⚠ No pude volver a prender el respaldo de cada hora: sudo systemctl start tms-respaldo.timer" >&2; fi
  rm -rf "${T:-}"
  exit "$cod"
}
T=$(mktemp -d)
trap al_salir EXIT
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
# El respaldo de cada hora no tiene que conectarse en el medio (no se podría renombrar): se apaga el timer y se espera
# al que esté corriendo (un pg_dump tarda segundos). Se vuelve a prender al salir, salga bien o mal.
if systemctl is-active --quiet tms-respaldo.timer; then
  RESPALDO_PRENDIDO=1
  systemctl stop tms-respaldo.timer
fi
for _ in $(seq 1 120); do systemctl is-active --quiet tms-respaldo.service || break; sleep 1; done
PASO=frenado
systemctl stop tms.service
renombrar tms "$ANTES"
PASO=renombrada
renombrar "$NUEVA" tms
PASO=lista
systemctl start tms.service || true
for _ in $(seq 1 60); do curl -fs "$SALUD" >/dev/null && break; sleep 1; done
if curl -fs "$SALUD" >/dev/null; then
  echo "✓ La base volvió a $F y el TMS está andando."
else
  echo "⚠ La base volvió a $F pero el TMS no responde: sudo journalctl -u tms -n 50" >&2
fi
echo "  La base que estaba en uso quedó guardada como $ANTES. Para volver a ella: frenar el TMS y renombrar al revés."
echo "  Cuando ya no haga falta: sudo -u postgres dropdb $ANTES"
