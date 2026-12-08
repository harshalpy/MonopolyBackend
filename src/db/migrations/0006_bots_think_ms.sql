-- Longer random bot "thinking" pause so moves feel less instant.
UPDATE "platform_config"
SET "value" = '{"min":4000,"max":10000}'::jsonb,
    "description" = 'Random thinking delay before each bot move, in ms (picked uniformly in range)',
    "version" = "version" + 1,
    "updated_by" = 'migration',
    "updated_at" = now()
WHERE "key" = 'bots.thinkMs'
  AND "scope" = 'global'
  AND (
    "value" = '{"min":600,"max":1800}'::jsonb
    OR "value" = '{"min":1500,"max":4000}'::jsonb
  );
