# Benchmark del optimizador contra lo que pasó

> Generado por `scripts/benchmark-rutas.ts` (`npx tsx scripts/benchmark-rutas.ts`) con la foto de Producción de Odoo y los destinos geocodificados: 12 días de reparto entre el 2026-09-15 y el 2026-10-02, 22 camiones-día. Matriz de tiempos: osrm. Todo con el modelo de costos de `evaluarJornada`.

## En pocas palabras

- **Lo que pasó**: 22 camiones-día, 26,0 h extra pagadas, **$ 16.487.419** ($ 1.373.952 por día).
- **El modelo, calibrado con esas horas**, arma las mismas rutas en 174,2 h contra 197,7 h reales (error medio por camión: 97 min). Con esa vara, las rutas que se hicieron cuestan $ 15.882.140.
- **Rutear todo el día junto** (misma regla de hoy, fin en el depósito): 21 camiones-día y 7,0 h extra: **$ 14.493.712, 9 % menos que las mismas rutas en el modelo** ($ 115.702 por día). Es el ahorro que se puede atribuir al ruteo, con el mismo modelo de los dos lados.
- **Liberar en la última entrega todos los días**: 4,0 h extra y 13,3 h de regreso que no se pagan, pero 21 Uber de $ 15.000: **$ 14.625.921** ($ 132.209 más que con fin en el depósito). El depósito está cerca de los expresos y el regreso es corto (38 min por camión en promedio): sólo conviene el día que ahorra una hora extra entera.
- **Eligiendo cada día la regla que conviene** (la nueva en 2 de 12 días): **$ 14.400.921**, 9 % menos que las rutas reales en el modelo y **13 % menos que lo que se pagó** ($ 173.875 por día).

**Ojo con lo que no sabemos** (detalle abajo): el punto del depósito es el de su calle (falta ajustarlo al portón), la capacidad por vuelta es un supuesto, no hay ventanas horarias reales, no sabemos en qué orden se entregó y el modelo, aun calibrado, erra bastante camión por camión. Tomalo como orden de magnitud, no como promesa.

## Total (modelo calibrado)

| | Camiones-día | Horas pagas | Extra pagada | Costo | Contra las rutas reales en el modelo | Contra lo pagado |
|---|---:|---:|---:|---:|---:|---:|
| **Lo que pasó** (Odoo) | 22 | 197,7 h | 26,0 h | $ 16.487.419 | | |
| Las mismas rutas, en el modelo | 22 | 174,2 h | 17,0 h | $ 15.882.140 | | 4 % |
| **Optimizado, fin en el depósito** | 21 | 156,8 h | 7,0 h | $ 14.493.712 | 9 % | 12 % |
| Optimizado, fin en la última entrega | 21 | 144,1 h | 4,0 h | $ 14.625.921 | 8 % | 11 % |
| **Optimizado, la regla que conviene cada día** | 21 | 152,8 h | 4,0 h | $ 14.400.921 | 9 % | 13 % |

Sin calibrar (los parámetros por defecto del TMS, que se quedan cortos) los números son más optimistas: las mismas rutas $ 17.018.485, optimizado con fin en el depósito $ 15.971.265 (6 %), con la regla que conviene $ 15.580.513 (8 %; 6 % contra lo pagado).

## Día por día (modelo calibrado)

Camiones · horas de cada uno (de la citación a que se libera; lo real, a que volvió al depósito) · extra pagada · costo.

