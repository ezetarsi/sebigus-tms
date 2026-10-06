# El TMS y Odoo

El TMS lee de Odoo lo que hay que entregar y le devuelve lo que se planificó y lo que pasó en la
calle. Habla con el módulo **`tms_service`** de Odoo 19 (repo `ettt`) por **JSON-RPC** (`/jsonrpc`,
`execute_kw`) con un usuario propio, **`api.tms`**, y su **clave de API**.

| Variable | Qué es | Producción |
|---|---|---|
| `ODOO_MODO` | `jsonrpc` (Odoo de verdad), `snapshot` (la foto de `data/snapshot-odoo.json`) o `apagado` | `jsonrpc` |
| `ODOO_URL` | Dónde está Odoo | `https://odoo.sebigus.com.ar` (o `http://127.0.0.1:8069` si Odoo escucha ahí: no pasa por nginx) |
| `ODOO_DB` | La base | `odoo_prod` |
| `ODOO_USUARIO` | El usuario de API | `api.tms` |
| `ODOO_CLAVE` | Su clave de API (no la contraseña) | se carga con `infra/servidor/cargar-variable.sh` |
| `ODOO_ESCRITURA` | **El interruptor.** Sin `1`, el TMS no escribe nada en Odoo | `0` hasta que se pruebe; después `1` |
| `ODOO_HOJA_POR` | `jornada` (una hoja de ruta por citación, como hoy) o `vuelta` (una por vuelta) | `jornada` |
| `ODOO_CADA_MIN` | Cada cuántos minutos se lee Odoo | `5` |

Con la escritura apagada el TMS funciona igual: planifica, el chofer entrega, se calculan los costos.
Sólo deja de pasar a Odoo. Cada intento queda en el log y en la bitácora (`eventos`, tipos `odoo.*`).

## Qué lee (cada `ODOO_CADA_MIN` minutos y con "Leer Odoo")

| Modelo | Para qué | Campos |
|---|---|---|
| `tms.stock.picking` (remito TMS) | Lo que hay que entregar: los de los últimos 45 días, y por id los más viejos que en el TMS siguen abiertos (pendientes, planificados, no entregados) | `name`, `fecha_entrega`, `partner_id`, `partner_address_id`, `cantidad_bultos`, `cantidad_lineas`, `carrier_id`, `direccion_entrega`, `estado_despacho`, `delivery_state`, `estado_digip`, `codigo_wms`, `sale_id`, `amount_totals`, `tms_roadmap_line_id`/`tms_roadmap_id`/`tms_citation_id`… |
| `res.partner` | Cliente y dirección de entrega de esos remitos; el contacto de cada transportista | `name`, `complete_name`, `street`, `zip`, `city`, `state_id`, `partner_latitude/longitude`, `phone`, `vat`, `transportista_id` |
| `tms.transportista` | Empresas de transporte (y los expresos) | `partner_id` |
| `tms.transport` | Vehículos | `name`, patentes, `transport_type_id`, `transportista_id`, capacidades, `active` |
| `tms.service` | Servicios (el de código `PG`) | `name`, `code` |
| `tms.citation` | Citaciones de los últimos 45 días (para costos) | fecha, empresa, vehículo, horas, importes, estado |
| `tms.roadmap`, `tms.roadmap.line` | Hojas de ruta de esas citaciones y sus renglones (costos), y el renglón de cada remito abierto aunque su citación sea más vieja | hoja: citación, vuelta, estado; renglón: remito, vuelta, bultos, `is_canceled`, `name` (Etiqueta) |

Un remito que en Odoo ya tiene hoja de ruta se ve en el TMS como **planificado** (lo armaron a mano
en Odoo), salvo que su renglón lo haya escrito el propio TMS (Etiqueta `TMS`): si el TMS lo soltó (se
sacó la parada o el camión con el plan en borrador), sigue **pendiente** hasta que la próxima
escritura borre su renglón. Lo que puso una persona sigue planificado aunque esté en una citación que
creó el TMS o que se trajo con "Traer citaciones".

