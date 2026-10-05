#!/bin/bash
# /opt/tms/usuarios.sh — usuarios del TMS desde la consola del servidor (con el servicio andando: la base es PostgreSQL).
#
#   sudo /opt/tms/usuarios.sh listar
#   sudo /opt/tms/usuarios.sh crear <usuario> "<Nombre>" <admin|analista|monitor>   (imprime la contraseña)
#   sudo /opt/tms/usuarios.sh contrasena <usuario>                                  (genera una nueva)
#   sudo /opt/tms/usuarios.sh desactivar <usuario>
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "✖ Correlo con sudo." >&2; exit 1; }
cd /opt/tms/app
exec sudo -u tms env NODE_ENV=production DATA_DIR=/mnt/datos/tms/data ARCHIVOS_DIR=/mnt/datos/tms/archivos \
  /opt/tms/node/bin/node --env-file=/opt/tms/.env dist-server/cli/users.js "$@"
