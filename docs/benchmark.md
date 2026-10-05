# Benchmark del optimizador contra lo que pasó

> Generado por `scripts/benchmark-rutas.ts` (`npx tsx scripts/benchmark-rutas.ts`) con la foto de Producción de Odoo y los destinos geocodificados: 12 días de reparto entre el 2026-09-15 y el 2026-10-02, 22 camiones-día. Matriz de tiempos: osrm. Todo con el modelo de costos de `evaluarJornada`.

## En pocas palabras

- **Lo que pasó**: 22 camiones-día, 26,0 h extra pagadas, **$ 16.487.419** ($ 1.373.952 por día).
- **El modelo, calibrado con esas horas**, arma las mismas rutas en 193,9 h contra 197,7 h reales (error medio por camión: 71 min). Con esa vara, las rutas que se hicieron cuestan $ 16.748.029.
- **Rutear todo el día junto** (misma regla de hoy, fin en el depósito): 21 camiones-día y 16,0 h extra: **$ 15.096.237, 10 % menos que las mismas rutas en el modelo** ($ 137.649 por día). Es el ahorro que se puede atribuir al ruteo, con el mismo modelo de los dos lados.
- **Liberar en la última entrega todos los días**: 11,0 h extra y 12,0 h de regreso que no se pagan, pero 21 Uber de $ 15.000: **$ 15.086.807** ($ 9.431 menos que con fin en el depósito). El depósito está cerca de los expresos y el regreso es corto (34 min por camión en promedio): sólo conviene el día que ahorra una hora extra entera.
- **Eligiendo cada día la regla que conviene** (la nueva en 5 de 12 días): **$ 14.951.807**, 11 % menos que las rutas reales en el modelo y **9 % menos que lo que se pagó** ($ 127.968 por día).

**Ojo con lo que no sabemos** (detalle abajo): el depósito es provisorio, la capacidad por vuelta es un supuesto, no hay ventanas horarias reales, no sabemos en qué orden se entregó y el modelo, aun calibrado, erra bastante camión por camión. Tomalo como orden de magnitud, no como promesa.

## Total (modelo calibrado)

| | Camiones-día | Horas pagas | Extra pagada | Costo | Contra las rutas reales en el modelo | Contra lo pagado |
|---|---:|---:|---:|---:|---:|---:|
| **Lo que pasó** (Odoo) | 22 | 197,7 h | 26,0 h | $ 16.487.419 | | |
| Las mismas rutas, en el modelo | 22 | 193,9 h | 30,0 h | $ 16.748.029 | | -2 % |
| **Optimizado, fin en el depósito** | 21 | 177,7 h | 16,0 h | $ 15.096.237 | 10 % | 8 % |
| Optimizado, fin en la última entrega | 21 | 168,2 h | 11,0 h | $ 15.086.807 | 10 % | 8 % |
| **Optimizado, la regla que conviene cada día** | 21 | 171,8 h | 11,0 h | $ 14.951.807 | 11 % | 9 % |

Sin calibrar (los parámetros por defecto del TMS, que se quedan cortos) los números son más optimistas: las mismas rutas $ 15.613.321, optimizado con fin en el depósito $ 14.360.530 (8 %), con la regla que conviene $ 14.265.961 (9 %; 13 % contra lo pagado).

## Día por día (modelo calibrado)

Camiones · horas de cada uno (de la citación a que se libera; lo real, a que volvió al depósito) · extra pagada · costo.

