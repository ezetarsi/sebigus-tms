#!/bin/bash
# /opt/tms/cargar-variable.sh — carga o reemplaza una variable de /opt/tms/.env y reinicia el TMS.
#
#   sudo /opt/tms/cargar-variable.sh CLAVE          (pegar el valor + Enter + Ctrl+D)
#   <valor por la entrada estándar> | sudo /opt/tms/cargar-variable.sh CLAVE
#
# El valor llega SIEMPRE por la entrada estándar (nunca como argumento: no queda en el historial ni en la lista de
# procesos). Se limpian los saltos de línea y los espacios de las puntas (PowerShell agrega \r\n al pasar texto por
# ssh), se rechaza si tiene espacios o caracteres invisibles en el medio, se reemplaza la línea si ya estaba (o se
# agrega en una línea propia), se guarda una copia del .env anterior, se reinicia el TMS y se muestra sólo el largo.
# Mismo esquema que /opt/walden-erp/cargar-variable.sh.
set -euo pipefail
CLAVE="${1:-}"
case "$CLAVE" in
  ODOO_MODO | ODOO_URL | ODOO_DB | ODOO_USUARIO | ODOO_CLAVE | ODOO_ESCRITURA | ODOO_HOJA_POR | ODOO_CADA_MIN | ODOO_SNAPSHOT) ;;
  TMS_API_KEY | OSRM_URL | NOMINATIM_EMAIL | GEOCODER) ;;
  RASTREO_CLAVE | RASTREO_CLAVE_OSMAND) ;;
  *) echo "✖ Clave no permitida: '$CLAVE'. Permitidas: ODOO_*, TMS_API_KEY, OSRM_URL, NOMINATIM_EMAIL, GEOCODER, RASTREO_CLAVE, RASTREO_CLAVE_OSMAND." >&2; exit 2 ;;
esac
[ -t 0 ] && echo "Pegá el valor de $CLAVE y apretá Enter y después Ctrl+D:" >&2
VALOR=$(head -c 4096 | tr -d '\r\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
if [ -z "$VALOR" ]; then echo "✖ No llegó ningún valor: no se cambió nada." >&2; exit 1; fi
if printf '%s' "$VALOR" | grep -q '[[:space:][:cntrl:]]'; then
  echo "✖ El valor tiene espacios o caracteres invisibles en el medio: no se cambió nada. Copialo de nuevo." >&2
  exit 1
fi
E=/opt/tms/.env
# Nunca seguir un enlace: root escribiría (y le cambiaría el dueño a) otro archivo.
[ -L "$E" ] && { echo "✖ $E es un enlace: no lo toco (revisar a mano quién lo puso)." >&2; exit 1; }
[ -f "$E" ] || install -m 640 -o root -g tms /dev/null "$E"
cp -p "$E" "/opt/tms/env.antes-$(date +%Y%m%d-%H%M%S)"
# Se queda con las 10 copias más nuevas.
ls -1t /opt/tms/env.antes-* 2>/dev/null | tail -n +11 | xargs -r rm -f
CLAVE="$CLAVE" VALOR="$VALOR" python3 - "$E" <<'PY'
import os, sys
p = sys.argv[1]
k, v = os.environ['CLAVE'], os.environ['VALOR']
texto = open(p, encoding='utf-8').read()
lineas = texto.split('\n')
if lineas and lineas[-1] == '':
    lineas.pop()
hecho = False
for i, l in enumerate(lineas):
    if l.split('=', 1)[0].strip() == k:
        lineas[i] = f'{k}={v}'
        hecho = True
if not hecho:
    lineas.append(f'{k}={v}')
with open(p, 'w', encoding='utf-8') as f:
    f.write('\n'.join(lineas) + '\n')
PY
# root:tms 640: sólo root lo cambia; el TMS (systemd, como root), respaldo.sh y usuarios.sh lo leen.
chown -h root:tms "$E"
chmod 640 "$E"
if ! systemctl is-enabled --quiet tms.service 2>/dev/null; then
  echo "✓ $CLAVE cargado (${#VALOR} caracteres). El servicio tms todavía no está instalado: se usa al arrancar."
  exit 0
fi
systemctl restart tms.service
for i in $(seq 1 60); do curl -fs http://127.0.0.1:8099/api/sistema/salud >/dev/null && break; sleep 1; done
echo "✓ $CLAVE cargado (${#VALOR} caracteres). TMS: $(curl -fs http://127.0.0.1:8099/api/sistema/salud >/dev/null && echo 'andando' || echo 'NO RESPONDE: revisar con sudo journalctl -u tms -n 50')."
# Los avisos del arranque que tienen que ver con esa clave (p. ej. "faltan ODOO_URL / ODOO_DB…").
journalctl -u tms.service --since "1 min ago" --no-pager -o cat | grep -E "⚠.*(${CLAVE%%_*}_|${CLAVE})" || true
