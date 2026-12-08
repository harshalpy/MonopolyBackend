-- Seeds the Daily Deal Coin rewards with the registry default (see config.registry.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('daily.rewards', 'global', '[150, 100, 50]'::jsonb, 'Coins for solving the Daily Deal on attempt 1, 2, 3, …; later attempts get the last value')
ON CONFLICT ("key", "scope") DO NOTHING;
