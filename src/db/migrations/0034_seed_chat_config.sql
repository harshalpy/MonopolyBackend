-- Seeds chat limits with their registry defaults (see config.registry.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('chat.maxLength', 'global', '200'::jsonb, 'Max characters for an in-room chat message'),
('chat.cooldownMs', 'global', '800'::jsonb, 'Milliseconds a player waits between chat messages in one room')
ON CONFLICT ("key", "scope") DO NOTHING;