Uno anulado (`estado_despacho = void`) o entregado (`delivery_state`) queda así y, si el camión
**todavía no salió** hacia su parada, **sale de la parada**: no vuelve a planificado, no se carga y no
va en la hoja de ruta. "Todavía no salió" es: la parada sigue pendiente y el plan es de un día que viene,
o de hoy y todavía no llegó la hora de citación del camión (o está en borrador y no es de un día que ya
pasó). La jornada pasa a "en curso" sólo desde la app del chofer: si el chofer no la usa, lo que Odoo
marque entregado después de la hora de citación **queda en su parada** (viajó en ese camión y Costos lo
cuenta). Una parada que se queda sin nada que entregar antes de que salga el camión sale del recorrido
(hojas, app del chofer y Costos) y queda en la bitácora del camión (`parada.sin_remitos`); la hoja de
ruta tampoco lista una parada que sólo tiene remitos anulados.

Si Odoo le cambia la dirección a un remito planificado: con el plan en borrador se suelta (se ofrece en
el destino nuevo); con el camión confirmado o en la calle sigue en su parada.

El destino es el contacto de entrega: los remitos del mismo contacto en el mismo número de calle son
un solo destino aunque la dirección venga escrita distinto. Los expresos se juntan por dirección.

**Traer citaciones** (Planificar) trae como jornadas sólo las de reparto (área `pg`) que siguen vivas
(borrador o pendiente). Las canceladas, las despachadas (son historia: las importa Costos) y las de
Grandes Cadenas o Millán se informan como omitidas. Copiar los camiones de otro día sí parte de las
despachadas.

## Qué escribe (sólo con `ODOO_ESCRITURA=1`)

Todo pasa por `server/odoo/escribir.ts` (lo llaman el planificador y la app del chofer) y la lógica de
Odoo está en `server/odoo/escrituraRpc.ts`. Se respeta lo que hace el módulo de Odoo: los números
(`CT/…`, `HDR/…`) los pone Odoo con sus secuencias, el tipo de vehículo y las patentes se copian del
vehículo (como el formulario), y los estados cambian **con los mismos botones** de la pantalla, que
dejan su mensaje en el chatter.

### 1. Al confirmar un plan → `escribirPlanEnOdoo(plan)`

Por cada **jornada** (un vehículo citado ese día):

**`tms.citation`** (una por jornada; si la jornada ya tiene `odooCitacionId`, se actualiza esa. Si
no tiene, o la suya se canceló, antes de crear se busca una citación viva —borrador o pendiente— de
ese camión, ese día y esa área: la de un intento anterior que falló a mitad de camino o una que cargó
una persona. Se usa esa, así el camión no queda citado dos veces. A una citación que ya existe no se
le tocan el servicio ni el área)

| Campo | Valor |
|---|---|
| `date` | la fecha del plan |
| `empresa_id` | el transportista del vehículo (`tms.transportista`) |
| `transport_id` | el vehículo |
| `transport_type_id`, `patente_tractor`, `patente_semi` | copiados del vehículo (igual que el onchange de Odoo) |
| `service_id` | "PEDIDOS GENERALES" (código `PG`), igual que el botón GENERAR CITACIÓN |
| `area` | `pg` |
| `hour_citation` | la hora de citación de la jornada (7:15 → `7.25`) |
| `observations` | las notas de la jornada, si tiene |
| estado | **Pendiente** (se llama a `action_post`, el botón Confirmar: pasa la citación y sus hojas) |

**`tms.roadmap`** — por defecto **una hoja de ruta por citación**, con la vuelta en cada renglón.
Es como se trabaja hoy en Producción: las 36 citaciones del 5/10 tenían exactamente una hoja de
ruta, y en 20 de ellas los renglones decían `in_ruta` 1, 2 o 3. Con `ODOO_HOJA_POR=vuelta` se escribe
una hoja por vuelta.

