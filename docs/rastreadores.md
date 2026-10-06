# Rastreadores GPS (Traccar) — runbook

> **Nada de esto está instalado.** El TMS ya recibe posiciones (está todo programado y probado), pero **Traccar no se
> instaló en el servidor**: es un cambio de infraestructura que tiene que aprobar Ezequiel, y los equipos todavía no
> están comprados. Este documento dice qué comprar, cómo instalarlo y cómo configurar cada equipo (DEV-1102).

## Qué es y cómo anda

El transporte es tercerizado: los camiones y los choferes son de transportistas que van rotando. Se decidió **"B y A a la
vez"**:

- **B — un rastreador GPS portátil 4G de Sebigus por camión.** Se entrega en el depósito al cargar (con el código del
  chofer) y vuelve al final del día. Manda su posición solo, aunque el operario no tenga la app abierta.
- **A — la app del operario** ("Rutas Sebigus", Android), si va uno: además de la posición, marca las entregas, los "no
  pude" y las fotos de los remitos.

```
 equipo GPS (4G)  ──(su protocolo, TCP)──►  Traccar (en el servidor)  ──(HTTP JSON, 127.0.0.1:8099, clave)──►  TMS
   Teltonika   → puerto 5027                 recibe los protocolos                POST /api/rastreo/traccar
   Queclink    → puerto 5004                 binarios de cada marca                  │
                                                                                     ▼
 celular con Traccar Client ──(HTTPS, OsmAnd, ?clave=…)──────────────────►  GET /api/rastreo/osmand  (plan B)
                                                                                     │
                                                    la jornada que lleva ese rastreador a esa hora (posiciones)
                                                    → seguimiento, En vivo, ETA, geocercas, lo real
```

- **Traccar** (open source, Apache 2.0) entiende los protocolos binarios de cientos de modelos. El TMS no: Traccar
  recibe y **reenvía cada posición** al TMS en JSON ("position forwarding").
- **OsmAnd** es un protocolo HTTP simple. Lo usan la app **Traccar Client** (Android/iOS) y algunos equipos. Sirve para
  **probar sin Traccar** (con un celular) y como **plan B** (un celular viejo con chip en la guantera).
- En el TMS: **Flota › Rastreadores GPS** (alta, dónde está cada uno, batería, hace cuánto mandó, en qué camión está),
  **Planificar** (se elige al cargar: en el panel del camión o en la pantalla de los códigos), la **hoja de ruta** (dice
  cuál lleva, o deja el renglón para anotarlo) y **En vivo** (de dónde sale la posición —📡 rastreador / 📱 teléfono—,
  la batería de cada uno y los avisos: "no manda nada", "quedó en el depósito", batería baja).
- Con rastreador y teléfono a la vez, **manda el rastreador** y el teléfono cubre sus huecos (si va en el camión). Si el
  rastreador quedó olvidado en el depósito y el camión salió, manda el teléfono y En vivo lo avisa. Ver
  `shared/seguimiento.ts` (`trazaUnica`).
- Un rastreador está **en un solo camión a la vez**; se libera solo al terminar la jornada (y queda el registro de qué
  camión lo llevó y desde/hasta cuándo).

## Qué comprar (sugerido)

| Qué | Cuántos | Notas |
|---|---|---|
| Rastreadores portátiles **4G** | uno por camión del día + 1 o 2 de repuesto (hoy ~4 camiones por día → **6**) | Sugeridos: **Teltonika TMT250** o **Queclink GL320MG**. **Verificar con el proveedor que el modelo que se compra sea 4G** (LTE Cat-M1/NB-IoT o Cat 1) **y tenga las bandas de Argentina**: en el país se están apagando 2G y 3G, y el TMT250 "clásico" es de 2G (si no hay versión 4G, el GL320MG o un portátil LTE de Teltonika). Que tenga batería para un día entero reportando cada 30 s (se cargan cada noche) e imán o estuche para dejarlo en la cabina. |
| Chips de datos (M2M o de datos común) | uno por equipo | Plan de datos chico: un equipo que manda cada 30 s andando gasta del orden de **10–30 MB por mes** (ver con el proveedor; con 100 MB sobra). Que el plan y la red tengan la tecnología del equipo (Cat-M1/NB-IoT o LTE) en el AMBA. Anotar en Flota (la nota del rastreador) la línea de cada chip. |
| Cargadores USB y una estación de carga en el depósito | uno por equipo | Al volver se dejan cargando: el TMS los muestra "cargando" en Flota. |
| Etiquetas | — | "GPS 1", "GPS 2"… (el mismo nombre que en el TMS) y el IMEI. |

