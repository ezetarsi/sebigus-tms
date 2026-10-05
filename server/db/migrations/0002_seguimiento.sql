CREATE TABLE "hitos" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"jornada_id" integer NOT NULL,
	"clave" text NOT NULL,
	"tipo" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"hasta" timestamp with time zone,
	"parada_id" integer,
	"vuelta" integer,
	"lat" double precision,
	"lng" double precision,
	"origen" text DEFAULT 'auto' NOT NULL,
	"datos" jsonb,
	"actualizado" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "latidos" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"jornada_id" integer NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"recibido" timestamp with time zone DEFAULT now() NOT NULL,
	"bateria" double precision,
	"cargando" boolean,
	"red" text,
	"gps" boolean,
	"primer_plano" boolean,
	"app" text,
	"version" text
);
--> statement-breakpoint
ALTER TABLE "jornadas" ADD COLUMN "seguimiento" jsonb;--> statement-breakpoint
ALTER TABLE "paradas" ADD COLUMN "llegada_auto" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "paradas" ADD COLUMN "salida_auto" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posiciones" ADD COLUMN "recibido" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "hitos" ADD CONSTRAINT "hitos_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "latidos" ADD CONSTRAINT "latidos_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hitos_jornada_clave_idx" ON "hitos" USING btree ("jornada_id","clave");--> statement-breakpoint
CREATE INDEX "hitos_tipo_ts_idx" ON "hitos" USING btree ("tipo","ts");--> statement-breakpoint
CREATE INDEX "latidos_jornada_ts_idx" ON "latidos" USING btree ("jornada_id","ts");