| Campo | Valor |
|---|---|
| `citation_id` | la citación |
| `date`, `transport_id`, `area` | los de la citación |
| `patente` | la del semi si tiene, si no la del tractor (igual que el onchange) |
| `in_ruta` | la última vuelta (lo que calcula el `_compute_in_ruta` del modelo) o la vuelta, con `ODOO_HOJA_POR=vuelta` |
| `assistants` | los acompañantes del chofer |

**`tms.roadmap.line`** — un renglón por remito:

| Campo | Valor |
|---|---|
| `roadmap_id` | la hoja |
| `tms_stock_picking_id` | el remito. El `create`/`write` del renglón deja al remito apuntando a él (`tms_roadmap_line_id`), y de ahí Odoo calcula la hoja y la citación del remito |
| `partner_id` | el cliente del remito |
| `direction` | la dirección de entrega |
| `type_roadmap` | `delivery` |
| `in_ruta` | el número de vuelta (`'1'`, `'2'`…) |
| `bulk_defendant` | los bultos del remito ("Bultos Demandados"). Los **pickeados** (`bulk_picking`) no se tocan: son del depósito |
| `name` (Etiqueta) | `TMS`: marca los renglones del TMS. La lista de Odoo no muestra ese campo |

**Idempotente.** Volver a confirmar (o confirmar después de mover algo) reconcilia contra lo que ya
hay en todas las hojas de la citación: un remito que cambió de vuelta se actualiza, uno que salió del
plan se borra (Odoo suelta el remito solo), uno nuevo se agrega, y si nada cambió no se escribe nada.
Un remito anulado o entregado no se agrega nunca; si sigue en su parada (el camión ya salió, por ejemplo
al volver a confirmar un día que ya pasó) su renglón queda como está: es lo que llevó el camión.
Un remito que pasó de un camión a otro se mueve de una citación a la otra.
**Lo que alguien cargó a mano en Odoo no se toca** (renglones sin la marca: retiros, muestras), salvo
un remito que el plan también lleva en esa citación: el TMS lo adopta en vez de duplicarlo.

Avisos que vuelven al planificador (no frenan la escritura):

- un remito que en Odoo ya está en **otra citación** viva (borrador o pendiente) que no es del plan
  (queda en las dos: que lo mire una persona). Un remito que vuelve a salir después de no
  entregarse no avisa: sigue apuntando a la citación de la vuelta anterior, que ya pasó;
- un remito que no existe en Odoo, o un pedido que no vino de Odoo;
- una citación que alguien canceló en Odoo (se crea una nueva) o que ya no existe.

Errores (esa jornada no se escribe; las demás sí): vehículo o transportista que no están en Odoo,
citación ya **Despachada** (no se modifica), falta el servicio `PG`, más de 6 vueltas (Odoo admite
del 1 al 6). Si el error llega con la citación ya creada (o adoptada), el TMS **guarda su número**
igual; si se perdió la respuesta al crearla, toma la citación viva de ese camión ese día. Así, sacar
después ese camión la cancela en vez de dejarla huérfana en Odoo.

Una jornada **cancelada** en el TMS que ya tenía citación: se borran sus renglones (los remitos
quedan libres) y se cancela la citación (`action_cancel`); queda en la bitácora
(`odoo.citacion_cancelada`). En el planificador, **sacar un camión que ya tiene citación** (se confirmó
antes, vino de "Traer citaciones", o una escritura falló con la citación ya creada) no lo borra: lo deja
cancelado (el plan, la validación y Costos lo ignoran) y la citación se cancela en Odoo al confirmar.
Si con eso el plan se queda **sin camiones** (y entonces no se puede confirmar), se cancela en el
momento. Confirmar avisa qué citaciones se van a cancelar. Si se lo vuelve a sumar, vuelve la misma
jornada con lo que tenía (la hora y el importe de la citación o lo que cargó el analista) y su citación;
si esa ya se canceló, al confirmar se crea otra.

