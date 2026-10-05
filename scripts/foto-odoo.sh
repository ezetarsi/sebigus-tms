#!/usr/bin/env bash
# Foto de Odoo de Producción para desarrollar y hacer demos sin tocar Odoo: data/snapshot-odoo.json.
#
#   bash scripts/foto-odoo.sh                 (desde Git Bash, en la carpeta del repo o en cualquier lado)
#   DIAS=90 bash scripts/foto-odoo.sh data/otra-foto.json
#
# SÓLO LEE: entra por ssh al servidor y corre un SELECT en una transacción READ ONLY como el usuario
# postgres (igual que se consulta hoy odoo_prod). No usa la API de Odoo ni escribe nada en el servidor:
# el JSON viaja por la salida estándar y se guarda acá. La foto anterior queda como .anterior.json.
#
# Trae (la forma que lee server/odoo/snapshot.ts):
#   pickings            tms_stock_picking creados en los últimos DIAS días (con el nombre del pedido de venta)
#   partners            los contactos de esos remitos, de los transportistas y de los renglones de hoja de ruta
#   transportistas      todos (tms_transportista no tiene "active")
#   vehiculos           todos (con el nombre del tipo como "tipo")
#   servicios           todos
#   citaciones          las de los últimos DIAS días
#   hojas_ruta          las de esas citaciones y las de esos remitos
#   hojas_ruta_lineas   los renglones de esas hojas
#   zonas               res_partner_industry (el nombre es jsonb traducido en Odoo 19: se toma es_AR)
# Ojo con los nombres de Odoo 19: res_partner no tiene display_name (es complete_name).
#
# Variables: ODOO_HOST (admin@191.239.245.105), ODOO_KEY (~/.ssh/id_ed25519), ODOO_BASE (odoo_prod), DIAS (60).
set -euo pipefail

HOST="${ODOO_HOST:-admin@191.239.245.105}"
KEY="${ODOO_KEY:-$HOME/.ssh/id_ed25519}"
BASE="${ODOO_BASE:-odoo_prod}"
DIAS="${DIAS:-60}"
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
SALIDA="${1:-$RAIZ/data/snapshot-odoo.json}"

case "$DIAS" in '' | *[!0-9]*) echo "✖ DIAS tiene que ser un número de días (vino '$DIAS')." >&2; exit 2 ;; esac
case "$BASE" in '' | *[!a-zA-Z0-9_]*) echo "✖ ODOO_BASE inválida: '$BASE'." >&2; exit 2 ;; esac
[ -d "/c/Program Files/nodejs" ] && export PATH="/c/Program Files/nodejs:$PATH"
mkdir -p "$(dirname "$SALIDA")"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

