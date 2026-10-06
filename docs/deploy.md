# Deploy del TMS (runbook)

`https://tms.sebigus.com.ar` en el servidor de Azure de Sebigus (`admin@191.239.245.105`, Debian 12), el mismo de
Odoo, el ERP de Walden y las otras apps. Todo se maneja desde la PC con Git Bash y la llave
`~/.ssh/id_ed25519` (variables `TMS_HOST` y `TMS_KEY` para cambiarlas).

> **Nada de esto está ejecutado todavía**, salvo nginx con el certificado (paso 5, certbot ya agregó el bloque 443):
> ahí **falta prender HTTP/2** ([cómo](#hoy-prender-http2-en-el-servidor)). Los scripts están listos y probados en
> sintaxis; el deploy a Producción se corre con la aprobación de Ezequiel (panel de aprobaciones del tablero).

## Qué queda dónde

| Qué | Dónde |
|---|---|
| App (web + servidor + migraciones) | `/opt/tms/app` (la cambia `scripts/deploy.sh`), usuario de sistema `tms` |
| Node | `/opt/tms/node` (copia del de la pizarra, ≥ 22.13; de root) |
| Dueños | `/opt/tms`, `/mnt/datos/tms`, Node, los scripts y el `.env` son de **root**: `tms` sólo escribe en la app (`/opt/tms/app`, la cambia el deploy) y en `/mnt/datos/tms/{data,archivos,respaldos,npm}`. Lo que corre como `tms` (el `npm ci` del deploy con los scripts de instalación de las dependencias, `usuarios.sh`) no puede reemplazar lo que root ejecuta con `sudo` ni hacerle escribir otro archivo |
| Ajustes y secretos | `/opt/tms/.env` (`root:tms` 640: sólo root lo cambia). Se cambian con `sudo /opt/tms/cargar-variable.sh CLAVE` |
| Servicio | `tms.service` en **127.0.0.1:8099** (sólo loopback; nginx es la única puerta), `MemoryMax=2G` |
| Base | PostgreSQL 16 del servidor (el de Odoo; sus datos ya están en `/mnt/datos/postgresql`), base y rol `tms`, por socket con `peer` (sin contraseña) |
| Datos y fotos de remitos | `/mnt/datos/tms/{data,archivos}` (disco de datos de 1 TB: el del sistema tiene 30 GB, al 74 %) |
| Respaldos | `tms-respaldo.timer`: `pg_dump` cada hora (48 h completas + uno por día 30 días) y espejo de las fotos en `/mnt/datos/tms/respaldos`; además un `pg_dump` antes de cada deploy (`deploy-*.dump`, los últimos 30) |
| Mapa vial | OSRM propio (v5.27.1 ya compilado, MLD): `osrm.service` en **127.0.0.1:5000**, programa y datos en `/mnt/datos/tms/osrm`, `/opt/osrm/actualizar.sh`, `osrm-actualizar.timer` los domingos 04:30 |
| nginx | `/etc/nginx/sites-available/tms` (enlazado en `sites-enabled`), copia en `infra/nginx/tms.conf` |
| Rastreadores GPS (Traccar) | **No instalado todavía** (lo aprueba Ezequiel cuando estén los equipos): `/opt/traccar`, servicio `traccar`, puertos 5027 (Teltonika) y 5004 (Queclink) abiertos en el NSG, reenvía al TMS en 127.0.0.1:8099. Copias en `infra/traccar/`; runbook en [rastreadores.md](rastreadores.md) |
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
`respaldo.sh`, `restaurar.sh`), `/mnt/datos/tms` y las unidades de systemd (`tms.service` queda instalado pero no habilitado: lo
habilita el primer deploy). No toca nginx, ni la base, ni la app. Repetirlo no rompe nada y **no pisa** un `.env`
que ya exista. En un servidor preparado con una versión anterior (que dejaba `/opt/tms`, `/mnt/datos/tms`, Node y el
`.env` del usuario `tms`), volver a correrlo corrige los dueños antes del próximo deploy.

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

# Rastreadores GPS (cuando se instale Traccar: docs/rastreadores.md). Sin ella el ingreso de posiciones está apagado.
openssl rand -hex 32 | sudo /opt/tms/cargar-variable.sh RASTREO_CLAVE
```

Claves permitidas: `ODOO_*`, `TMS_API_KEY`, `OSRM_URL`, `NOMINATIM_EMAIL`, `GEOCODER`, `RASTREO_CLAVE`, `RASTREO_CLAVE_OSMAND`. Cada cambio deja una copia del
`.env` anterior (`/opt/tms/env.antes-*`, las últimas 10) y reinicia el TMS si ya está andando.

### 4. Mapa vial — `bash scripts/osrm/instalar.sh`

Se puede correr antes o después del deploy (sin OSRM, el TMS estima los tiempos por distancia y lo avisa en el log).
**No compila ni instala paquetes** (nada de `apt`): tarda **~5–10 minutos**, con prioridad baja (4 núcleos de 8; Odoo
no lo nota):

1. Usuario de sistema `osrm` (sin login) y `/mnt/datos/tms/osrm` (todo en el disco de datos).
2. Baja OSRM **v5.27.1 ya compilado** para Linux (release de GitHub, ~7,7 MB) y sus perfiles (`car.lua` y `lib/`, del
   paquete npm `@project-osrm/osrm@5.27.1`), los dos verificados por **SHA-256**, en
   `/mnt/datos/tms/osrm/programa/v5.27.1` (de root; `osrm` sólo los ejecuta). Traen su `libtbb.so.12` al lado y el
   resto enlazado estático: arrancan con `LD_LIBRARY_PATH` apuntando a esa carpeta. Verificado en el servidor (Debian
   12, glibc 2.36). Los de **v6 y v26 no sirven**: piden glibc 2.38 o más.
3. `/opt/osrm/actualizar.sh` baja Argentina de Geofabrik (~430 MB, verifica el MD5) y recorta el AMBA con margen
   (`-59.80,-35.60,-57.60,-33.90`: Campana y Luján a Brandsen y La Plata; cubre la zona de reparto de fábrica) **sin
   osmium**: el perfil `scripts/osrm/tms.lua` (el de auto de OSRM) descarta las calles de afuera del recorte, que va
   como GeoJSON con `--location-dependent-data`. Lo procesa con **MLD** (`osrm-extract` + `osrm-partition` +
   `osrm-customize`) con `nice`/`ionice` como el usuario `osrm`, lo prueba en el puerto 5099 (Obelisco → Pompeya y
   una matriz con Morón, La Plata, Pilar y Escobar) y recién ahí lo pone en uso.
4. `osrm.service` en 127.0.0.1:5000 con `--algorithm mld`, `--max-table-size 1000` (el TMS pide matrices de hasta
   1000 puntos) y el `LD_LIBRARY_PATH` en la unidad; corre como `osrm`, sin capacidades y con `ProtectSystem=strict`.

Medido en desarrollo (Windows, OSRM v26, la misma Argentina y el mismo recorte): `osrm-extract` **46 s** con un pico de
**2,4 GB** de RAM, `osrm-partition` 8 s (0,4 GB); el mapa ocupa ~470 MB en disco y **~350 MB** de RAM al servir; una
tabla de 150×150 puntos del AMBA tarda **~0,2 s**. En el servidor, con 4 hilos y prioridad baja, el extract va a tardar
unas 3–4 veces más. `osrm-actualizar.service` tiene un techo de 6 GB (sin recorte, `OSRM_BBOX=` vacío, pide bastante
más).

Corre como un servicio pasajero (`osrm-instalar`): si se corta la conexión, sigue; el avance se retoma con
`sudo journalctl -u osrm-instalar -f`. Cada domingo 04:30 `osrm-actualizar.timer` rearma el mapa si Geofabrik tiene
uno más nuevo (unos segundos sin OSRM al cambiar). A mano: `sudo systemctl start osrm-actualizar`; para forzarlo
aunque no haya cambios: `sudo FORZAR=1 /opt/osrm/actualizar.sh`. Ajustes en `/opt/osrm/actualizar.env`
(`OSRM_BBOX`, `OSRM_PBF_URL`, `HILOS`).

**Otra versión de OSRM** (`OSRM_VERSION=… bash scripts/osrm/instalar.sh`, con sus SHA-256): los programas de una
versión no leen los mapas armados por otra, así que la nueva queda en `programa/<versión>` como **pendiente**
(`programa/pendiente`) y la que está en uso sigue andando con su mapa. `actualizar.sh` arma el mapa con la pendiente,
lo prueba en el puerto 5099 y recién ahí cambia programa y mapa juntos; si algo falla, queda todo como estaba (y lo
reintenta el domingo). Los programas de cada versión quedan en `programa/` para volver a mano.

> El perfil de auto no sabe de las restricciones para camiones (horarios de carga y descarga en CABA, calles
> prohibidas): los tiempos son de un vehículo liviano y el factor de tráfico por franja lo pone el TMS.

### 5. nginx, página de "próximamente" y certificado

Esto lo hace el coordinador con la aprobación de Ezequiel (toca el nginx que comparten todas las apps).

#### Hoy: prender HTTP/2 en el servidor

En el servidor ya está el sitio con el certificado: `certbot --nginx --redirect` le agregó el bloque 443 a
`/etc/nginx/sites-available/tms` con `listen 443 ssl; # managed by Certbot`. Falta **HTTP/2** en esa línea:

```bash
# En el servidor
sudo cp /etc/nginx/sites-available/tms /root/nginx-tms.antes-http2
sudo sed -i 's/listen 443 ssl;/listen 443 ssl http2;/' /etc/nginx/sites-available/tms
grep -n 'listen' /etc/nginx/sites-available/tms          # → listen 443 ssl http2; # managed by Certbot
sudo nginx -t && sudo systemctl reload nginx             # si nginx -t falla: volver a /root/nginx-tms.antes-http2

# Desde la PC: tiene que decir 2
curl -s -o /dev/null -w '%{http_version}\n' https://tms.sebigus.com.ar/api/sistema/salud
```

Por qué: cada pestaña del TMS tiene abierta una conexión larga a `/api/vivo` (En vivo, los avisos de otros
analistas, Odoo). Con HTTP/1.1 el navegador abre a lo sumo **6 conexiones por servidor, compartidas por todas las
pestañas**: con Planificar, En vivo, Destinos y Costos abiertos, lo demás quedaba en cola para siempre
("Cargando…"). Con HTTP/2 todo va por una sola conexión. (La web además junta los canales de todas las pestañas
del navegador en una sola conexión, en un SharedWorker, y cada pestaña suelta los suyos al salir de la página; si el
navegador no tiene SharedWorker, es una por pestaña: `src/lib/vivo.ts`.)

- En nginx 1.22 (el de Debian 12) `http2` es del **puerto**, no del sitio: vale para todos los sitios del 443 del
  servidor. El ERP y la pizarra de Walden ya lo piden en su bloque, así que de hecho puede que ya esté andando; igual
  va explícito en el del TMS para no depender de otro sitio (Walden se muda).
- Ver la línea con `grep` en vez de confiar en el `sed`: si certbot dejó otra variante (por ejemplo
  `listen [::]:443 ssl ipv6only=on;`), agregarle `http2` a mano a cada `listen … 443 ssl`.
- La copia del repo (`infra/nginx/tms.conf`) ya es la versión después de certbot con `http2`: instalarla en vez de
  editar da lo mismo, pero antes comparar con `diff` lo que haya en el servidor (si alguien cambió algo allá, se
  pierde).

#### Desde cero (un servidor nuevo)

El bloque 443 necesita el certificado para que `nginx -t` pase: primero el certificado (`certonly` no toca la
configuración), después el sitio.

```bash
# Desde la PC
scp infra/nginx/tms.conf infra/nginx/pronto.html admin@191.239.245.105:/tmp/

# En el servidor
sudo install -d -m 755 /var/www/tms
sudo install -m 644 -o root -g root /tmp/pronto.html /var/www/tms/pronto.html

# Los 6 servidores de GoDNS tienen que responder 191.239.245.105 (Let's Encrypt puede preguntarle a cualquiera)
for i in 1 2 3 4 5 6; do echo "ns$i: $(dig +short tms.sebigus.com.ar @ns$i.godns.net)"; done

sudo certbot certonly --nginx -d tms.sebigus.com.ar --deploy-hook 'systemctl reload nginx'
ls /etc/letsencrypt/options-ssl-nginx.conf /etc/letsencrypt/ssl-dhparams.pem   # los deja certbot (acá ya estaban)

sudo install -m 644 -o root -g root /tmp/tms.conf /etc/nginx/sites-available/tms
sudo ln -s /etc/nginx/sites-available/tms /etc/nginx/sites-enabled/tms
sudo nginx -t && sudo systemctl reload nginx
rm /tmp/tms.conf /tmp/pronto.html
```

Qué hace `infra/nginx/tms.conf`:

- **https con HTTP/2** (`listen 443 ssl http2`); el 80 sólo redirige a https (y atiende las validaciones de Let's
  Encrypt).
- Proxy de todo a **127.0.0.1:8099** con `Host`, `X-Forwarded-For`, `X-Forwarded-Proto` y `X-Real-IP` repetidos en
  cada `location` (si una `location` define algún `proxy_set_header`, no hereda los del `server`).
- **`/api/vivo` sin buffer** (Server-Sent Events: `proxy_buffering off`, una hora de lectura).
- **`client_max_body_size 25m`** (las fotos de los remitos firmados que sube el chofer; el TMS acepta hasta 12 MB).
- **502/503/504 → `/var/www/tms/pronto.html`** para las pantallas (antes del primer deploy y unos segundos en cada
  uno). La página toma el tema del TMS y se recarga sola cuando `/api/sistema/salud` vuelve a responder. La API no
  muestra esa página: si el TMS no responde, contesta un JSON 503 con el motivo (para la web, la app del chofer y el WMS).
- Es la versión **después de certbot** (con las líneas `# managed by Certbot`), como queda en el servidor. Si se
  cambia algo allá a mano, actualizarlo acá (y viceversa).

Comprobación: `curl -sI https://tms.sebigus.com.ar` → 200 con la página de "próximamente" (antes del deploy) o la app,
y `curl -s -o /dev/null -w '%{http_version}\n' https://tms.sebigus.com.ar/api/sistema/salud` → `2`.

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

### 8. Rastreadores GPS — cuando Ezequiel lo apruebe y estén los equipos

Traccar en el mismo servidor (recibe los protocolos de los equipos y le reenvía cada posición al TMS), la clave
`RASTREO_CLAVE`, los puertos 5027/5004 en el NSG de Azure y la regla de nginx que cierra `/api/rastreo/traccar` desde
afuera: todo paso a paso en [rastreadores.md](rastreadores.md). El TMS ya está listo (Flota › Rastreadores GPS,
Planificar, la hoja de ruta, En vivo); sin Traccar los rastreadores simplemente no mandan.

## Deploys siguientes

```bash
bash scripts/deploy.sh
```

Antes de cambiar de versión hace un `pg_dump` (`/mnt/datos/tms/respaldos/deploy-<fecha>.dump`). Las pestañas abiertas
siguen andando: `scripts/conservar-assets.sh` copia a la versión nueva **todos** los archivos de la que estaba en uso
(sin importar cuándo se compiló) y los heredados de versiones anteriores durante una semana; si igual falta uno (una
pestaña abierta hace semanas), la web se recarga sola una vez y queda en la versión nueva. Si la versión nueva no
arranca en 60 s, **vuelve sola a la anterior** y muestra las últimas líneas del log. La base no se restaura sola
(las migraciones suman tablas y columnas; la versión anterior anda igual): el comando para volverla atrás queda
impreso (`sudo /opt/tms/restaurar.sh <respaldo>`, ver abajo).

## Comprobar que anda

```bash
curl -fsS https://tms.sebigus.com.ar/api/sistema/salud                       # {"ok":true,"version":…}
curl -s -o /dev/null -w '%{http_version}\n' https://tms.sebigus.com.ar/       # 2 (HTTP/2: si dice 1.1, paso 5)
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
- **La base**:
  ```bash
  sudo /opt/tms/restaurar.sh /mnt/datos/tms/respaldos/<archivo>.dump
  ```
  Arma una base **nueva** con el respaldo (en una sola transacción: si falla, no cambia nada), frena el TMS, guarda la
  base en uso como `tms_antes_<fecha>`, pone la restaurada en su lugar y vuelve a arrancar. Mientras cambia de base
  apaga el respaldo de cada hora (su `pg_dump` frenaría el cambio de nombre) y, si algo falla en el medio, deja todo
  como estaba: la base en uso con su nombre, el TMS andando y el respaldo prendido. Cuando todo anda:
  `sudo -u postgres dropdb tms_antes_<fecha>`. **No** usar `pg_restore --clean` sobre la base en uso: sólo borra lo
  que está en el respaldo, así que las tablas y claves foráneas que sumó una migración más nueva quedan, los DROP
  fallan y sale una mezcla de datos nuevos y viejos (y pg_restore termina con error).
  Los respaldos: `deploy-*.dump` (antes de cada deploy) y `cada-hora/tms-*.dump`.
- **El mapa vial**: `/mnt/datos/tms/osrm/versiones/` guarda la versión en uso y la anterior;
  `sudo ln -sfn versiones/<fecha> /mnt/datos/tms/osrm/actual && sudo systemctl restart osrm`.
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
`/mnt/datos/postgresql`), las fotos, los respaldos y el mapa vial (programa y datos de OSRM) van en `/mnt/datos`
(1 TB, 11 %). En `/` sólo quedan `/opt/tms` (~250 MB con Node y las dependencias) y `/opt/osrm` (el script de
actualización y su `.env`, unos KB): OSRM no instala paquetes. `tms.service` y `osrm.service` tienen `ProtectSystem=strict`: sólo pueden escribir en sus carpetas de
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
| `infra/servidor/restaurar.sh` | `/opt/tms/restaurar.sh` |
| `infra/systemd/tms.service`, `tms-respaldo.{service,timer}` | `/etc/systemd/system/` |
| `infra/nginx/tms.conf` | `/etc/nginx/sites-available/tms` (+ enlace en `sites-enabled`) |
| `infra/nginx/pronto.html` | `/var/www/tms/pronto.html` |
| `scripts/osrm/instalar.sh` → `scripts/osrm/servidor.sh` | usuario `osrm`, `/mnt/datos/tms/osrm` (programa, perfiles con `tms.lua`, mapas) |
| `scripts/osrm/actualizar.sh` | `/opt/osrm/actualizar.sh` |
| `infra/systemd/osrm.service`, `osrm-actualizar.{service,timer}` | `/etc/systemd/system/` |
| `scripts/foto-odoo.sh` | (no instala nada: lee `odoo_prod` y guarda `data/snapshot-odoo.json` en la PC) |
