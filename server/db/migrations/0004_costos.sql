ALTER TABLE "jornadas" ADD COLUMN "manuales" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- Lo que el analista ya había cargado a mano en Costos (queda en la bitácora, evento jornada.costo_real):
-- de cada campo manda el último PATCH; si lo vació (null), vuelve a ser de Odoo. La pantalla de antes
-- mandaba también lo que sólo mostraba, aunque nadie lo tocara: un importe en 0 (la extra que calculaba
-- en $0) y la observación de la citación de Odoo no cuentan como cargados a mano.
UPDATE "jornadas" AS j SET "manuales" = coalesce((
  SELECT jsonb_agg(u.campo) FROM (
    SELECT DISTINCT ON (k.key) k.key AS campo, k.value AS valor
    FROM "eventos" AS e, jsonb_each(e."datos") AS k
    WHERE e."jornada_id" = j."id" AND e."tipo" = 'jornada.costo_real' AND jsonb_typeof(e."datos") = 'object'
    ORDER BY k.key, e."id" DESC
  ) AS u
  WHERE u.campo IN ('costoRealServicio', 'costoRealExtra', 'peajes', 'fin', 'notas')
    AND jsonb_typeof(u.valor) <> 'null' AND u.valor <> '""'::jsonb
    AND NOT (u.campo IN ('costoRealServicio', 'costoRealExtra') AND u.valor = '0'::jsonb)
    AND NOT (u.campo = 'notas' AND u.valor = coalesce(j."odoo" -> 'observaciones', 'null'::jsonb))
), '[]'::jsonb)
WHERE EXISTS (SELECT 1 FROM "eventos" AS e WHERE e."jornada_id" = j."id" AND e."tipo" = 'jornada.costo_real');