| Día | Paradas · bultos | Lo que pasó | Las mismas rutas, en el modelo | Optimizado, fin en el depósito | Optimizado, fin en la última entrega | Ahorro (mejor regla) contra las rutas en el modelo |
|---|---|---|---|---|---|---:|
| 2026-09-15 | 2 · 354 | 1 · 08:40 · 1,0 h · $726k | 08:28 · 1,0 h · $726k | 1 · 06:51 · 0,0 h · $660k | 1 · 06:33 · 0,0 h · $675k | 9 % |
| 2026-09-16 | 12 · 262 | 1 · 09:52 · 2,0 h · $811k | 10:37 · 3,0 h · $879k | 1 · 10:04 · 2,0 h · $811k | 1 · 09:45 · 2,0 h · $826k | 8 % |
| 2026-09-17 | 9 · 246 | 1 · 10:09 · 2,0 h · $792k | 08:19 · 1,0 h · $726k | 1 · 07:57 · 0,0 h · $660k | 1 · 07:29 · 0,0 h · $675k | 9 % |
| 2026-09-18 | 15 · 457 | 2 · 08:17 · 09:46 · 3,0 h · $1.535k | 06:31 · 10:11 · 2,0 h · $1.468k | 2 · 08:12 · 07:52 · 1,0 h · $1.394k | 2 · 07:50 · 06:43 · 0,0 h · $1.366k | 7 % |
| 2026-09-22 | 3 · 232 | 1 · 08:51 · 1,0 h · $744k | 06:30 · 0,0 h · $676k | 1 · 06:27 · 0,0 h · $676k | 1 · 05:54 · 0,0 h · $691k | 0 % |
| 2026-09-23 | 21 · 391 | 2 · 07:24 · 09:00 · 1,0 h · $1.404k | 07:45 · 08:34 · 1,0 h · $1.404k | 2 · 07:20 · 07:45 · 0,0 h · $1.328k | 2 · 06:39 · 07:34 · 0,0 h · $1.358k | 5 % |
| 2026-09-24 | 15 · 460 | 2 · 09:08 · 09:24 · 2,0 h · $1.488k | 09:18 · 09:28 · 2,0 h · $1.488k | 2 · 07:57 · 08:06 · 1,0 h · $1.420k | 2 · 06:54 · 07:42 · 0,0 h · $1.382k | 7 % |
| 2026-09-25 | 16 · 253 | 1 · 09:50 · 2,0 h · $811k | 12:04 · 4,0 h · $947k | 1 · 10:53 · 3,0 h · $879k | 1 · 10:37 · 3,0 h · $894k | 7 % |
| 2026-09-29 | 40 · 789 | 3 · 08:36 · 09:28 · 08:45 · 3,0 h · $2.213k | 08:07 · 09:59 · 12:39 · 8,0 h · $2.545k | 3 · 07:59 · 09:57 · 10:18 · 4,0 h · $2.273k | 3 · 08:00 · 10:23 · 09:17 · 3,0 h · $2.251k | 12 % |
| 2026-09-30 | 15 · 553 | 2 · 08:20 · 08:10 · 2,0 h · $1.470k | 08:20 · 08:14 · 2,0 h · $1.470k | 2 · 08:33 · 07:58 · 1,0 h · $1.394k | 2 · 07:37 · 07:40 · 0,0 h · $1.358k | 8 % |
| 2026-10-01 | 9 · 565 | 2 · 08:29 · 08:29 · 2,0 h · $1.470k | 06:06 · 08:20 · 1,0 h · $1.402k | 2 · 07:30 · 06:52 · 0,0 h · $1.328k | 2 · 07:14 · 06:19 · 0,0 h · $1.358k | 5 % |
| 2026-10-02 | 28 · 965 | 4 · 09:05 · 08:00 · 10:45 · 09:15 · 5,0 h · $3.025k | 08:49 · 06:32 · 07:07 · 11:54 · 5,0 h · $3.020k | 3 · 09:27 · 10:19 · 09:28 · 4,0 h · $2.275k | 3 · 09:23 · 09:22 · 09:20 · 3,0 h · $2.254k | 25 % |

## Qué tan bien reproduce el modelo lo que pasó (calibración)

Cada camión real se armó en el modelo (mismas paradas, misma vuelta; dentro de cada vuelta, el mejor orden, porque Odoo no guarda el real) con fin en el depósito, y se comparó con la hora real de regreso. **Con los parámetros por defecto el modelo se queda corto: 91 min por camión en promedio** (error medio 111 min). Lo que más falta es en los días con muchos bultos y pocas paradas: la carga no tarda 45 min fijos por vuelta, crece con los bultos.

Calibración (mínimos cuadrados sobre los 22 camiones-día, dos parámetros que ya existen en Configuración): **+0,0 min de atención por parada** y **0,32 min de carga por bulto** (`cargaMinPorBulto`, hoy en 0). Calibrado queda con sesgo 10 min y error medio 71 min por camión: en promedio anda, camión por camión erra bastante (hay cosas que el modelo no ve: fila en los expresos, almuerzo, papeles, desvíos, un camión más lento que un auto).

