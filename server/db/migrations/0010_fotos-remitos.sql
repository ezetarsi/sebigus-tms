CREATE TABLE "fotos_paradas" (
	"id" serial PRIMARY KEY NOT NULL,
	"jornada_id" integer NOT NULL,
	"parada_id" integer,
	"op_id" text NOT NULL,
	"orden" integer NOT NULL,
	"tipo" text NOT NULL,
	"archivo" text NOT NULL,
	"miniatura" text,
	"bytes" integer NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"recibido" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "paradas" ADD COLUMN "fotos_esperadas" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "paradas" ADD COLUMN "sin_foto" jsonb;--> statement-breakpoint
ALTER TABLE "fotos_paradas" ADD CONSTRAINT "fotos_paradas_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fotos_paradas" ADD CONSTRAINT "fotos_paradas_parada_id_paradas_id_fk" FOREIGN KEY ("parada_id") REFERENCES "public"."paradas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fotos_paradas_op_orden_idx" ON "fotos_paradas" USING btree ("op_id","orden");--> statement-breakpoint
CREATE INDEX "fotos_paradas_parada_idx" ON "fotos_paradas" USING btree ("parada_id");--> statement-breakpoint
CREATE INDEX "fotos_paradas_jornada_idx" ON "fotos_paradas" USING btree ("jornada_id");--> statement-breakpoint
-- La foto de antes (una por entrega, en paradas.foto) cuenta como la foto del remito que se esperaba.
UPDATE "paradas" SET "fotos_esperadas" = 1 WHERE "foto" IS NOT NULL AND "estado" IN ('entregada', 'parcial');
