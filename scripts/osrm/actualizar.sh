#!/bin/bash
# /opt/osrm/actualizar.sh — arma el mapa vial del TMS con el OpenStreetMap más nuevo y lo pone en uso.
# Lo corre osrm-actualizar.service (como root; el trabajo pesado, como el usuario osrm). Ver docs/deploy.md.
#
#   1. baja Argentina de Geofabrik (sólo si cambió; verifica el MD5)
#   2. recorta el AMBA (osmium) y lo procesa con el perfil de auto (osrm-extract + osrm-contract, CH)
#   3. lo prueba en un puerto aparte (una ruta y una matriz conocidas, con tiempos razonables)
#   4. recién ahí cambia el enlace /mnt/datos/osrm/actual y reinicia osrm.service (unos segundos sin OSRM: el TMS
#      estima por distancia mientras tanto). Si la versión nueva no responde, vuelve a la anterior.
#
# Variables (en /opt/osrm/actualizar.env si se quieren fijar): OSRM_PBF_URL, OSRM_BBOX (oeste,sur,este,norte; vacío =
# toda la Argentina, que pide bastante más memoria y tiempo), FORZAR=1 (rearma aunque el archivo de Geofabrik no cambió).
set -euo pipefail
[ -f /opt/osrm/actualizar.env ] && . /opt/osrm/actualizar.env
B=/mnt/datos/osrm
URL="${OSRM_PBF_URL:-https://download.geofabrik.de/south-america/argentina-latest.osm.pbf}"
# AMBA con margen: Campana/Zárate y Luján al oeste y norte, Brandsen/San Vicente al sur, La Plata y Berisso al este.
BBOX="${OSRM_BBOX--59.80,-35.60,-57.60,-33.90}"
PERFIL=/opt/osrm/share/osrm/profiles/car.lua
HILOS=4
PUERTO_PRUEBA=5099
# setpriv y no runuser/sudo: sin PAM (el servicio corre con ProtectSystem=strict) y sin un proceso intermedio.
como() { setpriv --reuid=osrm --regid=osrm --init-groups -- "$@"; }
log() { echo "[$(date '+%F %T')] $*"; }

[ "$(id -u)" = 0 ] || { echo "✖ Correlo como root (o sudo systemctl start osrm-actualizar)." >&2; exit 1; }
[ -x /opt/osrm/bin/osrm-routed ] || { echo "✖ OSRM no está instalado en /opt/osrm (scripts/osrm/instalar.sh)." >&2; exit 1; }
install -d -o osrm -g osrm "$B" "$B/pbf" "$B/versiones"
exec 9>"$B/.actualizando"
flock -n 9 || { log "Ya hay una actualización corriendo."; exit 0; }

# 1. Bajar (curl -z: sólo si es más nuevo que el que ya está).
PBF="$B/pbf/argentina.osm.pbf"
rm -f "$PBF.nuevo"
log "Bajando $URL…"
if [ -f "$PBF" ]; then
  como curl -fsSL --retry 3 --retry-delay 30 -z "$PBF" -o "$PBF.nuevo" "$URL"
else
  como curl -fsSL --retry 3 --retry-delay 30 -o "$PBF.nuevo" "$URL"
fi
if [ -s "$PBF.nuevo" ]; then
  ESPERADO=$(curl -fsSL --retry 3 "$URL.md5" | cut -d' ' -f1)
  OBTENIDO=$(md5sum "$PBF.nuevo" | cut -d' ' -f1)
  if [ "$ESPERADO" != "$OBTENIDO" ]; then
    rm -f "$PBF.nuevo"
    echo "✖ El MD5 del archivo bajado no coincide con el de Geofabrik ($OBTENIDO ≠ $ESPERADO): no se cambia nada." >&2
    exit 1
  fi
  mv -f "$PBF.nuevo" "$PBF"
  log "Bajado: $(du -h "$PBF" | cut -f1)."
else
  rm -f "$PBF.nuevo"
  log "Geofabrik no tiene uno más nuevo."
fi
[ -s "$PBF" ] || { echo "✖ No hay archivo de OpenStreetMap." >&2; exit 1; }

# ¿Ya está armado con este mismo archivo y el mismo recorte?
HUELLA="$(md5sum "$PBF" | cut -d' ' -f1) bbox=$BBOX perfil=$(md5sum "$PERFIL" | cut -d' ' -f1) osrm=$(cat /opt/osrm/VERSION 2>/dev/null || echo ?)"
if [ "${FORZAR:-0}" != 1 ] && [ -f "$B/actual/HUELLA" ] && [ "$(cat "$B/actual/HUELLA")" = "$HUELLA" ]; then
  log "El mapa en uso ya es de este archivo: nada que hacer (FORZAR=1 para rearmarlo igual)."
  exit 0
