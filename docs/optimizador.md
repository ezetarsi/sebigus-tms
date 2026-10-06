# Optimizador de rutas

TypeScript puro, sin dependencias, en `shared/optimizador/`. Lo usa el servidor para el **Sugerir**
del planificador y lo puede usar la web para recalcular en vivo. El contrato está en `tipos.ts`
(unidades: minutos desde la medianoche de Buenos Aires, metros, pesos; la matriz tiene el depósito
en el nodo 0).

| Archivo | Qué hay |
|---|---|
| `tipos.ts` | El contrato: `ProblemaRuteo` (jornadas, paradas, matriz, tráfico, objetivo), `SolucionRuteo`, `JornadaPlan`, `AsignacionManual`. |
| `evaluar.ts` | **El** modelo de costos y tiempos (`evaluarJornada`, `evaluarAsignacion`, `costoObjetivo`). Todo lo que se muestra o se devuelve sale de acá. |
| `modelo.ts` | El mismo modelo, compilado y rápido (arreglos planos, cachés por posición, evaluación incremental de insertar/quitar/reemplazar). Los tests verifican que da exactamente lo mismo que `evaluarJornada`. |
| `alns.ts` | El algoritmo (construcción + ALNS). |
| `optimizar.ts` | Lo que se llama de afuera: `optimizar`, `optimizarOrden`, `factible`. |
| `azar.ts` | Generador con semilla (mismo problema + misma semilla = misma respuesta). |
| `problemas-prueba.ts` | Problemas sintéticos para tests y mediciones. |

## Qué se le pide

```ts
optimizar(problema, inicial?)            // "Sugerir": completa u optimiza respetando lo fijado
optimizarOrden(problema, asignacion)     // "Optimizar orden" del modo manual: mismo contenido, mejor orden
evaluarJornada(problema, jornada, vueltas) // ETAs, tiempo pago, extra y costo de una secuencia dada
```

- **Objetivo**: el costo de verdad de `evaluarJornada` (servicio de cada jornada usada que no esté
  citada, horas extra con su redondeo, Uber del operario si se libera en la última entrega, km si se
  pagan aparte) más una penalidad enorme por cada parada sin asignar (× prioridad), km como desempate
  (`pesoKm`) y, si se pide, balance de horas entre jornadas (`pesoBalance`). Una jornada **citada** ya
  está paga: usarla no suma servicio; una **no citada** se usa sólo si conviene.
- **Restricciones duras** (el optimizador nunca las viola): capacidad por vuelta (bultos y kg),
  ventanas de recepción, extra máxima, cantidad de vueltas, lo que pide la parada al vehículo. Lo que el
  analista **fija** (jornada, vuelta, orden) se respeta siempre, aunque viole algo: es su decisión y el
  plan lo avisa. Las penalidades crecen con la violación (minutos tarde, minutos de extra de más,
  bultos y kg de más en cada vuelta, vueltas de más, paradas que el vehículo no puede hacer): así una
  jornada que ya viene pasada por lo fijado no admite paradas libres que la pasen más. Reordenarla sí:
  el exceso de kg se redondea al miligramo (la suma con decimales no depende del orden) y "no empeora"
  se compara con una tolerancia relativa de 1e-12 (`noEmpeora` en `modelo.ts`), muy por debajo de
  cualquier empeoramiento real (un centésimo de kg de más es 1e-4 de la penalidad).
- **Lo que pide la parada** (`requiere`, ver `shared/requisitos.ts`): 'hidrogrua' = el vehículo la
  tiene que tener; los 'no_*' al revés: 'no_semi' ("No entra semi") = no va un vehículo con la
  habilidad 'semi'. Todo compara con `cumpleRequisitos`.
- **Fin de la jornada**: `'deposito'` (se paga hasta que vuelve) o `'ultima_entrega'` (se libera al
  terminar la última entrega; el regreso no se paga, se informa en `regresoNoPagoMin` y se suma
  `costoRegresoOperario`). Las vueltas intermedias siempre vuelven a cargar.
