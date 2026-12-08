-- Faster bots: random ~0.6–1.5 s think delay per move (was 4–10 s).
UPDATE "platform_config"
SET "value" = '{"min":600,"max":1500}'::jsonb,
    "description" = 'Random thinking delay before each bot move, in ms (picked uniformly in range)',
    "version" = "version" + 1,
    "updated_by" = 'migration',
    "updated_at" = now()
WHERE "key" = 'bots.thinkMs'
  AND "scope" = 'global'
  AND "value" <> '{"min":600,"max":1500}'::jsonb;
