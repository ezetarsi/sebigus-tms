ALTER TABLE "destinos" ADD COLUMN "fuera_de_zona" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pedidos" ADD COLUMN "tipo_entrega" text DEFAULT 'sin_transportista' NOT NULL;--> statement-breakpoint
-- Los remitos que ya estaban: el tipo sale del transportista que tienen (cada sincronización con Odoo lo recalcula;
-- misma regla que shared/alcance.ts). fuera_de_zona lo calcula el servidor al arrancar, con la zona configurada.
UPDATE "pedidos" SET "tipo_entrega" = CASE
  WHEN "expreso_odoo_id" IS NULL THEN 'sin_transportista'
  WHEN lower(coalesce("expreso", '')) ~ '^\s*reparto\s+propio' THEN 'reparto_propio'
  WHEN lower(coalesce("expreso", '')) ~ '(^|[^a-z])(retiro|cabify|remis|mercado\s*libre|uber)([^a-z]|$)' OR lower(trim(coalesce("expreso", ''))) = 'auto' THEN 'retiro'
  ELSE 'expreso'
END;
