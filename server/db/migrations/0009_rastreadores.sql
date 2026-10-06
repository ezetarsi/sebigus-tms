CREATE TABLE "rastreador_asignaciones" (
	"id" serial PRIMARY KEY NOT NULL,
	"rastreador_id" integer NOT NULL,
	"jornada_id" integer NOT NULL,
	"desde" timestamp with time zone NOT NULL,
	"hasta" timestamp with time zone,
	"motivo_fin" text,
	"por_usuario" integer,
	"creado" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rastreadores" (
	"id" serial PRIMARY KEY NOT NULL,
	"identificador" text NOT NULL,
	"nombre" text NOT NULL,
	"modelo" text,
	"activo" boolean DEFAULT true NOT NULL,
	"nota" text,
	"ultima_ts" timestamp with time zone,
	"ultima_lat" double precision,
	"ultima_lng" double precision,
	"ultima_velocidad" double precision,
	"ultimo_rumbo" double precision,
	"ultima_precision" double precision,
	"bateria" double precision,
	"cargando" boolean,
	"ultima_senal" timestamp with time zone,
	"ultimo_protocolo" text,
	"creado" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rastreadores_identificador_unique" UNIQUE("identificador"),
	CONSTRAINT "rastreadores_nombre_unique" UNIQUE("nombre")
);
--> statement-breakpoint
ALTER TABLE "rastreador_asignaciones" ADD CONSTRAINT "rastreador_asignaciones_rastreador_id_rastreadores_id_fk" FOREIGN KEY ("rastreador_id") REFERENCES "public"."rastreadores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rastreador_asignaciones" ADD CONSTRAINT "rastreador_asignaciones_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rastreador_asignaciones" ADD CONSTRAINT "rastreador_asignaciones_por_usuario_usuarios_id_fk" FOREIGN KEY ("por_usuario") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rastreador_asignaciones_rastreador_vigente_idx" ON "rastreador_asignaciones" USING btree ("rastreador_id") WHERE "rastreador_asignaciones"."hasta" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "rastreador_asignaciones_jornada_vigente_idx" ON "rastreador_asignaciones" USING btree ("jornada_id") WHERE "rastreador_asignaciones"."hasta" is null;--> statement-breakpoint
CREATE INDEX "rastreador_asignaciones_rastreador_idx" ON "rastreador_asignaciones" USING btree ("rastreador_id","desde");--> statement-breakpoint
CREATE INDEX "rastreador_asignaciones_jornada_idx" ON "rastreador_asignaciones" USING btree ("jornada_id");