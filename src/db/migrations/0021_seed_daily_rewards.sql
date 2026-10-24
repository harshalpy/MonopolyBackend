-- Seeds the daily login bonus and the matches-played milestones (see config.registry.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('rewards.dailyLogin', 'global', '{"coins":200}'::jsonb, 'Coins a player can collect once per UTC day just for showing up'),
('rewards.dailyMatches', 'global', '[{"matches":3,"coins":300},{"matches":5,"coins":600},{"matches":7,"coins":1000},{"matches":10,"coins":2000}]'::jsonb, 'Coins for finishing this many matches in one UTC day; each milestone is collected once')
ON CONFLICT ("key", "scope") DO NOTHING;