| Día | Paradas · bultos | Lo que pasó | Las mismas rutas, en el modelo | Optimizado, fin en el depósito | Optimizado, fin en la última entrega | Ahorro (mejor regla) contra las rutas en el modelo |
|---|---|---|---|---|---|---:|
| 2026-09-15 | 2 · 354 | 1 · 08:40 · 1,0 h · $726k | 07:02 · 0,0 h · $660k | 1 · 05:16 · 0,0 h · $660k | 1 · 04:51 · 0,0 h · $675k | 0 % |
| 2026-09-16 | 12 · 262 | 1 · 09:52 · 2,0 h · $811k | 09:57 · 2,0 h · $811k | 1 · 09:22 · 1,0 h · $744k | 1 · 08:58 · 1,0 h · $759k | 8 % |
| 2026-09-17 | 9 · 246 | 1 · 10:09 · 2,0 h · $792k | 07:14 · 0,0 h · $660k | 1 · 06:57 · 0,0 h · $660k | 1 · 06:28 · 0,0 h · $675k | 0 % |
| 2026-09-18 | 15 · 457 | 2 · 08:17 · 09:46 · 3,0 h · $1.535k | 05:46 · 08:55 · 1,0 h · $1.402k | 2 · 07:06 · 07:03 · 0,0 h · $1.328k | 2 · 07:43 · 04:47 · 0,0 h · $1.358k | 5 % |
| 2026-09-22 | 3 · 232 | 1 · 08:51 · 1,0 h · $744k | 05:14 · 0,0 h · $676k | 1 · 05:14 · 0,0 h · $676k | 1 · 04:43 · 0,0 h · $691k | 0 % |
| 2026-09-23 | 21 · 391 | 2 · 07:24 · 09:00 · 1,0 h · $1.404k | 06:52 · 07:54 · 0,0 h · $1.336k | 2 · 06:55 · 06:37 · 0,0 h · $1.328k | 2 · 06:01 · 06:39 · 0,0 h · $1.358k | 1 % |
| 2026-09-24 | 15 · 460 | 2 · 09:08 · 09:24 · 2,0 h · $1.488k | 08:24 · 08:43 · 2,0 h · $1.488k | 2 · 06:32 · 07:39 · 0,0 h · $1.352k | 2 · 05:53 · 06:53 · 0,0 h · $1.382k | 9 % |
| 2026-09-25 | 16 · 253 | 1 · 09:50 · 2,0 h · $811k | 11:01 · 3,0 h · $879k | 1 · 10:06 · 2,0 h · $811k | 1 · 09:33 · 2,0 h · $826k | 8 % |
| 2026-09-29 | 40 · 789 | 3 · 08:36 · 09:28 · 08:45 · 3,0 h · $2.213k | 07:29 · 08:52 · 11:50 · 5,0 h · $2.344k | 3 · 08:00 · 09:38 · 07:57 · 2,0 h · $2.139k | 3 · 07:53 · 07:45 · 08:00 · 0,0 h · $2.068k | 12 % |
| 2026-09-30 | 15 · 553 | 2 · 08:20 · 08:10 · 2,0 h · $1.470k | 07:30 · 06:41 · 0,0 h · $1.336k | 2 · 05:50 · 07:39 · 0,0 h · $1.328k | 2 · 04:35 · 07:26 · 0,0 h · $1.358k | 1 % |
| 2026-10-01 | 9 · 565 | 2 · 08:29 · 08:29 · 2,0 h · $1.470k | 05:44 · 06:47 · 0,0 h · $1.336k | 2 · 06:26 · 05:56 · 0,0 h · $1.328k | 2 · 07:49 · 03:41 · 0,0 h · $1.358k | 1 % |
| 2026-10-02 | 30 · 965 | 4 · 09:05 · 08:00 · 10:45 · 09:15 · 5,0 h · $3.025k | 09:33 · 06:08 · 06:12 · 10:27 · 4,0 h · $2.955k | 3 · 08:00 · 09:28 · 09:10 · 2,0 h · $2.141k | 3 · 07:56 · 08:34 · 07:59 · 1,0 h · $2.119k | 28 % |

## Qué tan bien reproduce el modelo lo que pasó (calibración)

Cada camión real se armó en el modelo (mismas paradas, misma vuelta; dentro de cada vuelta, el mejor orden, porque Odoo no guarda el real) con fin en el depósito, y se comparó con la hora real de regreso. **Con los parámetros por defecto el modelo se pasa: 16 min por camión en promedio** (error medio 80 min). Lo que más falta es en los días con muchos bultos y pocas paradas: la carga no tarda 45 min fijos por vuelta, crece con los bultos.

