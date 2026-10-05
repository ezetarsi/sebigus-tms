ALTER TABLE "destinos" ADD COLUMN "geo_normalizada" text;--> statement-breakpoint
ALTER TABLE "destinos" ADD COLUMN "geo_motivo" text;--> statement-breakpoint
ALTER TABLE "pedidos" ADD COLUMN "listo_despacho" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pedidos" ADD COLUMN "bultos_preparados" double precision;