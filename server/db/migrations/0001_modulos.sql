CREATE TABLE "odoo_hojas_ruta" (
	"id" serial PRIMARY KEY NOT NULL,
	"odoo_id" integer NOT NULL,
	"jornada_id" integer,
	"odoo_citacion_id" integer,
	"nombre" text NOT NULL,
	"fecha" date,
	"area" text,
	"estado" text,
	"ayudantes" integer DEFAULT 0 NOT NULL,
	"observaciones" text,
	CONSTRAINT "odoo_hojas_ruta_odoo_id_unique" UNIQUE("odoo_id")
);
--> statement-breakpoint
CREATE TABLE "odoo_hojas_ruta_lineas" (
	"id" serial PRIMARY KEY NOT NULL,
	"odoo_id" integer NOT NULL,
	"hoja_ruta_id" integer NOT NULL,
	"vuelta" integer DEFAULT 1 NOT NULL,
	"remito_odoo_id" integer,
	"partner_odoo_id" integer,
	"direccion" text,
	"tipo" text DEFAULT 'delivery' NOT NULL,
	"bultos_demandados" double precision DEFAULT 0 NOT NULL,
	"bultos_pickeados" double precision DEFAULT 0 NOT NULL,
	"cancelada" boolean DEFAULT false NOT NULL,
	CONSTRAINT "odoo_hojas_ruta_lineas_odoo_id_unique" UNIQUE("odoo_id")
);
--> statement-breakpoint
DROP INDEX "jornadas_plan_vehiculo_idx";--> statement-breakpoint
ALTER TABLE "destinos" ADD COLUMN "geo_normalizada" text;--> statement-breakpoint
ALTER TABLE "destinos" ADD COLUMN "geo_motivo" text;--> statement-breakpoint
ALTER TABLE "jornadas" ADD COLUMN "odoo" jsonb;--> statement-breakpoint
ALTER TABLE "pedidos" ADD COLUMN "listo_despacho" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pedidos" ADD COLUMN "bultos_preparados" double precision;--> statement-breakpoint
ALTER TABLE "transportistas" ADD COLUMN "manuales" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "vehiculos" ADD COLUMN "manuales" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "odoo_hojas_ruta" ADD CONSTRAINT "odoo_hojas_ruta_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odoo_hojas_ruta_lineas" ADD CONSTRAINT "odoo_hojas_ruta_lineas_hoja_ruta_id_odoo_hojas_ruta_id_fk" FOREIGN KEY ("hoja_ruta_id") REFERENCES "public"."odoo_hojas_ruta"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "odoo_hojas_ruta_jornada_idx" ON "odoo_hojas_ruta" USING btree ("jornada_id");--> statement-breakpoint
CREATE INDEX "odoo_hojas_ruta_lineas_hoja_idx" ON "odoo_hojas_ruta_lineas" USING btree ("hoja_ruta_id");--> statement-breakpoint
CREATE INDEX "odoo_hojas_ruta_lineas_remito_idx" ON "odoo_hojas_ruta_lineas" USING btree ("remito_odoo_id");--> statement-breakpoint
CREATE INDEX "jornadas_odoo_citacion_idx" ON "jornadas" USING btree ("odoo_citacion_id");--> statement-breakpoint
CREATE UNIQUE INDEX "jornadas_plan_vehiculo_idx" ON "jornadas" USING btree ("plan_id","vehiculo_id") WHERE "jornadas"."origen" = 'tms';