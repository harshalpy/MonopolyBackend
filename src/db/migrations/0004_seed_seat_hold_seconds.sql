-- Seeds game.seatHoldSeconds with its registry default (see config.registry.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('game.seatHoldSeconds', 'global', '90'::jsonb, 'Seconds a disconnected player''s seat is held before a bot plays for it')
ON CONFLICT ("key", "scope") DO NOTHING;
