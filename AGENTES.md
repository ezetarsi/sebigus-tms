# Cómo se trabaja en el TMS (para las sesiones/agentes)

Leé primero [SPEC.md](SPEC.md). Esto es lo práctico.

## Reglas de la casa

- **Todo en castellano rioplatense** (voseo), cálido y claro: lo usan analistas logísticos y
  choferes, no programadores. Nombres de código también en castellano, como el resto del repo.
- **La barra visual es alta** ("fachero"): oscuro primero, paneles de vidrio sobre el mapa,
  magenta Sebigus para la acción principal, celeste/verde/naranja de acento, Montserrat en títulos,
  números tabulares. Usá `src/ui/*` (Boton, Panel, Insignia, Campo, Kpi, Dialogo, Pista, Estados) y
  los tokens de `src/styles.css` (`bg-superficie`, `text-suave`, `border-borde`, `vidrio`…). Nada de
  colores sueltos que no estén en la paleta. Íconos de `lucide-react`, animaciones con `motion`.
- **El mapa**: `src/mapa/Mapa.tsx` (`<Mapa>`, `useFuente`, `useCapa`, `encuadrar`). Capas GeoJSON,
  no marcadores DOM (son cientos de puntos).
- **Datos**: `lib/api.ts` (`get/post/put/patch/del`), `lib/useDatos.ts`, `lib/vivo.ts` (SSE).
  Eventos del bus en `shared/eventos.ts`.
- **Tiempo**: minutos del día de Buenos Aires (`shared/tiempo.ts`: `hhmm`, `duracion`, `fechaBA`…).
- **Plata**: `lib/formato.ts` (`pesos`, `pesosCorto`).
- **Costos y tiempos de una jornada**: `shared/optimizador/evaluar.ts` es LA referencia
  (`evaluarJornada`). No dupliques el modelo de costos en otro lado.
- **API**: cada módulo en su carpeta (`server/<modulo>/`) con `registrar<Modulo>(app, ctx)`, sumado
  en `server/modulos.ts` (una línea). Validá con zod. Roles: `requiereRol('analista')` para editar,
  `requiereUsuario` para leer, `requiereChofer()` para la app del chofer.
- **Base**: `server/db/schema.ts`. Si de verdad necesitás una columna o tabla, agregala ahí y corré
  `npm run db:generate -- --name <tu-modulo>` para probar; al integrar se regeneran las migraciones
  de todos juntas (no te preocupes por los números).
- **Modo demo** (`server/demo`, `src/demo`): quien lo prende ve otra base (PGlite en `DATA_DIR/demo`) con la misma
  app armada por `crearApp`; un despachador elige la app por sesión. Lo que dependa de "ahora" en En vivo o en la app
  del chofer va con `ahoraDe(ctx)` en el servidor y con `lib/reloj` en la web (la demo tiene su reloj, acelerable).
- **Odoo**: nunca escribas directo; usá `server/odoo/escribir.ts` (respeta el interruptor
  `ODOO_ESCRITURA`).
- **Tests**: vitest (`npm test`). `npm run typecheck` tiene que dar limpio antes de cada commit.

## Correr tu copia

Cada agente trabaja en su worktree (`C:\tms\.worktrees\<modulo>`) con su rama `feat/<modulo>`.
`node_modules` es un junction al de `C:\tms` (no corras `npm install` en el worktree: reemplaza el
junction). Si necesitás un paquete nuevo, instalalo en `C:\tms` con `npm install --no-save <pkg>` y
sumalo a mano al `package.json` de tu rama.

```bash
export PATH="/c/Program Files/nodejs:$PATH"
# en tu worktree, con TUS puertos y TU carpeta de datos:
API_PORT=88xx WEB_PORT=51xx DATA_DIR=data/<modulo> ODOO_SNAPSHOT=C:/tms/data/snapshot-odoo.json npx tsx server/index.ts
API_PORT=88xx WEB_PORT=51xx npx vite --port 51xx --strictPort
```

- El primer arranque crea usuarios con contraseñas al azar en `DATA_DIR/credenciales-iniciales.txt`
  y lee la foto de Odoo (485 remitos, 136 destinos) y los geocodifica (~1–2 min).
- **Las cookies de `localhost` se comparten entre puertos**: en el navegador entrá por
  `http://<modulo>.localhost:51xx` para no pisarte la sesión con otro agente.
- El navegador del panel es compartido y a veces está oculto: abrí tu propia pestaña
  (`tabs_create`) y usá `read_page`/`get_page_text`; si las capturas fallan, un Chrome headless por
  CDP propio también sirve.
- Los procesos que lances en segundo plano, matalos al terminar (por puerto/PID).

## Mapa vial local (OSRM, sin el público de demostración)

`scripts/osrm/local.ps1` arma y sirve un OSRM propio en esta PC, igual que el del servidor (sin compilar, sin Docker,
sin instalar nada): baja los binarios de OSRM v26.10.0 para Windows, los perfiles y Argentina de Geofabrik (~430 MB),
recorta el AMBA con el perfil `scripts/osrm/tms.lua` y lo sirve en `127.0.0.1:5000` con `--max-table-size 1000`.

```bash
# una vez (≈ 1 min de extract + el índice; ver abajo), y queda andando en segundo plano:
powershell -ExecutionPolicy Bypass -File scripts/osrm/local.ps1 -Fondo -Datos C:/tms/data/osrm
# el servidor del TMS lo usa con:
OSRM_URL=http://127.0.0.1:5000 OSRM_DEMO=0 npx tsx server/index.ts      # (con tus otras variables)
# medir (ruta y tabla de 150×150 del AMBA) y parar:
powershell -ExecutionPolicy Bypass -File scripts/osrm/local.ps1 -Accion medir
powershell -ExecutionPolicy Bypass -File scripts/osrm/local.ps1 -Accion parar -Datos C:/tms/data/osrm
```

- Los datos van fuera de git, en `data/osrm` de la copia (o donde diga `-Datos`: con `C:/tms/data/osrm` hay **una sola
  copia para todos los worktrees**). El puerto 5000 es uno solo: si ya responde
  `curl -s "http://127.0.0.1:5000/route/v1/driving/-58.3816,-34.6037;-58.4183,-34.6466?overview=false"`, usalo y no
  levantes otro.
- Repetirlo no rehace nada que ya esté (huella del archivo, el recorte y los perfiles). `-Accion preparar -Actualizar`
  baja el OpenStreetMap más nuevo; `-Forzar` rearma igual; `-Recorte ""` arma toda la Argentina.
- En esta PC el control de aplicaciones de Windows (Smart App Control) **bloquea `osrm-customize.exe`** (y
  `osrm-datastore.exe`): el script se da cuenta y arma el índice con **CH** (`osrm-contract`) en vez de MLD. Las rutas
  y los tiempos son los mismos; sólo tarda más en armarse (~16 min con 20 hilos contra segundos de MLD). En el
  servidor va MLD.
- Medido acá (22 núcleos, 32 GB): extract del recorte **46 s** (pico 2,4 GB), partition 8 s, contract (CH) 941 s
  (0,8 GB); mapa 470 MB en disco y ~350 MB de RAM al servir; tabla 150×150 del AMBA **~0,2 s**, 1000×1000 ~2,3 s.

## Entregar

- Commits chicos y con mensaje en castellano que diga qué cambia para la persona que lo usa.
  Terminá cada mensaje con la línea `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Al final: typecheck + tests limpios, probado en el navegador, y un resumen de lo hecho, lo que
  quedó pendiente y cualquier decisión que tomaste.
