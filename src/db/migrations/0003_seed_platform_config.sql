-- Seeds every platform_config key with its registry default (see config.registry.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('game.setsToWin', 'global', '3'::jsonb, 'Complete sets (different districts) needed to win, together with game.cashToWin'),
('game.cashToWin', 'global', '15'::jsonb, 'Mynt (M) needed in the bank to win, together with game.setsToWin'),
('game.awayAfterIdleTurns', 'global', '2'::jsonb, 'Turn timers in a row a seat can miss before it''s marked Away and a bot plays for it'),
('rooms.timeLimits', 'global', '{"options":["10m","15m","untilWin"],"default":"untilWin"}'::jsonb, 'Match clock choices for a room'),
('rooms.turnTimerSeconds', 'global', '{"options":[30,60,90,null],"default":60}'::jsonb, 'Turn timer choices in seconds (null means off)'),
('rooms.responseSeconds', 'global', '{"options":[10,20],"default":10}'::jsonb, 'Seconds to answer an action with a Veto, or to pay'),
('rooms.playerCounts', 'global', '{"min":2,"max":5}'::jsonb, 'Smallest and largest room size'),
('rooms.botLevels', 'global', '{"options":["easy","normal","shark"],"default":"normal"}'::jsonb, 'Bot difficulty choices when the host adds a bot'),
('bots.thinkMs', 'global', '{"min":600,"max":1800}'::jsonb, 'Range of a bot''s thinking delay before each move, in ms'),
('app.minClientVersion', 'global', '"0.1.0"'::jsonb, 'Oldest Application version allowed to play; older apps show the update screen'),
('app.featureFlags', 'global', '{"coinTables":false,"quickMatch":false}'::jsonb, 'Feature switches returned by GET /app/status')
ON CONFLICT ("key", "scope") DO NOTHING;