Calibración (mínimos cuadrados sobre los 22 camiones-día, dos parámetros que ya existen en Configuración): **+0,0 min de atención por parada** y **0 min de carga por bulto** (`cargaMinPorBulto`, hoy en 0.32). Calibrado queda con sesgo 64 min y error medio 97 min por camión: en promedio anda, camión por camión erra bastante (hay cosas que el modelo no ve: fila en los expresos, almuerzo, papeles, desvíos, un camión más lento que un auto).

| Día | Horas reales | Modelo por defecto | Modelo calibrado |
|---|---|---|---|
| 2026-09-15 | 08:40 | 08:52 | 07:02 |
| 2026-09-16 | 09:52 | 11:22 | 09:57 |
| 2026-09-17 | 10:09 | 08:30 | 07:14 |
| 2026-09-18 | 08:17 · 09:46 | 06:41 · 10:26 | 05:46 · 08:55 |
| 2026-09-22 | 08:51 | 06:28 | 05:14 |
| 2026-09-23 | 07:24 · 09:00 | 07:57 · 08:56 | 06:52 · 07:54 |
| 2026-09-24 | 09:08 · 09:24 | 09:40 · 09:57 | 08:24 · 08:43 |
| 2026-09-25 | 09:50 | 12:27 | 11:01 |
| 2026-09-29 | 08:36 · 09:28 · 08:45 | 08:38 · 10:26 · 13:15 | 07:29 · 08:52 · 11:50 |
| 2026-09-30 | 08:20 · 08:10 | 08:47 · 08:18 | 07:30 · 06:41 |
| 2026-10-01 | 08:29 · 08:29 | 07:00 · 08:28 | 05:44 · 06:47 |
| 2026-10-02 | 09:05 · 08:00 · 10:45 · 09:15 | 10:41 · 07:03 · 07:16 · 12:29 | 09:33 · 06:08 · 06:12 · 10:27 |

## Supuestos

- **Días**: citaciones de *Pedidos generales* con costo de servicio cargado, al menos dos destinos y que no sean un recorrido de retiros. El día es la fecha de la citación.
- **Afuera** (14 citaciones):
  - CT/00005 (2026-09-11): recorrido de retiros (172 de 173 bultos se traen al depósito): el optimizador todavía no modela retiros.
  - CT/00006 (2026-09-14): sin costo de servicio cargado (1 bultos, 1 destino/s).
  - CT/00007 (2026-09-14): sin costo de servicio cargado (234 bultos, 1 destino/s).
  - CT/00008 (2026-09-14): un solo destino: no hay nada que rutear.
  - CT/00012 (2026-09-17): sin costo de servicio cargado (4 bultos, 1 destino/s).
  - CT/00017 (2026-09-18): sin costo de servicio cargado (2 bultos, 1 destino/s).
  - CT/00023 (2026-09-22): no es reparto de pedidos generales (Grandes Cadenas / Millán: viaje dedicado a un solo destino).
  - CT/00026 (2026-09-22): no es reparto de pedidos generales (Grandes Cadenas / Millán: viaje dedicado a un solo destino).
  - CT/00024 (2026-09-23): no es reparto de pedidos generales (Grandes Cadenas / Millán: viaje dedicado a un solo destino).
  - CT/00022 (2026-09-28): sin costo de servicio cargado (270 bultos, 1 destino/s).
  - CT/00027 (2026-09-28): no es reparto de pedidos generales (Grandes Cadenas / Millán: viaje dedicado a un solo destino).
  - CT/00025 (2026-09-29): no es reparto de pedidos generales (Grandes Cadenas / Millán: viaje dedicado a un solo destino).
  - CT/00033 (2026-10-01): sin costo de servicio cargado (2 bultos, 1 destino/s).
  - CT/00037 (2026-10-01): sin costo de servicio cargado (1 bultos, 2 destino/s).