echo "› Leyendo $BASE en $HOST (últimos $DIAS días, sólo lectura)…"
# psql: -X sin .psqlrc, -q callado, -t -A sólo el valor, ON_ERROR_STOP para que un error corte con código ≠ 0.
ssh -i "$KEY" -o BatchMode=yes "$HOST" "sudo -n -u postgres psql -X -q -t -A -v ON_ERROR_STOP=1 -v dias=$DIAS -d $BASE" >"$TMP" <<'SQL'
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '120s';
WITH
rem AS (
  SELECT sp.* FROM tms_stock_picking sp
  WHERE sp.create_date >= (now() at time zone 'UTC') - interval '1 day' * :dias
),
cit AS (
  SELECT c.* FROM tms_citation c
  WHERE c.date >= ((now() at time zone 'America/Argentina/Buenos_Aires') - interval '1 day' * :dias)::date
),
hdr AS (
  SELECT r.* FROM tms_roadmap r
  WHERE r.citation_id IN (SELECT id FROM cit)
     OR r.id IN (SELECT tms_roadmap_id FROM rem WHERE tms_roadmap_id IS NOT NULL)
),
lin AS (
  SELECT l.* FROM tms_roadmap_line l WHERE l.roadmap_id IN (SELECT id FROM hdr)
),
socios AS (
  SELECT partner_id AS id FROM rem
  UNION SELECT partner_address_id FROM rem
  UNION SELECT partner_id FROM tms_transportista
  UNION SELECT partner_id FROM lin
)
SELECT json_build_object(
  'extraido', now(),
  'dias', :dias,
  'pickings', (
    SELECT coalesce(json_agg(json_build_object(
      'id', sp.id, 'name', sp.name, 'create_date', sp.create_date, 'fecha_entrega', sp.fecha_entrega,
      'fecha_despacho', sp.fecha_despacho, 'codigo_wms', sp.codigo_wms, 'doc_origen', sp.doc_origen,
      'partner_id', sp.partner_id, 'partner_address_id', sp.partner_address_id,
      'cantidad_bultos', sp.cantidad_bultos, 'cantidad_lineas', sp.cantidad_lineas, 'carrier_id', sp.carrier_id,
      'observaciones', sp.observaciones, 'estado_digip', sp.estado_digip, 'estado_despacho', sp.estado_despacho,
      'delivery_state', sp.delivery_state, 'direccion_entrega', sp.direccion_entrega,
      'contacto_calle', sp.contacto_calle, 'contacto_cp', sp.contacto_cp, 'contacto_ciudad', sp.contacto_ciudad,
      'company_id', sp.company_id, 'sale_id', sp.sale_id, 'sale_name', so.name, 'amount_totals', sp.amount_totals,
      'tms_roadmap_line_id', sp.tms_roadmap_line_id, 'tms_roadmap_id', sp.tms_roadmap_id, 'tms_citation_id', sp.tms_citation_id
    ) ORDER BY sp.id), '[]'::json)
    FROM rem sp LEFT JOIN sale_order so ON so.id = sp.sale_id
  ),
  'partners', (
    SELECT coalesce(json_agg(json_build_object(
      'id', p.id, 'name', p.name, 'display_name', p.complete_name, 'parent_id', p.parent_id, 'type', p.type,
      'is_company', p.is_company, 'street', p.street, 'street2', p.street2, 'city', p.city, 'zip', p.zip,
      'state', st.name, 'lat', p.partner_latitude, 'lng', p.partner_longitude, 'phone', p.phone, 'vat', p.vat,
      'industry_id', p.industry_id, 'transportista_id', p.transportista_id,
      -- campo de sale_enhancement: si no existiera, to_jsonb da null en vez de romper la consulta
      'recibe_mercaderia', to_jsonb(p) -> 'recibe_mercaderia'
    ) ORDER BY p.id), '[]'::json)
    FROM res_partner p LEFT JOIN res_country_state st ON st.id = p.state_id
    WHERE p.id IN (SELECT id FROM socios WHERE id IS NOT NULL)
  ),
  'transportistas', (
    SELECT coalesce(json_agg(json_build_object('id', t.id, 'partner_id', t.partner_id) ORDER BY t.id), '[]'::json)
    FROM tms_transportista t
  ),
  'vehiculos', (
    SELECT coalesce(json_agg(json_build_object(
      'id', v.id, 'transport_type_id', v.transport_type_id, 'create_uid', v.create_uid, 'write_uid', v.write_uid,
      'name', v.name, 'patente_trc', v.patente_trc, 'patente_semi', v.patente_semi, 'active', v.active,
      'create_date', v.create_date, 'write_date', v.write_date, 'weight_capacity_limit', v.weight_capacity_limit,
      'package_limit', v.package_limit, 'transportista_id', v.transportista_id, 'tipo', tt.name
    ) ORDER BY v.id), '[]'::json)
    FROM tms_transport v LEFT JOIN tms_transport_type tt ON tt.id = v.transport_type_id
  ),
  'servicios', (
    SELECT coalesce(json_agg(json_build_object('id', s.id, 'name', s.name, 'code', s.code, 'active', s.active) ORDER BY s.id), '[]'::json)
    FROM tms_service s
  ),
  'citaciones', (
    SELECT coalesce(json_agg(json_build_object(
      'id', c.id, 'name', c.name, 'date', c.date, 'empresa_id', c.empresa_id, 'transport_id', c.transport_id,
      'transport_type_id', c.transport_type_id, 'service_id', c.service_id, 'area', c.area,
      'hour_citation', c.hour_citation, 'hour_arrival', c.hour_arrival, 'extra_hours', c.extra_hours,
      'tolls_quantity', c.tolls_quantity, 'amount_service', c.amount_service, 'amount_extra_hours', c.amount_extra_hours,
      'tolls_amount', c.tolls_amount, 'amount_total', c.amount_total, 'state', c.state, 'observations', c.observations
    ) ORDER BY c.date DESC, c.id DESC), '[]'::json)
    FROM cit c
  ),
  'hojas_ruta', (
    SELECT coalesce(json_agg(json_build_object(
      'id', r.id, 'name', r.name, 'transport_id', r.transport_id, 'citation_id', r.citation_id, 'area', r.area,
      'state', r.state, 'in_ruta', r.in_ruta, 'date', r.date, 'total_bulk_defendant', r.total_bulk_defendant,
      'total_bulk_picking', r.total_bulk_picking, 'assistants', r.assistants, 'observations', r.observations
    ) ORDER BY r.id), '[]'::json)
    FROM hdr r
  ),
  'hojas_ruta_lineas', (
    SELECT coalesce(json_agg(json_build_object(
      'id', l.id, 'name', l.name, 'roadmap_id', l.roadmap_id, 'transport_id', l.transport_id, 'partner_id', l.partner_id,
      'tms_stock_picking_id', l.tms_stock_picking_id, 'state', l.state, 'in_ruta', l.in_ruta, 'direction', l.direction,
      'type_roadmap', l.type_roadmap, 'bulk_defendant', l.bulk_defendant, 'bulk_picking', l.bulk_picking,
      'is_canceled', l.is_canceled, 'date', l.date, 'citation_date', l.citation_date
    ) ORDER BY l.id), '[]'::json)
    FROM lin l
  ),
  'zonas', (
    SELECT coalesce(json_agg(json_build_object('id', z.id, 'name', coalesce(z.name ->> 'es_AR', z.name ->> 'en_US')) ORDER BY z.id), '[]'::json)
    FROM res_partner_industry z
  )
);
COMMIT;
SQL

# La respuesta es una sola línea de JSON: se valida antes de pisar la foto anterior.
if command -v node >/dev/null 2>&1; then
  node -e '
    const fs = require("fs")
    const f = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
    const claves = ["pickings", "partners", "transportistas", "vehiculos", "servicios", "citaciones", "hojas_ruta", "hojas_ruta_lineas", "zonas"]
    for (const k of claves) if (!Array.isArray(f[k])) throw new Error("falta " + k)
    if (!f.pickings.length) throw new Error("la foto no trae remitos: ¿la base es la correcta?")
    console.log("  " + claves.map((k) => `${f[k].length} ${k}`).join(" · "))
  ' "$TMP"
else
  grep -q '"pickings"' "$TMP" || { echo "✖ La respuesta no parece una foto de Odoo:" >&2; head -c 400 "$TMP" >&2; exit 1; }
fi

ANTERIOR=""
if [ -f "$SALIDA" ]; then cp -p "$SALIDA" "${SALIDA%.json}.anterior.json"; ANTERIOR=" La anterior quedó en ${SALIDA%.json}.anterior.json"; fi
mv "$TMP" "$SALIDA"
trap - EXIT
echo "✓ Foto guardada en $SALIDA ($(du -h "$SALIDA" | cut -f1)).$ANTERIOR"
