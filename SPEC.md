# TMS Sebigus — especificación

> Pedido de Ezequiel (05/10/2026, DEV-1077): una página propia, **tms.sebigus.com.ar**, que
> reemplaza a **SimpliRoute**. Control total de los tiempos y los gastos de cada transporte, envío y
> ruta. El analista logístico ve en un mapa vivo todo lo que hay que entregar y con qué transporte, y
> arma la ruta conectando puntos (manual) o pide una sugerida (optimizada). **Las 8 horas que se le
> pagan a cada transporte tienen que ser 8 horas de entrega**: hoy la última hora se paga para que
> el operario vuelva al depósito sin entregar nada. Web + app Android. Conectado con Odoo y con el
> WMS futuro.

## 1. Lo que dicen los datos (Producción, 05/10/2026)

- Se citan **~4 camiones por día** a las **7:00** (citación `tms.citation`), vuelven entre las
  **15:00 y las 17:45** y casi todos cobran **horas extra**. El servicio cuesta **~$660–680k por
  día** (8 h ≈ **$84k la hora**) y cada hora extra es el **10 % del servicio** (~$67k).
- Una **hoja de ruta** (`tms.roadmap`) lleva **5 a 17 destinos** y **200 a 375 bultos**. Hay
  **vueltas**: el renglón dice `in_ruta` 1, 2 o 3 (el camión vuelve a cargar y sale de nuevo).
- La mayoría de los destinos son **expresos** en Pompeya/Soldati/Barracas (C1437, C1439…): el
  remito (`tms.stock.picking`) ya trae la `direccion_entrega` del expreso, no la del cliente del
  interior. **176 direcciones distintas** en 728 remitos.
- **Ningún destino tiene coordenadas** (0 de 201): hay que geocodificar todo.
- La zona (`industry_id`) está vacía en todos los clientes: la zona la calculamos nosotros, por mapa.
- No hay capacidad cargada en los vehículos (`package_limit` = 0 en casi todos).

## 2. Las piezas

| Pieza | Qué es |
|---|---|
| **Servidor** (`server/`) | Node 22 + Hono + Drizzle. PostgreSQL en el server (`DATABASE_URL`), PGlite embebido en desarrollo. |
| **Web** (`src/`) | React 19 + Vite + Tailwind 4 + MapLibre GL (teselas vectoriales de OpenFreeMap, sin clave). |
| **App del chofer** | La misma web en `/chofer`, empaquetada para Android con Capacitor (`android/`), con GPS en segundo plano, foto del remito y cola offline. |
| **Optimizador** (`shared/optimizador/`) | TypeScript puro (sin dependencias), corre en el servidor. VRP con ventanas horarias, capacidad, vueltas, jornada paga y fin en la última entrega. |
| **Mapa vial** | OSRM propio en el servidor (v5.27.1 ya compilado, sin compilar ni apt; AMBA recortado de OpenStreetMap, MLD) para la matriz de tiempos y el dibujo de las rutas. En desarrollo: el mismo OSRM local (`scripts/osrm/local.ps1`), el público de demostración o una estimación por distancia. |
| **Geocodificación** | Georef (API del Estado argentino, gratis) → Nominatim de respaldo → pin manual del analista, que manda. |
| **Rastreadores GPS** | Equipos portátiles 4G de Sebigus, uno por camión (los camiones son de transportistas que rotan): se entregan en el depósito al cargar y vuelven al final del día. Mandan a **Traccar** (en el servidor), que reenvía cada posición al TMS (`/api/rastreo/traccar`; plan B y pruebas: OsmAnd en `/api/rastreo/osmand`). Con la app del operario a la vez, manda el rastreador y el teléfono cubre sus huecos. Ver [docs/rastreadores.md](docs/rastreadores.md). |
| **Odoo** | Lee remitos, clientes, transportistas, vehículos y citaciones; escribe citaciones, hojas de ruta y estados de entrega. **La escritura arranca apagada** (`ODOO_ESCRITURA=1` la prende). |

## 3. El modelo

Los minutos del día se cuentan desde la medianoche de Buenos Aires (`420` = 7:00). Las marcas de
tiempo reales van en UTC (`timestamptz`).

- **Destino**: un punto físico de entrega (geocodificado). Clave: el contacto de entrega de Odoo
  (`partner_address_id`, o `partner_id`) o, si no hay, la dirección normalizada. Lleva ventana de
  recepción, tiempo de atención aprendido y notas. Varios remitos al mismo destino son **una sola
  parada**.
- **Pedido**: un remito TMS de Odoo (`tms.stock.picking`): bultos, renglones, cliente, expreso,
  importe facturado, estado.
- **Plan**: el ruteo de un día (`fecha`). Estados: `borrador → confirmado → en_curso → cerrado`.
- **Jornada**: un vehículo citado ese día (una citación). Hora de citación, horas pagas (480 min),
  costo del servicio, % de la hora extra y su redondeo, **modo de fin**: `ultima_entrega` (se libera
  en la última entrega: el operario vuelve en Uber o a su casa) o `deposito`.
- **Vuelta**: un viaje que sale del depósito con carga. Una jornada tiene 1..n vueltas; entre una y
  otra vuelve a cargar. Sólo la última termina en la última entrega.
- **Parada**: un destino dentro de una vuelta, con su orden, ETA, ventana y lo que pasó de verdad
  (llegada, salida, entregado/no entregado, motivo, receptor, foto, posición).
