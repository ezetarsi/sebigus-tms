CREATE TABLE "escrituras_odoo" (
	"id" serial PRIMARY KEY NOT NULL,
	"jornada_id" integer NOT NULL,
	"tipo" text NOT NULL,
	"parada_id" integer,
	"creado" timestamp with time zone DEFAULT now() NOT NULL,
	"intentos" integer DEFAULT 0 NOT NULL,
	"proximo" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"hecho" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "dispositivos" ADD COLUMN "revocado" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dispositivos" ADD COLUMN "desfase_ms" integer;--> statement-breakpoint
ALTER TABLE "dispositivos" ADD COLUMN "desfase_en" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "escrituras_odoo" ADD CONSTRAINT "escrituras_odoo_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "escrituras_odoo_pendientes_idx" ON "escrituras_odoo" USING btree ("hecho","id");