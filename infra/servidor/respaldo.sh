#!/bin/bash
# /opt/tms/respaldo.sh — respaldo de la base del TMS (PostgreSQL) y espejo de las fotos de los remitos.
# Lo corre tms-respaldo.timer cada hora como el usuario tms (lo instala infra/servidor/preparar.sh; el deploy no lo toca).
# Guarda las últimas 48 horas completas y, de antes, el primero de cada día durante 30 días.
#
# Restaurar uno:  sudo /opt/tms/restaurar.sh <archivo>.dump  (arma una base nueva con el respaldo y la cambia por la
# actual; NO usar pg_restore --clean sobre la base en uso: deja una mezcla si una migración sumó tablas).
set -euo pipefail
R=/mnt/datos/tms/respaldos
D="$R/cada-hora"
mkdir -p "$D"
URL=$(sed -n 's/^DATABASE_URL=//p' /opt/tms/.env | tail -1)
[ -n "$URL" ] || { echo "Sin DATABASE_URL en /opt/tms/.env: no hay base PostgreSQL que respaldar."; exit 0; }
F="$D/tms-$(date +%Y%m%d-%H%M).dump"
pg_dump -Fc --no-owner -d "$URL" -f "$F.tmp"
mv "$F.tmp" "$F"
chmod 600 "$F"
# Más de 48 h: uno por día (el primero).
prev=""
find "$D" -name 'tms-*.dump' -mmin +2880 | sort | while read -r f; do
  dia=$(basename "$f" | cut -c5-12)
  if [ "$dia" = "$prev" ]; then rm -f "$f"; else prev="$dia"; fi
done
find "$D" -name 'tms-*.dump' -mtime +30 -delete
echo "Respaldo: $F ($(du -h "$F" | cut -f1))"
# Las fotos de los remitos firmados y los tickets (ARCHIVOS_DIR): la base apunta a ellas. Copia incremental (cada foto
# tiene nombre propio y no se reescribe: alcanza con copiar las nuevas).
E="$R/espejo"
mkdir -p "$E"
if [ -d /mnt/datos/tms/archivos ]; then cp -an /mnt/datos/tms/archivos "$E/"; fi
echo "Espejo de las fotos: $(du -sh "$E" 2>/dev/null | cut -f1)"
