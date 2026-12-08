-- Gives players 25 seconds to answer an action or choose cards and pay; rows an operator already changed are left alone.
UPDATE "platform_config"
SET "value" = '{"options":[25,40],"default":25}'::jsonb,
    "description" = 'Seconds to answer an action with a Veto, or to choose cards and pay',
    "version" = "version" + 1,
    "updated_by" = 'migration',
    "updated_at" = now()
WHERE "key" = 'rooms.responseSeconds'
  AND "scope" = 'global'
  AND "value" = '{"options":[10,20],"default":10}'::jsonb;