## Instalar Traccar en el servidor (cuando Ezequiel lo apruebe)

Servidor: `admin@191.239.245.105`, Debian 12, el mismo de Odoo de producción y del TMS. Todo con prioridad para Odoo:
**poca memoria** (Traccar es Java), **sólo los puertos de los protocolos que se usan**, la web de Traccar **sólo por
túnel**.

### 0. Antes

```bash
# En el servidor: cuánta memoria hay libre y cuánto usan los demás (Traccar con este ajuste usa ~300–400 MB).
free -h
systemctl status odoo tms osrm --no-pager | grep -E '●|Memory'
```

### 1. La clave del ingreso (en el TMS)

```bash
# Se genera y se carga sin que pase por la pantalla (reinicia el TMS).
openssl rand -hex 32 | sudo /opt/tms/cargar-variable.sh RASTREO_CLAVE
# Opcional, si se van a usar celulares con Traccar Client contra el TMS (plan B): otra clave sólo para OsmAnd (viaja en la URL).
openssl rand -hex 32 | sudo /opt/tms/cargar-variable.sh RASTREO_CLAVE_OSMAND
```

Sin `RASTREO_CLAVE` el ingreso de posiciones está apagado (`/api/rastreo/*` contesta 503). Flota › Rastreadores dice si
el servidor está recibiendo.

### 2. Bajar e instalar Traccar

La última versión estable 6.x de <https://github.com/traccar/traccar/releases> (el paquete "linux-64", que trae su
propio Java). **Mirar el nombre exacto del archivo en la página** y anotar acá su SHA-256 la primera vez.

```bash
cd /tmp
V=6.X                                  # ← la versión que corresponda
curl -fLO https://github.com/traccar/traccar/releases/download/v$V/traccar-linux-64-$V.zip
sha256sum traccar-linux-64-$V.zip      # ← anotarlo en este runbook
unzip traccar-linux-64-$V.zip
sudo ./traccar.run                     # instala en /opt/traccar (con su Java) y el servicio "traccar" (no lo arranca)
```

### 3. Configurarlo

Un usuario propio (el instalador lo deja corriendo como root) y la configuración del repo (`infra/traccar/`):

```bash
# Desde la PC
scp infra/traccar/traccar.xml infra/traccar/traccar-tms.conf admin@191.239.245.105:/tmp/

# En el servidor
sudo useradd --system --home-dir /opt/traccar --shell /usr/sbin/nologin traccar
sudo cp /opt/traccar/conf/traccar.xml /root/traccar.xml.original
sudo install -m 640 -o root -g traccar /tmp/traccar.xml /opt/traccar/conf/traccar.xml
# La clave del TMS en el reenvío (sin que pase por la pantalla):
CLAVE=$(sudo grep ^RASTREO_CLAVE= /opt/tms/.env | cut -d= -f2-)
sudo sed -i "s|CLAVE_DEL_TMS|$CLAVE|" /opt/traccar/conf/traccar.xml; unset CLAVE
sudo chown -R traccar:traccar /opt/traccar/data /opt/traccar/logs
sudo install -d -m 755 /etc/systemd/system/traccar.service.d
sudo install -m 644 /tmp/traccar-tms.conf /etc/systemd/system/traccar.service.d/tms.conf
sudo systemctl daemon-reload
```

Qué dice `infra/traccar/traccar.xml` (revisar las claves contra <https://www.traccar.org/configuration-file/> para la
versión instalada: algunas cambiaron de nombre entre versiones, por eso van las dos formas del reenvío):

