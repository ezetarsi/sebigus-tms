-- Con IF [NOT] EXISTS: una base que ya tenía la primera versión de esta migración (sin el índice
-- (jornada_id, ts) no único) la vuelve a correr sin error y sólo suma ese índice.
DROP INDEX IF EXISTS "posiciones_jornada_ts_idx";--> statement-breakpoint
ALTER TABLE "latidos" ADD COLUMN IF NOT EXISTS "dispositivo" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "posiciones" ADD COLUMN IF NOT EXISTS "dispositivo" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "posiciones_jornada_disp_ts_idx" ON "posiciones" USING btree ("jornada_id","dispositivo","ts");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posiciones_jornada_ts_idx" ON "posiciones" USING btree ("jornada_id","ts");
