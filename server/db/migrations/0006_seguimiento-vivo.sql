DROP INDEX "posiciones_jornada_ts_idx";--> statement-breakpoint
ALTER TABLE "latidos" ADD COLUMN "dispositivo" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "posiciones" ADD COLUMN "dispositivo" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "posiciones_jornada_disp_ts_idx" ON "posiciones" USING btree ("jornada_id","dispositivo","ts");--> statement-breakpoint
CREATE INDEX "posiciones_jornada_ts_idx" ON "posiciones" USING btree ("jornada_id","ts");