CREATE TABLE "config" (
	"clave" text PRIMARY KEY NOT NULL,
	"valor" jsonb NOT NULL,
	"actualizado" timestamp with time zone DEFAULT now() NOT NULL,
	"por" integer
);
--> statement-breakpoint
CREATE TABLE "depositos" (
	"id" serial PRIMARY KEY NOT NULL,
	"nombre" text NOT NULL,
	"direccion" text DEFAULT '' NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"principal" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "destinos" (
	"id" serial PRIMARY KEY NOT NULL,
	"clave" text NOT NULL,
	"odoo_partner_id" integer,
	"nombre" text NOT NULL,
	"direccion" text NOT NULL,
	"localidad" text,
	"cp" text,
	"provincia" text,
	"lat" double precision,
	"lng" double precision,
	"geo_fuente" text,
	"geo_precision" text,
	"geo_revisar" boolean DEFAULT false NOT NULL,
	"zona" text,
	"es_expreso" boolean DEFAULT false NOT NULL,
	"ventanas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"atencion_min" double precision,
	"atencion_aprendida_min" double precision,
	"requiere" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"telefono" text,
	"notas" text,
	"actualizado" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "destinos_clave_unique" UNIQUE("clave")
);
--> statement-breakpoint
CREATE TABLE "dispositivos" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"jornada_id" integer NOT NULL,
	"creado" timestamp with time zone DEFAULT now() NOT NULL,
	"ultimo" timestamp with time zone,
	"agente" text,
	"nombre" text
);
--> statement-breakpoint
CREATE TABLE "eventos" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"usuario_id" integer,
	"jornada_id" integer,
	"tipo" text NOT NULL,
	"entidad" text,
	"entidad_id" text,
	"datos" jsonb
);
--> statement-breakpoint
CREATE TABLE "gastos" (
	"id" serial PRIMARY KEY NOT NULL,
	"jornada_id" integer NOT NULL,
	"tipo" text NOT NULL,
	"importe" double precision NOT NULL,
	"nota" text,
	"comprobante" text,
	"creado" timestamp with time zone DEFAULT now() NOT NULL,
	"por_usuario" integer,
	"por_chofer" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "geocache" (
	"clave" text PRIMARY KEY NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"fuente" text NOT NULL,
	"precision" text,
	"respuesta" jsonb,
	"creado" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jornadas" (
	"id" serial PRIMARY KEY NOT NULL,
	"plan_id" integer NOT NULL,
	"vehiculo_id" integer NOT NULL,
	"odoo_citacion_id" integer,
	"color" text NOT NULL,
	"inicio_min" integer DEFAULT 420 NOT NULL,
	"carga_min" integer DEFAULT 30 NOT NULL,
	"carga_min_por_bulto" double precision DEFAULT 0 NOT NULL,
	"pagas_min" integer DEFAULT 480 NOT NULL,
	"extra_max_min" integer DEFAULT 0 NOT NULL,
	"vueltas_max" integer DEFAULT 2 NOT NULL,
	"fin_modo" text DEFAULT 'ultima_entrega' NOT NULL,
	"capacidad_bultos" integer,
	"capacidad_kg" integer,
	"costo_servicio" double precision DEFAULT 0 NOT NULL,
	"costo_hora_extra" double precision DEFAULT 0 NOT NULL,
	"redondeo" jsonb NOT NULL,
	"costo_regreso_operario" double precision DEFAULT 0 NOT NULL,
	"costo_km" double precision DEFAULT 0 NOT NULL,
	"habilidades" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"estado" text DEFAULT 'borrador' NOT NULL,
	"codigo" text,
	"chofer_nombre" text,
	"chofer_telefono" text,
	"acompanantes" integer DEFAULT 0 NOT NULL,
	"plan" jsonb,
	"geometria" jsonb,
	"inicio_real" timestamp with time zone,
	"fin_real" timestamp with time zone,
	"costo_real_servicio" double precision,
	"costo_real_extra" double precision,
	"peajes" double precision DEFAULT 0 NOT NULL,
	"notas" text,
	"origen" text DEFAULT 'tms' NOT NULL,
	"creado" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "paradas" (
	"id" serial PRIMARY KEY NOT NULL,
	"jornada_id" integer NOT NULL,
	"destino_id" integer NOT NULL,
	"vuelta" integer DEFAULT 1 NOT NULL,
	"orden" integer NOT NULL,
	"fija" boolean DEFAULT false NOT NULL,
	"orden_fijo" boolean DEFAULT false NOT NULL,
	"eta_llegada" integer,
	"eta_salida" integer,
	"estado" text DEFAULT 'pendiente' NOT NULL,
	"llegada_real" timestamp with time zone,
	"salida_real" timestamp with time zone,
	"lat_real" double precision,
	"lng_real" double precision,
	"receptor" text,
	"motivo" text,
	"nota" text,
	"foto" text,
	"bultos_entregados" double precision
);
--> statement-breakpoint
CREATE TABLE "pedidos" (
	"id" serial PRIMARY KEY NOT NULL,
	"odoo_id" integer,
	"nombre" text NOT NULL,
	"fecha_carga" timestamp with time zone,
	"cliente_odoo_id" integer,
	"cliente_nombre" text DEFAULT '' NOT NULL,
	"destino_id" integer,
	"bultos" double precision DEFAULT 0 NOT NULL,
	"kg" double precision,
	"lineas" integer DEFAULT 0 NOT NULL,
	"expreso" text,
	"expreso_odoo_id" integer,
	"venta" text,
	"codigo_wms" text,
	"importe" double precision,
	"estado_odoo" text,
	"estado_wms" text,
	"estado" text DEFAULT 'pendiente' NOT NULL,
	"prioridad" integer DEFAULT 1 NOT NULL,
	"observaciones" text,
	"parada_id" integer,
	"odoo_hoja_ruta_id" integer,
	"creado" timestamp with time zone DEFAULT now() NOT NULL,
	"actualizado" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pedidos_odoo_id_unique" UNIQUE("odoo_id")
);
--> statement-breakpoint
CREATE TABLE "planes" (
	"id" serial PRIMARY KEY NOT NULL,
	"fecha" date NOT NULL,
	"deposito_id" integer,
	"estado" text DEFAULT 'borrador' NOT NULL,
	"ultima_optimizacion" jsonb,
	"creado_por" integer,
	"creado" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmado_por" integer,
	"confirmado" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "planes_fecha_unique" UNIQUE("fecha")
);
--> statement-breakpoint
CREATE TABLE "posiciones" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"jornada_id" integer NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"precision" double precision,
	"velocidad" double precision,
	"rumbo" double precision,
	"bateria" double precision
);
--> statement-breakpoint
CREATE TABLE "sesiones" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"usuario_id" integer NOT NULL,
	"creada" timestamp with time zone DEFAULT now() NOT NULL,
	"expira" timestamp with time zone NOT NULL,
	"ip" text,
	"agente" text
);
--> statement-breakpoint
CREATE TABLE "sincronizaciones" (
	"id" serial PRIMARY KEY NOT NULL,
	"inicio" timestamp with time zone DEFAULT now() NOT NULL,
	"fin" timestamp with time zone,
	"origen" text NOT NULL,
	"ok" boolean,
	"resumen" jsonb,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "transportistas" (
	"id" serial PRIMARY KEY NOT NULL,
	"odoo_id" integer,
	"odoo_partner_id" integer,
	"nombre" text NOT NULL,
	"cuit" text,
	"telefono" text,
	"email" text,
	"direccion" text,
	"activo" boolean DEFAULT true NOT NULL,
	"reparte" boolean DEFAULT false NOT NULL,
	"notas" text,
	CONSTRAINT "transportistas_odoo_id_unique" UNIQUE("odoo_id")
);
--> statement-breakpoint
CREATE TABLE "usuarios" (
	"id" serial PRIMARY KEY NOT NULL,
	"usuario" text NOT NULL,
	"nombre" text NOT NULL,
	"rol" text DEFAULT 'analista' NOT NULL,
	"hash" text NOT NULL,
	"activo" boolean DEFAULT true NOT NULL,
	"tema" text DEFAULT 'dark' NOT NULL,
	"creado" timestamp with time zone DEFAULT now() NOT NULL,
	"ultimo_ingreso" timestamp with time zone,
	CONSTRAINT "usuarios_usuario_unique" UNIQUE("usuario")
);
--> statement-breakpoint
CREATE TABLE "vehiculos" (
	"id" serial PRIMARY KEY NOT NULL,
	"odoo_id" integer,
	"transportista_id" integer,
	"nombre" text NOT NULL,
	"patente" text,
	"patente_semi" text,
	"tipo" text,
	"capacidad_bultos" integer,
	"capacidad_kg" integer,
	"habilidades" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"costo_servicio" double precision,
	"pct_hora_extra" double precision,
	"color" text,
	"es_retiro" boolean DEFAULT false NOT NULL,
	"activo" boolean DEFAULT true NOT NULL,
	CONSTRAINT "vehiculos_odoo_id_unique" UNIQUE("odoo_id")
);
--> statement-breakpoint
ALTER TABLE "config" ADD CONSTRAINT "config_por_usuarios_id_fk" FOREIGN KEY ("por") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispositivos" ADD CONSTRAINT "dispositivos_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eventos" ADD CONSTRAINT "eventos_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eventos" ADD CONSTRAINT "eventos_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gastos" ADD CONSTRAINT "gastos_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gastos" ADD CONSTRAINT "gastos_por_usuario_usuarios_id_fk" FOREIGN KEY ("por_usuario") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jornadas" ADD CONSTRAINT "jornadas_plan_id_planes_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."planes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jornadas" ADD CONSTRAINT "jornadas_vehiculo_id_vehiculos_id_fk" FOREIGN KEY ("vehiculo_id") REFERENCES "public"."vehiculos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paradas" ADD CONSTRAINT "paradas_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paradas" ADD CONSTRAINT "paradas_destino_id_destinos_id_fk" FOREIGN KEY ("destino_id") REFERENCES "public"."destinos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedidos" ADD CONSTRAINT "pedidos_destino_id_destinos_id_fk" FOREIGN KEY ("destino_id") REFERENCES "public"."destinos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedidos" ADD CONSTRAINT "pedidos_parada_id_paradas_id_fk" FOREIGN KEY ("parada_id") REFERENCES "public"."paradas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planes" ADD CONSTRAINT "planes_deposito_id_depositos_id_fk" FOREIGN KEY ("deposito_id") REFERENCES "public"."depositos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planes" ADD CONSTRAINT "planes_creado_por_usuarios_id_fk" FOREIGN KEY ("creado_por") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planes" ADD CONSTRAINT "planes_confirmado_por_usuarios_id_fk" FOREIGN KEY ("confirmado_por") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posiciones" ADD CONSTRAINT "posiciones_jornada_id_jornadas_id_fk" FOREIGN KEY ("jornada_id") REFERENCES "public"."jornadas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sesiones" ADD CONSTRAINT "sesiones_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehiculos" ADD CONSTRAINT "vehiculos_transportista_id_transportistas_id_fk" FOREIGN KEY ("transportista_id") REFERENCES "public"."transportistas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "destinos_partner_idx" ON "destinos" USING btree ("odoo_partner_id");--> statement-breakpoint
CREATE INDEX "dispositivos_jornada_idx" ON "dispositivos" USING btree ("jornada_id");--> statement-breakpoint
CREATE INDEX "eventos_ts_idx" ON "eventos" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "eventos_jornada_idx" ON "eventos" USING btree ("jornada_id");--> statement-breakpoint
CREATE INDEX "gastos_jornada_idx" ON "gastos" USING btree ("jornada_id");--> statement-breakpoint
CREATE INDEX "jornadas_plan_idx" ON "jornadas" USING btree ("plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "jornadas_plan_vehiculo_idx" ON "jornadas" USING btree ("plan_id","vehiculo_id");--> statement-breakpoint
CREATE UNIQUE INDEX "jornadas_codigo_idx" ON "jornadas" USING btree ("codigo");--> statement-breakpoint
CREATE INDEX "paradas_jornada_idx" ON "paradas" USING btree ("jornada_id","vuelta","orden");--> statement-breakpoint
CREATE INDEX "pedidos_estado_idx" ON "pedidos" USING btree ("estado");--> statement-breakpoint
CREATE INDEX "pedidos_destino_idx" ON "pedidos" USING btree ("destino_id");--> statement-breakpoint
CREATE INDEX "pedidos_parada_idx" ON "pedidos" USING btree ("parada_id");--> statement-breakpoint
CREATE INDEX "posiciones_jornada_ts_idx" ON "posiciones" USING btree ("jornada_id","ts");--> statement-breakpoint
CREATE INDEX "sesiones_usuario_idx" ON "sesiones" USING btree ("usuario_id");