| Día | Horas reales | Modelo por defecto | Modelo calibrado |
|---|---|---|---|
| 2026-09-15 | 08:40 | 06:37 | 08:28 |
| 2026-09-16 | 09:52 | 09:12 | 10:37 |
| 2026-09-17 | 10:09 | 07:03 | 08:19 |
| 2026-09-18 | 08:17 · 09:46 | 05:37 · 08:42 | 06:31 · 10:11 |
| 2026-09-22 | 08:51 | 05:16 | 06:30 |
| 2026-09-23 | 07:24 · 09:00 | 06:42 · 07:34 | 07:45 · 08:34 |
| 2026-09-24 | 09:08 · 09:24 | 08:03 · 08:17 | 09:18 · 09:28 |
| 2026-09-25 | 09:50 | 10:37 | 12:04 |
| 2026-09-29 | 08:36 · 09:28 · 08:45 | 06:58 · 08:26 · 11:06 | 08:07 · 09:59 · 12:39 |
| 2026-09-30 | 08:20 · 08:10 | 07:02 · 06:36 | 08:20 · 08:14 |
| 2026-10-01 | 08:29 · 08:29 | 04:49 · 06:43 | 06:06 · 08:20 |
| 2026-10-02 | 09:05 · 08:00 · 10:45 · 09:15 | 07:41 · 05:36 · 06:04 · 09:51 | 08:49 · 06:32 · 07:07 · 11:54 |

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
- **Ubicación** de los 110 puntos: 104 por calle y altura, 5 aproximados, 1 sólo por localidad. Primero el destino geocodificado del remito; si el renglón no tiene remito TMS, un destino conocido con la misma calle, altura y localidad; si no, Georef, Nominatim y el centro de la localidad. Cada punto se valida contra lo que dice el texto (un barrio porteño tiene que caer en CABA; el resto, en el AMBA a menos de 90 km del depósito). El archivo de destinos tiene 3 ubicaciones imposibles (JOSE JACINTO ROLON 1958: a 618 km, sin corregir; LUJAN 2968: a 19 km; RIVADAVIA 230/232: a 214 km), corregidas acá: **hay que corregirlas en Destinos**.
- **Atención** por parada: `atencionEstimada` de los parámetros (10 min + 0,25 min por bulto; 25 min de base en los expresos, detectados como al sincronizar), más lo calibrado.
- **Camiones**: los mismos que se citaron ese día (mismo servicio y hora de citación) más uno de reserva, ninguno citado de antemano: el optimizador decide cuántos usa. Capacidad **190 bultos por vuelta** (el máximo que se vio en una vuelta; Odoo no tiene capacidades), hasta 3 vueltas, 45 min de carga por vuelta (+ lo calibrado por bulto), 8 h pagas, extra hasta 3 h al 10 % del servicio la hora. Con la regla nueva, $ 15.000 de Uber por camión.
- **Depósito**: el sembrado en `server/server.ts` (-34.6705, -58.4195), **PROVISORIO**. Si el real está en otro lado cambian todas las idas y vueltas (y el valor de la regla nueva).
- **Mapa**: OSRM público (calle libre, auto) con el tráfico por franja de los parámetros (×1,45 a la mañana, ×1,3 al mediodía, ×1,5 a la tarde).
- **Sin ventanas horarias**: no las conocemos. Si los expresos reciben sólo en ciertos horarios, el ahorro baja.
- **Orden real**: Odoo no guarda en qué orden se entregó; las rutas reales en el modelo usan el mejor orden posible de cada vuelta, o sea que lo real "en el modelo" ya sale favorecido: el ahorro de rutear es, si algo, conservador.
- **Optimizador**: semilla 1, iteraciones por defecto (1000–3200 por día), 116 ms por corrida en promedio (máximo 623 ms). Con 3 semillas más y 5 veces las iteraciones, 21 de 24 corridas no mejoran; la que más mejora es el 2026-09-29 (fin en el depósito): 3 % ($ 65.432). O sea que el ahorro de arriba es, si algo, un piso. Todas las paradas quedaron asignadas en todas las corridas.

## Qué tan confiable es

- **El orden de magnitud, sí**: rutear todo el día junto (hoy cada camión sale con lo suyo, varios días vuelven a cargar con camiones a medio llenar) baja camiones y horas extra aun con las horas calibradas a lo real y con las rutas reales favorecidas por el mejor orden.
- **El número exacto, no**: hay ubicaciones aproximadas, el depósito es provisorio, la capacidad es un supuesto, no hay ventanas ni orden real, y el modelo erra mucho camión por camión. Con 12 días, un día raro pesa.
- **La regla de la última entrega** depende de dónde esté el depósito y de cuánto cueste el regreso del operario: con estos supuestos conviene decidirla por día (o por camión), no siempre.
- **Para mejorarlo**: confirmar el depósito y la capacidad de cada camión, corregir los destinos mal ubicados, cargar las ventanas de los expresos que las tengan, y volver a correr esto con las llegadas reales del GPS de la app del chofer para calibrar tráfico, carga y atención por destino.
