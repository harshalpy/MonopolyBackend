-- Seeds the Daily Deal keys with their registry defaults (see config.registry.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('daily.attempts', 'global', '3'::jsonb, 'Attempts each player gets at the Daily Deal puzzle per UTC day'),
('daily.firstDay', 'global', '"2026-10-21"'::jsonb, 'UTC day of Daily Deal #1; later puzzles count up from it'),
('daily.leaderboardSize', 'global', '20'::jsonb, 'Rows on the Daily Deal leaderboard')
ON CONFLICT ("key", "scope") DO NOTHING;
