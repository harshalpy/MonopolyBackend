-- Bot think delay: random 4–10 seconds per move.
UPDATE "platform_config"
SET "value" = '{"min":4000,"max":10000}'::jsonb,
    "description" = 'Random thinking delay before each bot move, in ms (picked uniformly in range)',
    "version" = "version" + 1,
    "updated_by" = 'migration',
    "updated_at" = now()
WHERE "key" = 'bots.thinkMs'
  AND "scope" = 'global'
  AND "value" <> '{"min":4000,"max":10000}'::jsonb;
