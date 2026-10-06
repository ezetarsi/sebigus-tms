#!/bin/bash
# /opt/osrm/actualizar.sh — arma el mapa vial del TMS con el OpenStreetMap más nuevo y lo pone en uso.
# Lo corre osrm-actualizar.service (como root sólo para reiniciar osrm.service; bajar y procesar lo hace el usuario
# osrm, con nice/ionice). Ver docs/deploy.md.
#
#   1. baja Argentina de Geofabrik (sólo si cambió; verifica el MD5)
#   2. recorta el AMBA SIN osmium: el perfil tms.lua (el de auto de OSRM) descarta las calles que caen fuera del
#      recorte, que va como GeoJSON con --location-dependent-data. OSRM lee el país entero pero arma el mapa sólo
#      con lo de adentro.
#   3. lo procesa con MLD (osrm-extract + osrm-partition + osrm-customize)
#   4. lo prueba en un puerto aparte (una ruta y una matriz conocidas, con tiempos razonables)
#   5. recién ahí cambia el enlace /mnt/datos/tms/osrm/actual y reinicia osrm.service (unos segundos sin OSRM: el TMS
#      estima por distancia mientras tanto). Si la versión nueva no responde, vuelve a la anterior.
#
# Si scripts/osrm/servidor.sh dejó otra versión de OSRM "pendiente" (programa/pendiente), arma y prueba el mapa con
# ésa y en el paso 5 cambia programa y mapa juntos: los programas de una versión no leen los mapas de otra.
#
# Variables (en /opt/osrm/actualizar.env): OSRM_PBF_URL, OSRM_BBOX (oeste,sur,este,norte; vacío = toda la Argentina,
# que pide bastante más memoria y tiempo), HILOS (4), FORZAR=1 (rearma aunque el archivo de Geofabrik no cambió).
set -euo pipefail
# FORZAR=1 al llamarlo manda sobre el de actualizar.env.
FORZAR_PEDIDO="${FORZAR:-}"
[ -f /opt/osrm/actualizar.env ] && . /opt/osrm/actualizar.env
FORZAR="${FORZAR_PEDIDO:-${FORZAR:-0}}"
B=/mnt/datos/tms/osrm
URL="${OSRM_PBF_URL:-https://download.geofabrik.de/south-america/argentina-latest.osm.pbf}"
# AMBA con margen: Campana/Zárate y Luján al oeste y norte, Brandsen/San Vicente al sur, La Plata y Berisso al este.
# Cubre la zona de reparto de fábrica (shared/zona/amba.ts) con varios km de sobra para los rodeos.
BBOX="${OSRM_BBOX--59.80,-35.60,-57.60,-33.90}"
HILOS="${HILOS:-4}"
# La versión de OSRM con la que se arma: la pendiente (instalada y todavía sin mapa) o la que está en uso.
PENDIENTE="$B/programa/pendiente"
if [ -x "$PENDIENTE/osrm-routed" ]; then PROGRAMA="$PENDIENTE"; else PROGRAMA="$B/programa/actual"; fi
PUERTO_PRUEBA=5099
# setpriv y no runuser/sudo: sin PAM (el servicio corre con ProtectSystem=strict) y sin un proceso intermedio.
como() { setpriv --reuid=osrm --regid=osrm --init-groups -- "$@"; }
# Lo pesado, con prioridad baja de CPU y de disco: no le saca recursos a Odoo.
pesado() { como nice -n 15 ionice -c3 env LD_LIBRARY_PATH="$PROGRAMA" "$@"; }
log() { echo "[$(date '+%F %T')] $*"; }

[ "$(id -u)" = 0 ] || { echo "✖ Correlo como root (o sudo systemctl start osrm-actualizar)." >&2; exit 1; }
[ -x "$PROGRAMA/osrm-routed" ] || { echo "✖ OSRM no está instalado en $PROGRAMA (scripts/osrm/instalar.sh)." >&2; exit 1; }
case "$HILOS" in '' | *[!0-9]*) echo "✖ HILOS tiene que ser un número." >&2; exit 1 ;; esac
VERSION_OSRM=$(cat "$PROGRAMA/VERSION" 2>/dev/null || echo ?)
install -d -o osrm -g osrm "$B/pbf" "$B/versiones"
exec 9>"$B/versiones/.actualizando"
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

# ¿Ya está armado con este mismo archivo, el mismo recorte, los mismos perfiles y la misma versión de OSRM?
PERFIL="$PROGRAMA/perfiles/$([ -n "$BBOX" ] && echo tms.lua || echo car.lua)"
HUELLA="$(md5sum "$PBF" | cut -d' ' -f1) bbox=$BBOX perfil=$(cat "$PERFIL" "$PROGRAMA/perfiles/car.lua" | md5sum | cut -d' ' -f1) osrm=$VERSION_OSRM mld"
if [ "$FORZAR" != 1 ] && [ "$PROGRAMA" != "$PENDIENTE" ] && [ -f "$B/actual/HUELLA" ] && [ "$(cat "$B/actual/HUELLA")" = "$HUELLA" ]; then
  log "El mapa en uso ya es de este archivo: nada que hacer (FORZAR=1 para rearmarlo igual)."
  exit 0
fi

