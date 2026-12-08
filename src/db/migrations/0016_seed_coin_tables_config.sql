-- Seeds the Coin table keys with their registry defaults (see config.registry.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('coinTables.enabled', 'global', 'true'::jsonb, 'Coin tables matchmaking on or off (turn off per region where required)'),
('coinTables.tiers', 'global', '[{"id": "bronze", "name": "Bronze", "entry": 1000}, {"id": "silver", "name": "Silver", "entry": 2000}, {"id": "gold", "name": "Gold", "entry": 4000}, {"id": "diamond", "name": "Diamond", "entry": 8000}]'::jsonb, 'Coin table tiers: the Coin entry every player pays into the pot'),
('coinTables.formats', 'global', '[{"id": "3x", "label": "3x", "players": 3, "teams": false, "timeLimit": "10m"}, {"id": "4x", "label": "4x", "players": 4, "teams": false, "timeLimit": "15m"}, {"id": "4x-teams", "label": "4x Teams", "players": 4, "teams": true, "timeLimit": "15m"}, {"id": "5x", "label": "5x", "players": 5, "teams": false, "timeLimit": "15m"}]'::jsonb, 'Coin table sizes: players per table (the pot multiplier), teams, and time limit')
ON CONFLICT ("key", "scope") DO NOTHING;