Con la escritura apagada el TMS no cancela nada: al confirmar avisa que la citación del camión sacado
sigue viva en Odoo y que hay que cancelarla allá. Si igual se despacha en Odoo, la importación de Costos
toma esa jornada como la historia de Odoo del día: el camión salió y se paga.

Mientras se escribe un plan en Odoo, el plan no puede volver a borrador: lo que se cambiara en el
medio no le llegaría a Odoo. Lo que se escribe de un mismo plan va de a uno (una cancelación y una
confirmación no se cruzan).

### 2. Cuando el chofer marca una parada → `registrarParadaEnOdoo(parada)`

Para cada remito de la parada (manda el estado del remito; si no tiene, el de la parada):

| Pasó | `tms.stock.picking` | Renglón de la hoja |
|---|---|---|
| Entregado (o parcial) | `delivery_state = delivered` | si estaba cancelado, vuelve a contar |
| No entregado | `delivery_state = returned` | `is_canceled = True` (el botón "Cancelar Envío": no cuenta como despachado en el tablero de Odoo y baja la efectividad de la hoja) |
| Se deshizo | `delivery_state = no` | vuelve a contar |

Y deja una **nota en el chatter del remito**: "Entregado el 06/10/2026 a las 14:32 (TMS). Recibió:
Marta.", o el motivo si no se entregó. Repetirlo no escribe de nuevo. `estado_despacho` y
`fecha_despacho` no se tocan: son del circuito del depósito/WMS.

### 3. Cuando termina la jornada → `cerrarJornadaEnOdoo(jornada)`

| Campo de `tms.citation` | Valor |
|---|---|
| `hour_arrival` | la hora en que se liberó el vehículo (la real; si no hay, la del plan). Odoo no acepta 24:00 o más: una liberación pasada la medianoche queda en 23:59 |
| `extra_hours` | las horas extra **reales**, sin redondear (como se carga hoy: 29 min → `0.4833`) |
| `tolls_quantity`, `tolls_amount` | los peajes que cargó el chofer |
| `amount_service`, `amount_extra_hours` | **sólo** si el analista cerró en el TMS lo que se pagó de verdad. Si no, quedan como estén (en Odoo "se cargan a mano") |
| estado | **Despachado** (`action_completed`, el botón Completar Citación) |

## El usuario de API `api.tms` (lo crea Ezequiel)

El TMS **no usa** un usuario de una persona ni el admin: tiene su propio usuario, para que en el
chatter de Odoo se vea qué hizo el TMS, y para poder cortarle el acceso sin tocar a nadie más.

Permisos mínimos: `tms_service` da acceso completo a sus modelos (`tms.*`) al grupo **Usuario
interno** (`base.group_user`, ver `security/ir.model.access.csv`), y ese mismo grupo puede **leer**
contactos (`res.partner`) y zonas. No hace falta nada más: ni Ventas, ni Contabilidad, ni
"Administradores TMS" (ese grupo sólo cambia qué campos se pueden editar en la pantalla).

1. **Crear el usuario.** Ajustes → Usuarios y compañías → Usuarios → **Nuevo**.
   - Nombre: `TMS (integración)` · Usuario (login): `api.tms`. No necesita correo de verdad.
   - Tipo de usuario: **Usuario interno**.
   - Pestaña **Derechos de acceso**: dejar todas las aplicaciones **en blanco** (sin derechos). En
     "Técnico/Extra" no marcar nada.
   - **Compañías permitidas: todas** las de Sebigus (los remitos son de las 4 compañías y los
     contactos de cada una sólo se ven con su compañía permitida). Compañía por defecto: la principal.
   - Pestaña **Preferencias**: idioma Español (AR), zona horaria `America/Argentina/Buenos_Aires`,
     notificaciones **"Gestionar en Odoo"** (para que no le lleguen correos del chatter).
   - Guardar.
   - Si la instalación es Enterprise, este usuario ocupa una licencia de usuario interno.
