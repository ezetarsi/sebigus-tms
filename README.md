# TMS · Sebigus

Ruteo, transportes, tiempos y costos de cada envío. Reemplaza a SimpliRoute. Ver [SPEC.md](SPEC.md).

## Desarrollo

```bash
npm install
npm run dev          # API en :8799, web en :5190
```

- Usuarios iniciales: `data/local/credenciales-iniciales.txt` (se crean en el primer arranque).
- Pedidos: en desarrollo salen de una foto de Producción (`data/snapshot-odoo.json`, fuera de git).
  Para renovarla: `bash scripts/foto-odoo.sh` (sólo lectura, por ssh).
- `npm test`, `npm run typecheck`, `npm run build`.

## Producción

`https://tms.sebigus.com.ar` en el servidor de Azure: [docs/deploy.md](docs/deploy.md) (runbook),
[docs/odoo.md](docs/odoo.md) (qué lee y escribe en Odoo), [docs/api-wms.md](docs/api-wms.md) (API del WMS) y
[docs/rastreadores.md](docs/rastreadores.md) (rastreadores GPS con Traccar: qué comprar, instalar y configurar).

```bash
bash scripts/deploy.sh          # versión nueva (con pg_dump antes y vuelta atrás si no arranca)
```