- **Posición**: los pings del GPS durante la jornada: del teléfono del chofer y del **rastreador** que lleva el camión
  (se le asigna al cargar; un rastreador está en una sola jornada a la vez y se libera solo al terminarla).

### El tiempo pago y lo productivo

- **Tiempo pago** = desde la hora de citación hasta que se libera el vehículo (la última entrega
  con `ultima_entrega`; la llegada al depósito con `deposito`).
- **Horas extra** = tiempo pago − horas pagas (480 min), redondeadas según la regla de la jornada.
- **Tiempo productivo** = manejo hacia entregas + atención en el cliente. Lo improductivo: espera,
  regreso al depósito al final, horas extra.
- **Costo de la jornada** = servicio + horas extra + peajes + otros gastos (+ el Uber de regreso del
  operario si se libera en la última entrega, como costo estimado configurable).
- Indicadores: costo por bulto, por parada y por remito; % del tiempo pago que fue productivo;
  costo logístico sobre lo facturado; plan contra real.

## 4. El optimizador (contrato en `shared/optimizador/tipos.ts`)

- Entrada: depósito, jornadas (vehículos con hora de inicio, carga, horas pagas, extra máxima,
  capacidad, modo de fin, costos, habilidades), paradas (punto, bultos, kg, atención, ventanas,
  requisitos, fijaciones del analista) y la **matriz** de tiempos y distancias (índice 0 = depósito).
- Tráfico: un factor por franja horaria sobre el tiempo libre de OSRM (configurable; se va a
  calibrar con los tiempos reales del GPS).
- Objetivo: **minimizar el costo de verdad** (jornadas usadas + horas extra + kilómetros como
  desempate) con una **penalidad enorme por dejar paradas sin asignar**, respetando capacidad por
  vuelta, ventanas y la extra máxima permitida (0 = todo dentro de las 8 horas).
- Algoritmo: construcción por inserción con arrepentimiento (regret-k) + búsqueda adaptativa de
  vecindario grande (ALNS: quitar al azar, peores, relacionadas, una ruta entera; reinsertar con
  regret) con aceptación por recocido simulado, más 2-opt / or-opt dentro de cada vuelta. Corte por
  tiempo (2–5 s). Determinístico con semilla.
- Fijaciones: el analista puede **fijar** una parada a una jornada (y opcionalmente su orden). El
  "sugerido" respeta todo lo fijado y completa el resto: así conviven lo manual y lo sugerido.
- `evaluarJornada(...)` calcula ETAs, tiempos, extra y costo de una secuencia dada: es lo que usa el
  modo manual para mostrar en vivo cómo queda la ruta mientras el analista conecta puntos.

## 5. Pantallas

- **Planificar** (la principal): mapa a pantalla completa. A la izquierda los pedidos pendientes
  agrupados por destino (filtros por zona, expreso, bultos, sin ubicar) y las jornadas del día con su
  color y la carga. Elegís un camión y **vas tocando puntos** para conectarlos (o un lazo para
  tomar varios), arrastrás para reordenar, y "**Sugerir**" completa u optimiza respetando lo fijado.
  Abajo, la **línea de tiempo** de cada jornada: la banda paga de 8 h, carga, manejo, entregas,
  esperas, extra en rojo, y el regreso que ya no se paga. Arriba los números: km, horas, % productivo,
  costo, costo por bulto, extra.
- **En vivo**: los camiones moviéndose en el mapa, avance de cada ruta, ETA contra real, alertas
  (atraso, desvío, detenido).
- **Costos**: por día, semana y mes; por transportista y vehículo; plan contra real; horas extra
  pagadas; horas de regreso que nos ahorramos.
- **Destinos**: la libreta de direcciones con su geocodificación, el pin para corregir, ventanas y
  tiempos de atención.
- **Flota**: transportistas, vehículos, capacidades y tarifas.
- **Chofer** (`/chofer`, web y Android): entra con el **código de la jornada** (6 dígitos o QR), ve
  la ruta, navega con Google Maps/Waze, marca llegada, entregado (bultos, quién recibe, foto del
  remito firmado) o no entregado (motivo), y "terminé" en la última entrega. Funciona sin señal y
  sincroniza después.

## 6. Usuarios

`admin`, `analista` (planifica), `monitor` (sólo mira) — usuario y contraseña. Los choferes de los
transportistas **no tienen usuario**: entran con el código de su jornada, que vence al cerrar el día.

## 7. Integraciones

- **Odoo** (JSON-RPC con usuario de API `api.tms` y su clave): lee cada pocos minutos; al confirmar
  un plan crea la citación por jornada y la hoja de ruta por vuelta con sus renglones (`in_ruta` =
  número de vuelta); con lo que marca el chofer actualiza la entrega del remito y la hora de llegada
  / horas extra de la citación. En desarrollo se usa una **foto de Producción** (`data/snapshot-odoo.json`,
  fuera de git) a través del mismo adaptador.
- **WMS futuro**: la API expone la **hoja de carga** de cada vuelta (orden inverso al de entrega:
  lo último que se entrega entra primero) y recibe el aviso de "remito listo para despachar".

## 8. Desarrollo

- `npm run dev` → API en `:8799`, web en `:5190` (los puertos del ERP de Walden son otros).
- Usuarios iniciales con contraseñas al azar en `DATA_DIR/credenciales-iniciales.txt`.
- Producción: `/opt/tms` en el server de Azure, servicio `tms`, nginx + certbot para
  `tms.sebigus.com.ar` cuando exista el registro DNS. El deploy a Producción pasa por el panel de
  aprobaciones del tablero.