2. **Ponerle una contraseña** (sólo para poder entrar a crear la clave): en la ficha, Acción →
   **Cambiar contraseña** → una larga al azar.
3. **Crear la clave de API.** En una ventana privada, entrar a Odoo como `api.tms` → arriba a la
   derecha, el usuario → **Mi perfil** (o Preferencias) → pestaña **Seguridad de la cuenta** →
   **Nueva clave de API**.
   - Descripción: `TMS producción`.
   - Duración: la más larga que ofrezca (si aparece **Persistente**, esa; si no, 1 año y agendar la
     renovación: cuando vence, el TMS deja de leer Odoo y lo muestra en `/api/sistema/estado` y en el
     log).
   - Copiar la clave (Odoo **no la vuelve a mostrar**) y cerrar la sesión de `api.tms`.
4. **Cargarla en el servidor** sin que quede en el historial (la toma de la entrada estándar):

   ```bash
   ssh admin@191.239.245.105
   sudo /opt/tms/cargar-variable.sh ODOO_CLAVE     # pegar la clave + Enter + Ctrl+D
   ```

   Y en `/opt/tms/.env`: `ODOO_MODO=jsonrpc`, `ODOO_URL`, `ODOO_DB=odoo_prod`,
   `ODOO_USUARIO=api.tms`, `ODOO_ESCRITURA=0` (ver [deploy.md](deploy.md)).
5. **Verificar** (en el servidor; la clave se tipea sin eco y no queda en el historial):

   ```bash
   read -rs CLAVE; printf '{"jsonrpc":"2.0","method":"call","params":{"service":"common","method":"login","args":["odoo_prod","api.tms","%s"]}}' "$CLAVE" \
     | curl -s https://odoo.sebigus.com.ar/jsonrpc -H 'Content-Type: application/json' -d @-; unset CLAVE
   ```

   Tiene que contestar `{"jsonrpc": "2.0", "id": null, "result": <número>}` (el id del usuario).
   `"result": false` = usuario o clave mal. Después, en el TMS: el botón **Leer Odoo** de Planificar (o
   `/api/sistema/estado`) tiene que mostrar la última lectura sin error.

### Prender la escritura (en este orden)

1. Unos días con `ODOO_MODO=jsonrpc` y `ODOO_ESCRITURA=0`: el TMS lee Producción y no escribe.
2. Probar la escritura contra **Odoo de testing** (otra `ODOO_URL`/`ODOO_DB`, con su propio
   `api.tms`): confirmar un plan y mirar en Odoo la citación, la hoja y los renglones; marcar una
   entrega; cerrar la jornada.
3. Recién ahí `ODOO_ESCRITURA=1` en Producción (`sudo /opt/tms/cargar-variable.sh ODOO_ESCRITURA`).
   Para apagarla de urgencia: lo mismo con `0`.

Para cortarle todo el acceso al TMS: en Odoo, archivar el usuario `api.tms` o borrar su clave de API.

## Notas

- Odoo 19 todavía tiene `/jsonrpc`, pero lo marca como obsoleto: Odoo 20 lo reemplaza por la API
  JSON-2 (`/json/2/<modelo>/<método>` con `Authorization: bearer <clave>`). Antes de pasar a Odoo 20
  hay que cambiar `server/odoo/jsonrpc.ts` (el resto no cambia: `EscritorOdoo` recibe una función
  `ejecutar`).
- El Odoo falso de las pruebas (`server/odoo/odooFalso.ts`) imita lo que hace `tms_service` con lo
  que el TMS toca. Si cambia el módulo de Odoo (campos, secuencias, botones), hay que cambiarlo
  también y correr `npm test`.
- En `tms.roadmap.line.write` de Odoo, la rama que debería soltar el remito cuando un renglón cambia
  de remito no hace nada (escribe sobre un registro vacío). El TMS nunca cambia el remito de un
  renglón: borra el viejo y crea uno nuevo, así que no le afecta.
