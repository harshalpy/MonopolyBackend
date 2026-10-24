-- Server timings and list sizes that were hardcoded; defaults match the old constants (see config.ops.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('game.timerWorker', 'global', '{"concurrency":8,"leaseSeconds":30}'::jsonb, 'Game timer worker: matches handled at once per instance, and seconds a claimed timer stays leased before it''s retried'),
('rooms.lobbyGraceSeconds', 'global', '15'::jsonb, 'Seconds a lobby seat waits for its player''s socket to come back before the seat is given up'),
('rooms.publicListSize', 'global', '30'::jsonb, 'Open public rooms listed by GET /rooms/public, newest first'),
('coinTables.ticketTtlSeconds', 'global', '1800'::jsonb, 'Seconds a Coin table queue ticket lives; players queued longer are dropped before a table is seated'),
('coinTables.pairWindowSeconds', 'global', '3600'::jsonb, 'Rolling window, in seconds, over which coinTables.pairCapPerHour counts two players seated together'),
('progress.maxPins', 'global', '3'::jsonb, 'Achievements a player can pin to their profile')
ON CONFLICT ("key", "scope") DO NOTHING;
