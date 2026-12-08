-- Today's best shows the top 5; players further down see their own place under it.
UPDATE "platform_config"
SET "value" = '5'::jsonb, "version" = "version" + 1, "updated_at" = now()
WHERE "key" = 'daily.leaderboardSize' AND "scope" = 'global';
