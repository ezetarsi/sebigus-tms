# Deploy del TMS (runbook)

`https://tms.sebigus.com.ar` en el servidor de Azure de Sebigus (`admin@191.239.245.105`, Debian 12), el mismo de
Odoo, el ERP de Walden y las otras apps. Todo se maneja desde la PC con Git Bash y la llave
`~/.ssh/id_ed25519` (variables `TMS_HOST` y `TMS_KEY` para cambiarlas).

> **Nada de esto está ejecutado todavía.** Los scripts están listos y probados en sintaxis; el deploy a
> Producción se corre con la aprobación de Ezequiel (panel de aprobaciones del tablero).

## Qué queda dónde

| Qué | Dónde |
|---|---|
| App (web + servidor + migraciones) | `/opt/tms/app` (la cambia `scripts/deploy.sh`), usuario de sistema `tms` |
| Node | `/opt/tms/node` (copia del de la pizarra, ≥ 22.13) |
| Ajustes y secretos | `/opt/tms/.env` (600). Se cambian con `sudo /opt/tms/cargar-variable.sh CLAVE` |
| Servicio | `tms.service` en **127.0.0.1:8099** (sólo loopback; nginx es la única puerta), `MemoryMax=2G` |
| Base | PostgreSQL 16 del servidor (el de Odoo; sus datos ya están en `/mnt/datos/postgresql`), base y rol `tms`, por socket con `peer` (sin contraseña) |
| Datos y fotos de remitos | `/mnt/datos/tms/{data,archivos}` (disco de datos de 1 TB: el del sistema tiene 30 GB, al 74 %) |
| Respaldos | `tms-respaldo.timer`: `pg_dump` cada hora (48 h completas + uno por día 30 días) y espejo de las fotos en `/mnt/datos/tms/respaldos`; además un `pg_dump` antes de cada deploy (`deploy-*.dump`, los últimos 30) |
| Mapa vial | OSRM propio: `osrm.service` en **127.0.0.1:5000** (`/opt/osrm`, datos en `/mnt/datos/osrm`), `osrm-actualizar.timer` los domingos 04:30 |
| nginx | `/etc/nginx/sites-available/tms` (enlazado en `sites-enabled`), copia en `infra/nginx/tms.conf` |
| Página de "próximamente" | `/var/www/tms/pronto.html` (copia en `infra/nginx/pronto.html`) |

Copias versionadas de todo lo que se instala: `infra/` (como `walden/infra` para el ERP). Si se cambia algo en el
servidor a mano, actualizarlo acá.

## Antes de empezar

- **DNS**: `tms.sebigus.com.ar` → `191.239.245.105` (registro A en GoDNS). Al 5/10 resolvía en Google y en 5 de los
  6 servidores de GoDNS: antes de pedir el certificado, comprobar los 6 (paso 5).