- **Lo que queda afuera** viene con el motivo en palabras del analista ("Ningún vehículo tiene lo que
  pide (semi)", "No se llega a tiempo a su horario de recepción", "Lleva 240 bultos y no entra en
  ningún vehículo"…).
- **Plan inicial**: si se pasa `inicial` (lo que el analista ya armó), es uno de los arranques y la
  respuesta nunca es peor que ese plan.

## Cómo busca

1. **Base**: lo fijado en su lugar.
2. **Construcción**: la mejor de tres (regret-3; inserción de las más lejanas primero; el plan inicial
   completado), pulida con búsqueda local.
3. **Fase 1, cerrar camiones** (hasta el 40 % de las iteraciones en que se enfría): vacía la jornada
   no citada que menos lleva, la prohíbe y destruye/repara en las demás hasta que todo entre (se ahorra
   un servicio entero) o se acabe el presupuesto de esa intentona.
4. **Fase 2, ALNS**: en cada iteración se quita un grupo de paradas (al azar, las peores, las
   relacionadas, una vuelta, una jornada, un cluster, cerrar una jornada) y se reinsertan (greedy,
   greedy con ruido, regret-2, regret-3, en orden al azar); 2-opt/or-opt en las rutas tocadas;
   aceptación por recocido simulado; los pesos de los operadores se adaptan cada 100 iteraciones según
   cuánto mejoraron. Cada nuevo mejor se pule con relocate, swap, 2-opt\* y permutación de vueltas.
   - Temperatura inicial: que una suba del 3 % del costo variable se acepte la mitad de las veces;
     baja geométricamente hasta 1/1000 según las iteraciones, **nunca según el reloj**: las del tope o,
     si se estima que no entran en `tiempoLimiteMs` (una cuenta fija: ~n/100 ms por iteración, al 80 %),
     las que entrarían; después sigue en frío hasta el tope o hasta que corte el tiempo.
   - Al insertar una parada sin ventanas en una vuelta larga, sólo se simulan las 5 posiciones de
     menos rodeo en calle libre (con ventanas en juego, todas). Se probó filtrar también con ventanas:
     no ganó tiempo y con muchas ventanas daba un poco peor, así que no quedó.
5. **Corte**: `iteracionesMax` (por defecto `max(1000, min(8000, 80 × paradas))`) o `tiempoLimiteMs`,
   lo que llegue primero. Con el mismo problema, semilla y tope la respuesta es idéntica en cualquier
   máquina y con cualquier carga, siempre que el tope de iteraciones llegue antes que el de tiempo
   (hay un test con un reloj que ya va por el 90 % del límite).

`optimizarOrden`: vueltas de hasta 8 paradas, todas las permutaciones; más largas, 2-opt + or-opt desde
varios arranques. Respeta `fijaOrden` y no cambia qué paradas lleva cada vuelta.

## Rendimiento

`npx tsx scripts/rendimiento-optimizador.ts`: problemas sintéticos (`problemaPrueba`: radio 15 km, 5–30 bultos, 20 % con ventana, hasta 3 vueltas),
límite de 3 s, promedio de 3 semillas, en la máquina de desarrollo:

| Paradas × jornadas | Citadas | Sin citar (decide cuántas usa) | Iteraciones |
|---|---:|---:|---:|
| 10 × 2 | 125 ms | 123 ms | 1000 (todas) |
| 20 × 3 | 297 ms | 320 ms | 1600 (todas) |
| 40 × 4 | 939 ms | 1,1 s | 3200 (todas) |
| 60 × 5 | 2,0 s | 2,5 s | 4800 (todas) |
| 80 × 6 | 3 s (corta el tiempo) | 3 s | ~6200 / ~4500 de 6400 |
| 150 × 8 | 3 s (corta el tiempo) | 3 s | ~2600 / ~2300 de 8000 |

`optimizarOrden`: 27 ms una vuelta de 8 (todas las permutaciones), 11 ms dos vueltas de 10.

Con los días reales (`docs/benchmark.md`, 3 a 40 paradas, 1 a 4 camiones más uno de reserva): 112 ms
por corrida en promedio, 609 ms la más larga. Un reparto típico de Sebigus se resuelve en menos de un
segundo con las iteraciones completas, o sea de forma reproducible. Para más de ~70 paradas manda el
`tiempoLimiteMs`: conviene subirlo a 5–10 s si se quiere la misma respuesta en cualquier máquina.

**Calidad**: en los 12 días reales, correr con 3 semillas más y 5 veces las iteraciones no mejora 21
de las 24 corridas; la que más mejora es el día de 40 paradas (3 %, una hora extra). En problemas
sintéticos es mejor o igual que el greedy de la primera versión en todos los casos (hay un test).

## Tests

`npm test` (vitest), 49 tests en tres archivos:

- `evaluar.test.ts`: ETAs, regreso y costo con los dos fines de jornada, espera por ventana, llegada
  fuera de ventana, redondeo de la extra (y sus bordes), vueltas que vuelven a cargar, carga por bulto,
  avisos (sobrecarga, extra, vueltas), tráfico por franja, jornadas no usadas, el objetivo
  (penalidades de ventana, de habilidad y de "no_semi"; la sobrecarga y las vueltas de más crecen con
  el exceso) y `evaluarAsignacion`.
- `modelo.test.ts`: el modelo rápido da lo mismo que `evaluarJornada`, simulando todo y de forma
  incremental; una jornada sobrecargada por kg (con decimales) se puede invertir, barajar y permutar
  sin que cambie la penalidad, y un centésimo de kg de más se sigue rechazando.
- `optimizar.test.ts`: siempre factible, sin repetidas y salido de `evaluarJornada`; respeta lo fijado;
  el plan inicial nunca empeora; determinístico (también con un reloj lento que no llega a cortar);
  mejor o igual que el greedy inicial; 150 × 8 dentro del tiempo; no usa camiones no citados si
  alcanza; decide cuántos hacen falta; prefiere repartir antes que pagar extra; fin en la última
  entrega termina antes; segunda vuelta cuando no entra; habilidades y los "no_*"; una sobrecarga o
  vueltas de más fijadas no dejan pasar paradas libres; motivos de lo que queda afuera; prioridad;
  balance; casos vacíos; y `optimizarOrden` (permutaciones, búsqueda local, orden fijo, jornada
  inexistente).

## Benchmark contra lo que pasó

`npx tsx scripts/benchmark-rutas.ts` (con `ODOO_SNAPSHOT` y `DESTINOS_GEO` si no están en
`C:/tms/data/`) arma cada día de reparto de la foto de Producción de Odoo, lo calibra con las horas
reales y lo compara con el optimizado. Escribe `docs/benchmark.md` (resultado, supuestos y qué tan
confiable es) y `data/benchmark.json`. Las consultas a OSRM, Georef y Nominatim quedan en caché en
`data/`; `VOLCAR=1` guarda además cada problema en `data/problemas/`.

Lo que dejó para el producto:

- **`cargaMinPorBulto` tendría que ser ~0,3 min, no 0** (hoy en `server/parametros.ts`). Con 0 el
  modelo se queda corto 1 h 30 por camión en promedio; la diferencia está en los días de muchos bultos.
  Con 0,32 min por bulto (una vuelta de 190 bultos tarda ~1 h en cargarse en vez de 45 min) el modelo
  reproduce las horas reales con 10 min de sesgo. La atención por parada de los parámetros está bien.
- **La regla de liberar en la última entrega no conviene siempre**: con el depósito sembrado (cerca de
  los expresos) el regreso es corto y el Uber se come el ahorro; conviene en los días en que ahorra una
  hora extra entera. Hay que volver a mirarlo cuando se confirme el depósito real.
- **Hay destinos mal geocodificados** en Destinos (a cientos de km): el benchmark los lista.

## Pendiente

- **Retiros**: una parada que trae carga al depósito no está modelada (se cuenta como una entrega que
  ocupa lugar). Una vuelta con retiros tiene que terminar en el depósito.
- **Conectar el Sugerir**: el servidor todavía sólo importa los tipos; falta el endpoint que arme el
  `ProblemaRuteo` desde la planificación del día (matriz de `server/geo`, parámetros de
  `server/parametros.ts`) y devuelva la solución.
- **Calibrar con el GPS**: cuando la app del chofer mande las llegadas reales, volver a correr el
  benchmark para ajustar tráfico, carga y atención por destino.
