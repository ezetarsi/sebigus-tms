# TMS · Sebigus

Ruteo, transportes, tiempos y costos de cada envío. Reemplaza a SimpliRoute. Ver [SPEC.md](SPEC.md).

## Desarrollo

```bash
npm install
npm run dev          # API en :8799, web en :5190
```

- Usuarios iniciales: `data/local/credenciales-iniciales.txt` (se crean en el primer arranque).
- Pedidos: en desarrollo salen de una foto de Producción (`data/snapshot-odoo.json`, fuera de git).
- `npm test`, `npm run typecheck`, `npm run build`.
