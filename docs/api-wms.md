# API del TMS para el WMS

Para que el WMS (el de hoy o el que venga) sepa **qué cargar en cada camión y en qué orden**, avise
cuándo un remito está **listo para despachar** y consulte **en qué anda un remito**.

- Base: `https://tms.sebigus.com.ar/api/integraciones` (en desarrollo, `http://localhost:8799/api/integraciones`).
- Autenticación: header **`X-API-Key: <TMS_API_KEY>`** en cada pedido. Sin `TMS_API_KEY` en el
  servidor la API está apagada (`503`). Clave mala o ausente: `401`.
- JSON en UTF-8. Las horas del plan van como `"HH:MM"` (Buenos Aires); los instantes, ISO 8601.
- Errores: `{ "error": "mensaje para una persona", "detalle"?: … }`.

La clave se genera y se carga en el servidor, sin que pase por el historial:
`openssl rand -hex 32 | sudo /opt/tms/cargar-variable.sh TMS_API_KEY`; para dársela a quien programa el
WMS: `sudo grep ^TMS_API_KEY= /opt/tms/.env` (ver [deploy.md](deploy.md)). Para cambiarla, lo mismo: la
anterior deja de andar al reiniciar.

## `GET /salud`

Comprueba la clave. `200 { "ok": true, "momento": "…" }`.

## `GET /wms/hoja-de-carga?fecha=AAAA-MM-DD`

La hoja de carga del día (por defecto, hoy): por **jornada** (un camión citado) y **vuelta** (cada
salida del depósito), las paradas en **orden de carga**, que es el inverso al de entrega: lo que se
entrega último entra primero al camión. Sólo jornadas no canceladas.

```json
{
  "fecha": "2026-10-06",
  "plan": { "id": 12, "estado": "confirmado", "version": 7 },
  "jornadas": [
    {
      "jornadaId": 31,
      "estado": "confirmada",
      "color": "#df1484",
      "vehiculo": { "id": 4, "nombre": "Camion Bento 121", "patente": "LGG 987", "patenteSemi": "LGG 987", "tipo": "Camión mediano" },
      "transportista": { "id": 2, "nombre": "TRANSPORTES BENTO" },
      "citacion": "07:00",
      "chofer": "Juan",
      "odooCitacionId": 912,
      "vueltas": [
        {
          "numero": 1,
          "salidaEstimada": "07:45",
          "bultos": 50,
          "remitos": 3,
          "remitosListos": 2,
          "paradas": [
            {
              "ordenCarga": 1,
              "ordenEntrega": 2,
              "paradaId": 88,
              "destino": { "id": 5, "nombre": "Expreso Sur", "direccion": "Av. San Pedrito 3434, CABA", "esExpreso": true },
              "llegadaEstimada": "08:50",
              "bultos": 42,
              "remitos": [
                { "id": 301, "odooId": 13002, "remito": "RI/00002", "codigoWms": "T15901", "cliente": "…", "bultos": 30,
                  "expreso": "EXPRESO SUR", "estado": "planificado", "listo": "2026-10-06T12:30:00.000Z", "bultosPreparados": 29.5 }
              ]
            }
          ]
        }
      ]
    }
  ]
}
```

- `404` si no hay plan para esa fecha.
- El plan puede cambiar hasta que el camión sale (otro analista mueve una parada): conviene pedirla
  de nuevo antes de empezar a cargar cada vuelta, o comparar `plan.version`.
- `remitosListos` cuenta los que el WMS ya marcó como listos.

## `POST /wms/listos`

El WMS avisa que estos remitos están **preparados y listos para despachar** (o que ya no lo están).

```json
{
  "remitos": [
    { "remito": "RI/00074", "bultos": 15 },
    { "odooId": 12970 },
    { "codigoWms": "T15901", "bultos": 7.5 }
  ],
  "listo": true,
  "momento": "2026-10-06T09:30:00-03:00"
}
```

- Cada remito se identifica por **uno** de: `remito` (el número de Odoo, `RI/…`), `odooId` (id de
  `tms.stock.picking`) o `codigoWms`. Si lo que se manda coincide con más de uno, se pide el `odooId`.
- `bultos` (opcional): los que preparó el WMS, si difieren de los del remito.
- `listo` (por defecto `true`): con `false` se desmarcan.
- `momento` (opcional): cuándo quedó listo; por defecto, ahora.
- Hasta 1000 remitos por pedido. Es idempotente: marcar dos veces actualiza el momento y los bultos.

Respuesta `200`:

```json
{ "marcados": 2, "remitos": [{ "id": 301, "remito": "RI/00074" }, …],
  "noEncontrados": [{ "remito": "RI/99999", "motivo": "No existe en el TMS." }] }
```

`404` si no se encontró ninguno; `400` si el cuerpo no es válido. El planificador lo ve al instante
(evento `remitos-listos` en `/api/vivo`).

## `GET /wms/remitos?remito=RI/00074` (o `?odooId=12970`, o `?codigoWms=T15901`)

En qué anda un remito:

```json
{
  "id": 301, "odooId": 12970, "remito": "RI/00074", "codigoWms": "T15901", "cliente": "…",
  "bultos": 15, "estado": "planificado", "listo": null, "bultosPreparados": null,
  "destino": { "id": 5, "nombre": "Expreso Sur", "direccion": "…", "esExpreso": true },
  "viaje": { "fecha": "2026-10-06", "jornadaId": 31, "vehiculo": "Camion Bento 121", "patente": "LGG 987",
             "vuelta": 1, "ordenEntrega": 2, "llegadaEstimada": "08:50", "estadoParada": "entregada",
             "entregado": "2026-10-06T11:52:00.000Z", "receptor": "Marta", "motivo": null },
  "odooHojaRutaId": 2830
}
```

`estado`: `pendiente` · `planificado` · `en_ruta` · `entregado` · `no_entregado` · `anulado`.
`viaje` es `null` si todavía no está en ningún camión. `404` si no existe, `409` si coincide con
más de uno.

## Probarla

```bash
export TMS=https://tms.sebigus.com.ar/api/integraciones
read -rs CLAVE   # la TMS_API_KEY, sin que quede en el historial
curl -s -H "X-API-Key: $CLAVE" "$TMS/wms/hoja-de-carga?fecha=2026-10-06" | jq '.jornadas[].vueltas[].paradas[] | [.ordenCarga, .destino.nombre, .bultos]'
curl -s -H "X-API-Key: $CLAVE" -H 'Content-Type: application/json' -d '{"remitos":[{"remito":"RI/00074"}]}' "$TMS/wms/listos"
```

Código: `server/integraciones/index.ts`; pruebas: `server/integraciones/integraciones.test.ts`.
