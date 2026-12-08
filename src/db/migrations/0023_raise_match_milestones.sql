-- Bigger matches-played milestones: 3, 5, 7 and 10 matches pay 1,000 / 3,000 / 5,000 / 10,000 Coins.
UPDATE "platform_config"
SET "value" = '[{"matches":3,"coins":1000},{"matches":5,"coins":3000},{"matches":7,"coins":5000},{"matches":10,"coins":10000}]'::jsonb,
    "version" = "version" + 1,
    "updated_at" = now()
WHERE "key" = 'rewards.dailyMatches' AND "scope" = 'global';