- **Sólo los protocolos que se usan**: `protocols.enable` = `teltonika,gl200` (Teltonika en el **5027**, Queclink en el
  **5004**). Sin esto Traccar abre ~200 puertos y gasta memoria de más.
- **La web de Traccar sólo en 127.0.0.1:8082** (se entra por túnel, ver abajo).
- **Base embebida H2** (`/opt/traccar/data`): no hace falta otra base. El TMS ya guarda todo lo que importa, así que la
  de Traccar se puede borrar cuando crezca (ver "Mantenimiento").
- **Reenvío al TMS**: `forward.url` = `http://127.0.0.1:8099/api/rastreo/traccar`, JSON (`forward.type=json` en las
  versiones nuevas, `forward.json=true` en las viejas), la clave en `forward.header` (`Authorization: Bearer <clave>`) y
  reintentos si el TMS está reiniciando (`forward.retry.*`: el TMS es idempotente, una posición repetida entra una vez).
- `database.registerUnknown=true`: Traccar acepta cualquier equipo que le hable (no hay que darlos de alta también
  allá); el TMS sólo usa los que están dados de alta en Flota, y los otros los muestra para darlos de alta.

Qué dice `infra/traccar/traccar-tms.conf` (el agregado a la unidad de systemd): corre como el usuario `traccar`, Java con
**256 MB de heap** (`-Xmx256m`, recolector serial), **MemoryMax=512M** y prioridad baja (`Nice=10`) para no competirle a
Odoo.

### 4. Firewall: el NSG de Azure

Abrir **sólo** los puertos de los protocolos, desde cualquier IP (los equipos salen por la red celular, con IP que
cambia). **No** abrir el 8082 (la web de Traccar) ni el 5055.

| Prioridad | Nombre | Puerto | Protocolo | Origen | Para |
|---|---|---|---|---|---|
| 1010 | traccar-teltonika | 5027 | TCP | Internet | Teltonika (TMT250) |
| 1020 | traccar-queclink | 5004 | TCP | Internet | Queclink (GL320MG) |

En el portal de Azure: la máquina › Redes › Reglas de puerto de entrada › Agregar. Con la CLI (si está a mano):

```bash
az network nsg rule create -g <grupo> --nsg-name <nsg> -n traccar-teltonika --priority 1010 --direction Inbound \
  --access Allow --protocol Tcp --destination-port-ranges 5027 --source-address-prefixes Internet
az network nsg rule create -g <grupo> --nsg-name <nsg> -n traccar-queclink --priority 1020 --direction Inbound \
  --access Allow --protocol Tcp --destination-port-ranges 5004 --source-address-prefixes Internet
```

Revisar también el firewall de la máquina (en Debian 12 no viene ninguno prendido): `sudo nft list ruleset`.

### 5. nginx (defensa en profundidad)

Traccar le reenvía al TMS **directo a 127.0.0.1:8099**, sin pasar por nginx: desde afuera ese ingreso no hace falta.
`infra/nginx/tms.conf` ya trae `location = /api/rastreo/traccar { return 404; }`; aplicarlo como el resto de los
cambios de nginx (ver [deploy.md](deploy.md), paso 5: `diff`, `nginx -t`, `reload`). El de OsmAnd
(`/api/rastreo/osmand`) sí queda abierto: es el del plan B con un celular.

### 6. Arrancar y comprobar

```bash
sudo systemctl enable --now traccar
sudo journalctl -u traccar -n 30 --no-pager
sudo ss -tlnp | grep -E ':(5027|5004|8082)\b'   # 5027 y 5004 en 0.0.0.0, 8082 sólo en 127.0.0.1
sudo tail -f /opt/traccar/logs/tracker-server.log

# El TMS recibe (desde el servidor, como lo haría Traccar): tiene que decir {"ok":true,"estado":"desconocido"}
CLAVE=$(sudo grep ^RASTREO_CLAVE= /opt/tms/.env | cut -d= -f2-)
curl -s -X POST http://127.0.0.1:8099/api/rastreo/traccar -H "Authorization: Bearer $CLAVE" -H 'Content-Type: application/json' \
  -d '{"position":{"fixTime":"2026-10-06T12:00:00.000+00:00","latitude":-34.6383,"longitude":-58.3547,"speed":0,"valid":true,"attributes":{"batteryLevel":90}},"device":{"uniqueId":"PRUEBA"}}'
unset CLAVE
```