# 2 y 3. Recortar y procesar en una carpeta nueva.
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
# osrm-extract deja sus archivos al lado de la entrada: un enlace al .pbf (no se copian 430 MB).
como ln -s "$PBF" "$V/mapa.osm.pbf"
EXTRAER=(-p "$PERFIL" -t "$HILOS")
if [ -n "$BBOX" ]; then
  IFS=, read -r O S E N <<<"$BBOX"
  printf '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"tms_recorte":true},"geometry":{"type":"Polygon","coordinates":[[[%s,%s],[%s,%s],[%s,%s],[%s,%s],[%s,%s]]]}}]}\n' \
    "$O" "$S" "$E" "$S" "$E" "$N" "$O" "$N" "$O" "$S" | como tee "$V/recorte.geojson" >/dev/null
  EXTRAER+=(--location-dependent-data "$V/recorte.geojson")
  log "osrm-extract (recorte $BBOX, $HILOS hilos)…"
else
  log "osrm-extract (toda la Argentina, $HILOS hilos)…"
fi
T0=$(date +%s)
pesado "$PROGRAMA/osrm-extract" "${EXTRAER[@]}" "$V/mapa.osm.pbf"
T1=$(date +%s)
rm -f "$V/mapa.osm.pbf"
log "osrm-partition…"
pesado "$PROGRAMA/osrm-partition" -t "$HILOS" "$V/mapa.osrm"
log "osrm-customize…"
pesado "$PROGRAMA/osrm-customize" -t "$HILOS" "$V/mapa.osrm"
T2=$(date +%s)
log "Procesado en $((T2 - T0)) s (extract $((T1 - T0)) s), $(du -sh "$V" | cut -f1)."

# 4. Probar la versión nueva en otro puerto antes de ponerla en uso.
ruta_ok() { # $1 = puerto. Obelisco → Pompeya: entre 5 y 60 minutos.
  local r
  r=$(curl -fsS --max-time 20 "http://127.0.0.1:$1/route/v1/driving/-58.38160,-34.60370;-58.41830,-34.64660?overview=false") || return 1
  python3 -c 'import json,sys; d=json.loads(sys.argv[1]); s=d["routes"][0]["duration"]; sys.exit(0 if d["code"]=="Ok" and 300<=s<=3600 else 1)' "$r"
}
tabla_ok() { # $1 = puerto. Obelisco, Pompeya, Morón, La Plata, Pilar y Escobar: matriz sin huecos.
  local r
  r=$(curl -fsS --max-time 20 "http://127.0.0.1:$1/table/v1/driving/-58.38160,-34.60370;-58.41830,-34.64660;-58.61980,-34.65340;-57.95450,-34.92140;-58.91420,-34.45870;-58.79550,-34.34870") || return 1
  python3 -c 'import json,sys; d=json.loads(sys.argv[1]); m=d["durations"]; sys.exit(0 if d["code"]=="Ok" and len(m)==6 and all(x is not None for f in m for x in f) else 1)' "$r"
}
log "Probando la versión nueva en el puerto $PUERTO_PRUEBA…"
# setpriv directo (no la función): así $! es el proceso de osrm-routed y se lo puede parar.
setpriv --reuid=osrm --regid=osrm --init-groups -- env LD_LIBRARY_PATH="$PROGRAMA" "$PROGRAMA/osrm-routed" --algorithm mld --ip 127.0.0.1 --port "$PUERTO_PRUEBA" \
  --threads 2 --max-table-size 1000 "$V/mapa.osrm" >"$V/prueba.log" 2>&1 &
PRUEBA=$!
for _ in $(seq 1 120); do ruta_ok "$PUERTO_PRUEBA" && break; sleep 1; done
if ! ruta_ok "$PUERTO_PRUEBA" || ! tabla_ok "$PUERTO_PRUEBA"; then
  echo "✖ La versión nueva no da rutas razonables: queda la que estaba. Log: $V/prueba.log" >&2
  tail -n 20 "$V/prueba.log" >&2 || true
  exit 1
fi
parar_prueba
printf '%s\n' "$VERSION_OSRM" | como tee "$V/VERSION_OSRM" >/dev/null
printf '%s\n' "$HUELLA" | como tee "$V/HUELLA" >/dev/null

# 5. Ponerla en uso.
cd "$B"
ANTERIOR=$(readlink "$B/actual" 2>/dev/null || true)
PROGRAMA_ANTERIOR=$(readlink "$B/programa/actual" 2>/dev/null || true)
ln -sfn "versiones/$SELLO" "$B/actual.nuevo"
mv -T "$B/actual.nuevo" "$B/actual"
# Con otra versión de OSRM, el programa cambia junto con el mapa.
[ "$PROGRAMA" = "$PENDIENTE" ] && mv -T "$PENDIENTE" "$B/programa/actual"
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
    if [ "$PROGRAMA" = "$PENDIENTE" ] && [ -n "$PROGRAMA_ANTERIOR" ]; then
      # La versión nueva de OSRM queda pendiente otra vez y vuelve la anterior con su mapa.
      ln -sfn "$(readlink "$B/programa/actual")" "$B/programa/pendiente.nuevo"
      mv -T "$B/programa/pendiente.nuevo" "$PENDIENTE"
      ln -sfn "$PROGRAMA_ANTERIOR" "$B/programa/actual.nuevo"
      mv -T "$B/programa/actual.nuevo" "$B/programa/actual"
    fi
    systemctl restart osrm.service
  fi
  exit 1
fi

# Se guardan la versión en uso y la anterior (para volver a mano: cambiar el enlace "actual" y reiniciar osrm).
ls -1dt "$B"/versiones/*/ 2>/dev/null | tail -n +3 | xargs -r rm -rf
