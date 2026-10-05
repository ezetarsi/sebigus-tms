CREATE TABLE "operaciones_chofer" (
	"id" text PRIMARY KEY NOT NULL,
	"jornada_id" integer NOT NULL,
	"tipo" text NOT NULL,
	"parada_id" integer,
	"ts" timestamp with time zone NOT NULL,
	"recibido" timestamp with time zone DEFAULT now() NOT NULL,
	"datos" jsonb,
	"resultado" jsonb
);
--> statement-breakpoint
DROP INDEX "posiciones_jornada_ts_idx";--> statement-breakpoint
ALTER TABLE "jornadas" ADD COLUMN "real" jsonb;--> statement-breakpoint
ALTER TABLE "operaciones_chofer" ADD CONSTRAINT "operaciones_chofer_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operaciones_chofer_jornada_idx" ON "operaciones_chofer" USING btree ("jornada_id","ts");--> statement-breakpoint
CREATE UNIQUE INDEX "posiciones_jornada_ts_idx" ON "posiciones" USING btree ("jornada_id","ts");