- Llave ssh de `admin` en la PC (la misma de la pizarra y el ERP).
- Odoo: el usuario de API `api.tms` y su clave (lo crea Ezequiel, ver [odoo.md](odoo.md#el-usuario-de-api-apitms-lo-crea-ezequiel)).
  Sin él el TMS arranca igual, pero no lee pedidos.

## Primera vez (en este orden)

### 1. Preparar el servidor — `bash scripts/preparar-servidor.sh`

Usuario `tms`, `/opt/tms` (Node, `.env` desde [`.env.ejemplo`](../.env.ejemplo), `cargar-variable.sh`, `usuarios.sh`,
`respaldo.sh`), `/mnt/datos/tms` y las unidades de systemd (`tms.service` queda instalado pero no habilitado: lo
habilita el primer deploy). No toca nginx, ni la base, ni la app. Repetirlo no rompe nada y **no pisa** un `.env`
que ya exista.

### 2. Crear la base — `bash scripts/crear-base.sh`

Rol `tms` (sin superusuario, sin crear bases ni roles, sin acceso a `odoo_prod`) dueño de la base `tms`; nadie más
se conecta a ella. Anota en `/opt/tms/.env`:

```
DATABASE_URL=postgresql://tms@/tms?host=/var/run/postgresql
```

Las tablas las crea el TMS al arrancar (migraciones de `server/db/migrations`).

### 3. Las claves

En el servidor (`ssh admin@191.239.245.105`). El valor va **siempre por la entrada estándar** (pegar + Enter +
Ctrl+D), nunca como argumento:

```bash
# Odoo (cuando exista api.tms; ver docs/odoo.md). Lo demás de Odoo ya viene en el .env (jsonrpc, 127.0.0.1:8069,
# odoo_prod, api.tms, ODOO_ESCRITURA=0).
sudo /opt/tms/cargar-variable.sh ODOO_CLAVE

# API del WMS (docs/api-wms.md): se genera y se carga sin que pase por la pantalla.
openssl rand -hex 32 | sudo /opt/tms/cargar-variable.sh TMS_API_KEY
sudo grep ^TMS_API_KEY= /opt/tms/.env          # para dársela a quien programa el WMS

# Nominatim (segunda opinión de las direcciones) pide un correo de contacto.
echo logistica@sebigus.com.ar | sudo /opt/tms/cargar-variable.sh NOMINATIM_EMAIL
```

Claves permitidas: `ODOO_*`, `TMS_API_KEY`, `OSRM_URL`, `NOMINATIM_EMAIL`, `GEOCODER`. Cada cambio deja una copia del
`.env` anterior (`/opt/tms/env.antes-*`, las últimas 10) y reinicia el TMS si ya está andando.

### 4. Mapa vial — `bash scripts/osrm/instalar.sh`

Se puede correr antes o después del deploy (sin OSRM, el TMS estima los tiempos por distancia y lo avisa en el log).
Tarda **~45 minutos** la primera vez, con prioridad baja (4 núcleos de 8; Odoo no lo nota):

1. Paquetes de Debian para compilar OSRM (Debian 12 no lo trae empaquetado y en el servidor no hay Docker): los mismos
   de la imagen oficial de OSRM sobre bookworm (Boost 1.81, TBB, Lua 5.4…), más `osmium-tool`. ~300 MB en el disco
   del sistema.
2. Compila OSRM **v6.0.0** en `/mnt/datos/osrm/compilar` (~30 min) y lo instala en `/opt/osrm`.
3. `/opt/osrm/actualizar.sh` baja Argentina de Geofabrik (~400 MB, verifica el MD5), recorta el AMBA con margen
   (`-59.80,-35.60,-57.60,-33.90`: Campana y Luján a Brandsen y La Plata), lo procesa con el perfil de **auto** (CH),
   lo prueba en el puerto 5099 (Obelisco → Pompeya y una matriz con Morón y La Plata) y recién ahí lo pone en uso.
4. `osrm.service` en 127.0.0.1:5000 con `--max-table-size 1000` (el TMS pide matrices de hasta 1000 puntos).

Corre como un servicio pasajero (`osrm-instalar`): si se corta la conexión, sigue; el avance se retoma con
`sudo journalctl -u osrm-instalar -f`. Cada domingo 04:30 `osrm-actualizar.timer` rearma el mapa si Geofabrik tiene
uno más nuevo (unos segundos sin OSRM al cambiar). A mano: `sudo systemctl start osrm-actualizar`; para forzarlo
aunque no haya cambios: `sudo FORZAR=1 /opt/osrm/actualizar.sh`.

> El perfil de auto no sabe de las restricciones para camiones (horarios de carga y descarga en CABA, calles
> prohibidas): los tiempos son de un vehículo liviano y el factor de tráfico por franja lo pone el TMS.

### 5. nginx, página de "próximamente" y certificado

Esto lo hace el coordinador con la aprobación de Ezequiel (toca el nginx que comparten todas las apps):

```bash
# Desde la PC
scp infra/nginx/tms.conf infra/nginx/pronto.html admin@191.239.245.105:/tmp/

# En el servidor
sudo install -d -m 755 /var/www/tms
sudo install -m 644 -o root -g root /tmp/pronto.html /var/www/tms/pronto.html
sudo install -m 644 -o root -g root /tmp/tms.conf /etc/nginx/sites-available/tms
sudo ln -s /etc/nginx/sites-available/tms /etc/nginx/sites-enabled/tms
sudo nginx -t && sudo systemctl reload nginx
rm /tmp/tms.conf /tmp/pronto.html

# Los 6 servidores de GoDNS tienen que responder 191.239.245.105 (Let's Encrypt puede preguntarle a cualquiera)
for i in 1 2 3 4 5 6; do echo "ns$i: $(dig +short tms.sebigus.com.ar @ns$i.godns.net)"; done

sudo certbot --nginx -d tms.sebigus.com.ar --redirect
```

Qué hace `infra/nginx/tms.conf`:

- Proxy de todo a **127.0.0.1:8099** con `Host`, `X-Forwarded-For`, `X-Forwarded-Proto` y `X-Real-IP` repetidos en
  cada `location` (si una `location` define algún `proxy_set_header`, no hereda los del `server`).
- **`/api/vivo` sin buffer** (Server-Sent Events: `proxy_buffering off`, una hora de lectura).
- **`client_max_body_size 25m`** (las fotos de los remitos firmados que sube el chofer; el TMS acepta hasta 12 MB).
- **502/503/504 → `/var/www/tms/pronto.html`** para las pantallas (antes del primer deploy y unos segundos en cada
  uno). La página toma el tema del TMS y se recarga sola cuando `/api/sistema/salud` vuelve a responder. La API no
  muestra esa página: si el TMS no responde, contesta un JSON 503 con el motivo (para la web, la app del chofer y el WMS).
- Es la versión **antes de certbot** (puerto 80): `certbot --nginx` le suma el bloque 443 y la redirección, y lo
  renueva solo. Después, la copia del servidor es la que manda.

Comprobación: `curl -sI https://tms.sebigus.com.ar` → 200 con la página de "próximamente" (antes del deploy) o la app.

### 6. Primer deploy — `bash scripts/deploy.sh`

Compila y corre los tests en la PC (`SIN_TESTS=1` para saltearlos), sube el paquete, instala dependencias en
`/opt/tms/app.new`, cambia de versión, habilita y arranca `tms.service` y espera `/api/sistema/salud`. En el primer
arranque el TMS crea las tablas, el depósito (con ubicación **provisoria**) y los usuarios iniciales:

```bash
sudo cat /mnt/datos/tms/data/credenciales-iniciales.txt     # ezequiel (admin), logistica (analista), monitor
sudo rm /mnt/datos/tms/data/credenciales-iniciales.txt      # después de anotarlas
```

### 7. Después del primer ingreso

- Cambiar las contraseñas iniciales y crear a los analistas:
  `sudo /opt/tms/usuarios.sh crear <usuario> "<Nombre>" analista` (imprime la contraseña), `… listar`,
  `… contrasena <usuario>`, `… desactivar <usuario>`.
- **Configuración → Depósito**: corregir la ubicación del Parque Logístico Sur (se crea con un punto provisorio).
- Mirar el log del arranque: `sudo journalctl -u tms -n 50 -o cat` (los avisos empiezan con ⚠).

## Deploys siguientes

```bash
bash scripts/deploy.sh
```

Antes de cambiar de versión hace un `pg_dump` (`/mnt/datos/tms/respaldos/deploy-<fecha>.dump`). Las pestañas abiertas
siguen andando (se conservan los archivos de la versión anterior de la última semana). Si la versión nueva no
arranca en 60 s, **vuelve sola a la anterior** y muestra las últimas líneas del log. La base no se restaura sola
(las migraciones suman tablas y columnas; la versión anterior anda igual): el comando para volverla atrás queda
impreso.

## Comprobar que anda

```bash
curl -fsS https://tms.sebigus.com.ar/api/sistema/salud                       # {"ok":true,"version":…}
ssh admin@191.239.245.105 'systemctl is-active tms osrm; systemctl list-timers tms-respaldo osrm-actualizar --no-pager'
ssh admin@191.239.245.105 'sudo journalctl -u tms --since today -o cat | grep -E "⚠|✖"'
ssh admin@191.239.245.105 'curl -s "http://127.0.0.1:5000/route/v1/driving/-58.3816,-34.6037;-58.4183,-34.6466?overview=false" | head -c 200'
```

En la web: ingresar, ver los pedidos de Odoo en el mapa, armar una jornada (los tiempos tienen que venir de OSRM:
el arranque dice `Mapa vial: osrm`), y En vivo tiene que actualizarse solo, al instante (si nginx tuviera buffer en
`/api/vivo`, los cambios llegarían de a tandas o no llegarían).

## Volver atrás

- **Una versión de la app**: `scripts/deploy.sh` vuelve sola si la nueva no arranca. Para volver a mano a una versión
  anterior: `git checkout <commit>` en la PC y `bash scripts/deploy.sh` de nuevo.
- **La base**: con el servicio parado,
  ```bash
  sudo systemctl stop tms
  sudo -u tms pg_restore --clean --if-exists --no-owner -d "postgresql://tms@/tms?host=/var/run/postgresql" /mnt/datos/tms/respaldos/<archivo>.dump
  sudo systemctl start tms
  ```
  Los respaldos: `deploy-*.dump` (antes de cada deploy) y `cada-hora/tms-*.dump`.
- **El mapa vial**: `/mnt/datos/osrm/versiones/` guarda la versión en uso y la anterior;
  `sudo ln -sfn versiones/<fecha> /mnt/datos/osrm/actual && sudo systemctl restart osrm`.
- **Apagar el TMS** (las pantallas muestran "próximamente"): `sudo systemctl disable --now tms`.
- **Cortarle Odoo**: `echo 0 | sudo /opt/tms/cargar-variable.sh ODOO_ESCRITURA` (deja de escribir) o, en Odoo,
  archivar el usuario `api.tms`.

## Operación diaria

| Para | Comando (en el servidor) |
|---|---|
| Ver el log | `sudo journalctl -u tms -f -o cat` |
| Reiniciar | `sudo systemctl restart tms` |
| Cambiar un ajuste o una clave | `sudo /opt/tms/cargar-variable.sh CLAVE` (valor por la entrada estándar) |
| Usuarios | `sudo /opt/tms/usuarios.sh listar \| crear \| contrasena \| desactivar` |
| Respaldo ahora | `sudo systemctl start tms-respaldo && ls -lt /mnt/datos/tms/respaldos/cada-hora \| head` |
| Actualizar el mapa vial | `sudo systemctl start osrm-actualizar` (`journalctl -u osrm-actualizar -f`) |
| Foto de Odoo para desarrollar | en la PC: `bash scripts/foto-odoo.sh` (sólo lectura, por ssh) |

## Espacio en disco

El disco del sistema (`/`, 30 GB) está al 74 %: **nada del TMS crece ahí**. La base (PostgreSQL ya vive en
`/mnt/datos/postgresql`), las fotos, los respaldos, el mapa vial y la compilación de OSRM van en `/mnt/datos`
(1 TB, 11 %). En `/` sólo quedan `/opt/tms` (~250 MB con Node y las dependencias), `/opt/osrm` (~50 MB) y los paquetes de Debian para
OSRM (~300 MB). `tms.service` y `osrm.service` tienen `ProtectSystem=strict`: sólo pueden escribir en sus carpetas de
`/mnt/datos`.

## Archivos

| En el repo | En el servidor |
|---|---|
| `scripts/preparar-servidor.sh` → `infra/servidor/preparar.sh` | (una vez) usuario, carpetas, Node, `.env`, unidades |
| `scripts/crear-base.sh` | rol y base `tms`; `DATABASE_URL` en `/opt/tms/.env` |
| `scripts/deploy.sh` | `/opt/tms/app` |
| `.env.ejemplo` | `/opt/tms/.env` (la primera vez) |
| `infra/servidor/cargar-variable.sh` | `/opt/tms/cargar-variable.sh` |
| `infra/servidor/usuarios.sh` | `/opt/tms/usuarios.sh` |
| `infra/servidor/respaldo.sh` | `/opt/tms/respaldo.sh` |
| `infra/systemd/tms.service`, `tms-respaldo.{service,timer}` | `/etc/systemd/system/` |
| `infra/nginx/tms.conf` | `/etc/nginx/sites-available/tms` (+ enlace en `sites-enabled`) |
| `infra/nginx/pronto.html` | `/var/www/tms/pronto.html` |
| `scripts/osrm/instalar.sh` → `scripts/osrm/servidor.sh` | `/opt/osrm`, usuario `osrm`, `/mnt/datos/osrm` |
| `scripts/osrm/actualizar.sh` | `/opt/osrm/actualizar.sh` |
| `infra/systemd/osrm.service`, `osrm-actualizar.{service,timer}` | `/etc/systemd/system/` |
| `scripts/foto-odoo.sh` | (no instala nada: lee `odoo_prod` y guarda `data/snapshot-odoo.json` en la PC) |