- **Lo que pasó**: horas de `hour_citation` a `hour_arrival` (regreso al depósito). Extra pagada: `amount_extra_hours` cuando está; en 10 días (antes del 30/9) Odoo no tiene el importe y se estima con la regla que se ve pagada: hora cercana con mínimo una hora apenas pasa (el 30/9 se pagó 1 h por 10 min de extra; el parámetro por defecto del TMS da 10 min de gracia, más generoso que lo que se pagó). `extra_hours` de CT/00028 dice 36 (error de carga): se usa la hora de llegada. Peajes no entran (no hay importes).
- **Paradas**: los renglones de las hojas de ruta (entregas y algunos retiros) agrupados por punto. 4 renglones no se pudieron ubicar y quedan afuera de los dos lados de la comparación. Si un punto tiene más bultos que una vuelta, se parte en varias paradas. Los retiros ocupan lugar como una entrega; el optimizador todavía no sabe que una vuelta con retiros tiene que volver al depósito.
- **Ubicación** de los 112 puntos: 105 por calle y altura, 6 aproximados, 1 sólo por localidad. Primero el destino geocodificado del remito; si el renglón no tiene remito TMS, un destino conocido con la misma calle, altura y localidad; si no, Georef, Nominatim y el centro de la localidad. Cada punto se valida contra lo que dice el texto (un barrio porteño tiene que caer en CABA; el resto, en el AMBA a menos de 90 km del depósito). El archivo de destinos tiene 3 ubicaciones imposibles (JOSE JACINTO ROLON 1958: a 615 km, sin corregir; LUJAN 2968: a 26 km; RIVADAVIA 230/232: a 220 km), corregidas acá: **hay que corregirlas en Destinos**.
- **Atención** por parada: `atencionEstimada` de los parámetros (10 min + 0,25 min por bulto; 25 min de base en los expresos, detectados como al sincronizar), más lo calibrado.
- **Camiones**: los mismos que se citaron ese día (mismo servicio y hora de citación) más uno de reserva, ninguno citado de antemano: el optimizador decide cuántos usa. Capacidad **190 bultos por vuelta** (el máximo que se vio en una vuelta; Odoo no tiene capacidades), hasta 3 vueltas, 45 min de carga por vuelta (+ lo calibrado por bulto), 8 h pagas, extra hasta 3 h al 10 % del servicio la hora. Con la regla nueva, $ 15.000 de Uber por camión.
- **Depósito**: el sembrado en `server/server.ts` (-34.6383, -58.3547): Carlos Pellegrini 1101, Dock Sud, con el punto de la calle en OpenStreetMap (Georef no tiene esa numeración). Unos cientos de metros de diferencia casi no mueven los tiempos.
- **Mapa**: OSRM público (calle libre, auto) con el tráfico por franja de los parámetros (×1,45 a la mañana, ×1,3 al mediodía, ×1,5 a la tarde).
- **Sin ventanas horarias**: no las conocemos. Si los expresos reciben sólo en ciertos horarios, el ahorro baja.
- **Orden real**: Odoo no guarda en qué orden se entregó; las rutas reales en el modelo usan el mejor orden posible de cada vuelta, o sea que lo real "en el modelo" ya sale favorecido: el ahorro de rutear es, si algo, conservador.
- **Optimizador**: semilla 1, iteraciones por defecto (1000–3200 por día), 104 ms por corrida en promedio (máximo 581 ms). Con 3 semillas más y 5 veces las iteraciones, 22 de 24 corridas no mejoran; la que más mejora es el 2026-09-29 (fin en el depósito): 3 % ($ 65.977). O sea que el ahorro de arriba es, si algo, un piso. Todas las paradas quedaron asignadas en todas las corridas.

## Qué tan confiable es

- **El orden de magnitud, sí**: rutear todo el día junto (hoy cada camión sale con lo suyo, varios días vuelven a cargar con camiones a medio llenar) baja camiones y horas extra aun con las horas calibradas a lo real y con las rutas reales favorecidas por el mejor orden.
- **El número exacto, no**: hay ubicaciones aproximadas, la capacidad es un supuesto, no hay ventanas ni orden real, y el modelo erra mucho camión por camión. Con 12 días, un día raro pesa.
- **La regla de la última entrega** depende de dónde esté el depósito y de cuánto cueste el regreso del operario: con estos supuestos conviene decidirla por día (o por camión), no siempre.
- **Para mejorarlo**: confirmar el depósito y la capacidad de cada camión, corregir los destinos mal ubicados, cargar las ventanas de los expresos que las tengan, y volver a correr esto con las llegadas reales del GPS de la app del chofer para calibrar tráfico, carga y atención por destino.