fi

# 2. Recortar y procesar en una carpeta nueva.
SELLO=$(date +%Y%m%d-%H%M%S)
V="$B/versiones/$SELLO"
como mkdir -p "$V"
PRUEBA=0
parar_prueba() {
  if [ "$PRUEBA" -gt 0 ]; then kill "$PRUEBA" 2>/dev/null || true; wait "$PRUEBA" 2>/dev/null || true; fi
  PRUEBA=0
}
trap 'parar_prueba; [ -f "$V/HUELLA" ] || rm -rf "$V"' EXIT
cd "$V"
if [ -n "$BBOX" ]; then
  log "Recortando el AMBA ($BBOX)…"
  como osmium extract --bbox="$BBOX" --strategy=complete_ways --overwrite -o "$V/mapa.osm.pbf" "$PBF"
else
  como cp "$PBF" "$V/mapa.osm.pbf"
fi
log "osrm-extract…"
como /opt/osrm/bin/osrm-extract -p "$PERFIL" -t "$HILOS" "$V/mapa.osm.pbf"
log "osrm-contract…"
como /opt/osrm/bin/osrm-contract -t "$HILOS" "$V/mapa.osrm"
rm -f "$V/mapa.osm.pbf"

# 3. Probar la versión nueva en otro puerto antes de ponerla en uso.
ruta_ok() { # $1 = puerto. Obelisco → Pompeya: entre 5 y 60 minutos.
  local r
  r=$(curl -fsS --max-time 20 "http://127.0.0.1:$1/route/v1/driving/-58.38160,-34.60370;-58.41830,-34.64660?overview=false") || return 1
  python3 -c 'import json,sys; d=json.loads(sys.argv[1]); s=d["routes"][0]["duration"]; sys.exit(0 if d["code"]=="Ok" and 300<=s<=3600 else 1)' "$r"
}
tabla_ok() { # $1 = puerto. Obelisco, Pompeya, Morón y La Plata: matriz 4×4 sin huecos.
  local r
  r=$(curl -fsS --max-time 20 "http://127.0.0.1:$1/table/v1/driving/-58.38160,-34.60370;-58.41830,-34.64660;-58.61980,-34.65340;-57.95450,-34.92140") || return 1
  python3 -c 'import json,sys; d=json.loads(sys.argv[1]); m=d["durations"]; sys.exit(0 if d["code"]=="Ok" and len(m)==4 and all(x is not None for f in m for x in f) else 1)' "$r"
}
log "Probando la versión nueva en el puerto $PUERTO_PRUEBA…"
# setpriv directo (no la función): así $! es el proceso de osrm-routed y se lo puede parar.
setpriv --reuid=osrm --regid=osrm --init-groups -- /opt/osrm/bin/osrm-routed --algorithm ch --ip 127.0.0.1 --port "$PUERTO_PRUEBA" --threads 2 --max-table-size 1000 "$V/mapa.osrm" >"$V/prueba.log" 2>&1 &
PRUEBA=$!
for _ in $(seq 1 120); do ruta_ok "$PUERTO_PRUEBA" && break; sleep 1; done
if ! ruta_ok "$PUERTO_PRUEBA" || ! tabla_ok "$PUERTO_PRUEBA"; then
  echo "✖ La versión nueva no da rutas razonables: queda la que estaba. Log: $V/prueba.log" >&2
  tail -n 20 "$V/prueba.log" >&2 || true
  exit 1
fi
parar_prueba
printf '%s\n' "$HUELLA" | como tee "$V/HUELLA" >/dev/null

# 4. Ponerla en uso.
cd "$B"
ANTERIOR=$(readlink "$B/actual" 2>/dev/null || true)
ln -sfn "versiones/$SELLO" "$B/actual.nuevo"
mv -T "$B/actual.nuevo" "$B/actual"
chown -h osrm:osrm "$B/actual"
systemctl restart osrm.service
for _ in $(seq 1 120); do ruta_ok 5000 && break; sleep 1; done
if ruta_ok 5000; then
  log "✓ Mapa vial nuevo en uso ($SELLO, $(du -sh "$V" | cut -f1))."
else
  echo "✖ OSRM no responde con la versión nueva: vuelvo a la anterior." >&2
  journalctl -u osrm.service -n 20 --no-pager -o cat >&2 || true
  if [ -n "$ANTERIOR" ]; then
    ln -sfn "$ANTERIOR" "$B/actual.nuevo"
    mv -T "$B/actual.nuevo" "$B/actual"
    systemctl restart osrm.service
  fi
  exit 1
fi

# Se guardan la versión en uso y la anterior (para volver a mano: cambiar el enlace "actual" y reiniciar osrm).
ls -1dt "$B"/versiones/*/ 2>/dev/null | tail -n +3 | xargs -r rm -rf