La web de Traccar, por túnel desde la PC: `ssh -L 8082:127.0.0.1:8082 admin@191.239.245.105` y abrir
<http://localhost:8082>. El primer usuario que se registra queda de administrador: crearlo enseguida y, en la
configuración del servidor de Traccar, desmarcar el registro de usuarios (que nadie más pueda crearse uno).

### Volver atrás

```bash
sudo systemctl disable --now traccar
# y sacar las reglas 5027/5004 del NSG. El TMS sigue igual (los rastreadores quedan "callados").
```

## Configurar un equipo

1. **Darlo de alta en el TMS**: Flota › Rastreadores GPS › Dar de alta: el nombre ("GPS 1") y el **IMEI** (está en la
   etiqueta y en la caja; en Traccar es el "identificador"). Si el equipo ya mandó algo, Flota lo muestra arriba ("Llegan
   datos de un equipo que no está dado de alta") con un botón para darlo de alta.
2. **El chip**: el APN de la empresa del chip. Los habituales (confirmar con el proveedor; los planes M2M traen el suyo):
   Personal `datos.personal.com` (usuario y clave `datos`), Claro `igprs.claro.com.ar` (`clarogprs` / `clarogprs999`),
   Movistar `internet.gprs.unifon.com.ar` (`wap` / `wap`).
3. **A dónde manda**: servidor `tms.sebigus.com.ar` (o la IP `191.239.245.105`), **TCP**, puerto **5027** si es
   Teltonika o **5004** si es Queclink.
4. **Cada cuánto**: andando, **cada 30 s** (o cada 200 m o 30° de giro, lo primero que pase); quieto, **cada 2 a 5
   minutos**; y que mande un punto apenas arranca (por el acelerómetro). El TMS no toma como "sin señal" a un rastreador
   quieto que manda cada pocos minutos (hasta 15, `rastreadorQuietoSeg`), pero sí a uno andando que deja de mandar más de
   2,5 minutos.
5. **Que no se duerma** en la jornada (los modos de ahorro profundo cortan los envíos durante horas): el modo "en
   movimiento" con los intervalos de arriba; dormir sólo a la noche, cargando.

Por marca (los IDs y comandos exactos están en el manual de cada modelo: confirmarlos ahí):

- **Teltonika (TMT250)**: con el **Teltonika Configurator** por USB (pestañas *GPRS*: APN, dominio, puerto y protocolo
  TCP; *Data Acquisition*: "On Stop" y "Moving" con los períodos de arriba), o por SMS (con dos espacios adelante si no
  tiene usuario y clave de SMS): `  setparam 2001:<APN>;2002:<usuario>;2003:<clave>;2004:tms.sebigus.com.ar;2005:5027;2006:0`
  (los IDs de GPRS de la familia FMB/TMT).
- **Queclink (GL320MG)**: con el **Queclink Manage Tool** por USB, o por SMS con los comandos `AT+GTBSI` (APN),
  `AT+GTSRI` (servidor, puerto y modo TCP) y `AT+GTFRI` (intervalo de reporte); la contraseña por defecto es el nombre
  del modelo. El formato de cada comando está en el "@Track protocol" del modelo (pedírselo al proveedor).
- **Celular con Traccar Client** (prueba o plan B, sin Traccar): en la app, *Server URL* =
  `https://tms.sebigus.com.ar/api/rastreo/osmand?clave=<RASTREO_CLAVE_OSMAND o RASTREO_CLAVE>`, *Device identifier* =
  el que se dio de alta en Flota, *Frequency* = 30 s, *Location accuracy* = alta. (En desarrollo, contra la PC:
  `http://<ip-de-la-pc>:<API_PORT>/api/rastreo/osmand?clave=…`.)

Comprobar: en Flota el rastreador pasa a **"Mandando"**, con su posición en el mapa y su batería.

## El día a día

- **Al cargar**: entregarle el rastreador (cargado) al camión y elegirlo en Planificar (el camión › *Rastreador GPS*, o
  la pantalla de los *Códigos y hojas*). La hoja de ruta lo dice ("Rastreador GPS: GPS 2 · devolverlo al terminar").
  Sólo se puede asignar el día de la jornada; si estaba en otro camión, pregunta antes de pasarlo.
- **En vivo**: 📡 = la posición sale del rastreador, 📱 = del teléfono. Avisos: *"El rastreador GPS 2 no manda nada hace
  X min"* (apagado, sin batería, sin cobertura: el teléfono cubre si va uno), *"quedó en el depósito y el camión siguió
  sin él"* (lo dice la app del chofer), *"Batería del rastreador al X %"*. Se puede cambiar desde el panel del camión.
- **Al terminar**: se libera solo cuando la jornada termina (lo que manda hasta 5 minutos después todavía cuenta). A la
  noche, cargarlo.

## Variables del TMS

| Variable | Qué es |
|---|---|
| `RASTREO_CLAVE` | La clave que manda Traccar al reenviar (`Authorization: Bearer …` o `X-Clave-Rastreo`). Sin ella el ingreso está apagado. |
| `RASTREO_CLAVE_OSMAND` | Opcional: la de OsmAnd (va en la URL, `?clave=…`). Si no está, OsmAnd usa `RASTREO_CLAVE`. |

Las dos con `openssl rand -hex 32 | sudo /opt/tms/cargar-variable.sh <VARIABLE>`. Para cambiarlas: cargar la nueva en el
TMS y en `traccar.xml` (`forward.header`) y reiniciar Traccar.

## Mantenimiento

- **Logs de Traccar**: `/opt/traccar/logs` (rota solo, uno por día). Si crecen, `logger.rotate.interval` en `traccar.xml`.
- **La base de Traccar crece** (guarda cada posición). Como el TMS ya guarda lo suyo y `registerUnknown` vuelve a crear
  los equipos solos, se puede borrar cuando ocupe mucho: `sudo systemctl stop traccar && sudo rm /opt/traccar/data/database.*
  && sudo systemctl start traccar` (se pierde el usuario de la web de Traccar: crearlo de nuevo).
- **Otra base para Traccar** (si se quiere PostgreSQL en vez de H2): una base `traccar` con su rol en el PostgreSQL 16 del
  servidor (como `scripts/crear-base.sh` hace con `tms`, sin tocar `odoo_prod`) y `database.driver` /
  `database.url` en `traccar.xml`; ahí la limpieza es un `DELETE FROM tc_positions WHERE fixtime < now() - interval '30 days'
  AND id NOT IN (SELECT positionid FROM tc_devices WHERE positionid IS NOT NULL)` cada tanto.

## Problemas

| Pasa | Mirar |
|---|---|
| Flota: "Llegan datos de un equipo que no está dado de alta" | Darlo de alta con ese identificador. |
| El equipo no aparece en Traccar | APN, dominio/IP y puerto del equipo; el NSG (5027/5004); `sudo tail -f /opt/traccar/logs/tracker-server.log`. |
| Traccar lo ve pero el TMS no | La clave en `forward.header` (el TMS contesta 401 y Traccar reintenta); `forward.url`; `sudo journalctl -u tms -n 50`. |
| Flota dice "Mandando" pero En vivo no lo muestra | ¿Está asignado a un camión de hoy? (Planificar › el camión › Rastreador GPS). Lo que manda sin camión queda sólo como su última posición. |
| En vivo: "quedó en el depósito" | Alguien se olvidó de dárselo al camión: la posición sale del teléfono hasta que vuelvan a estar juntos. |
