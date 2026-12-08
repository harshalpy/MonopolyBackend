-- Seeds every registry key that had no platform_config row with its default (see config.registry.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('auth.rateLimit', 'global', '{"default":{"window":10,"max":100},"signIn":{"window":10,"max":3},"signUp":{"window":10,"max":3},"passwordReset":{"window":60,"max":3}}'::jsonb, 'Auth requests per IP and path: max per window (seconds); signIn also covers password and email changes'),
('auth.resetsPerEmailPerHour', 'global', '3'::jsonb, 'Password reset emails one address can be sent per rolling hour; later requests still answer 200 but send nothing'),
('emotes.cooldownMs', 'global', '3000'::jsonb, 'Milliseconds a player waits between emotes in one room'),
('emotes.options', 'global', '["gg","nice","oops","wow","thinking","laugh"]'::jsonb, 'Emote ids players can send in a room (game.emote)'),
('matches.pageSize', 'global', '{"default":20,"max":50}'::jsonb, 'Matches per page of GET /me/matches by default, and the most allowed'),
('rateLimit.ipPerMinute', 'global', '300'::jsonb, 'HTTP requests a signed-out client IP can make per minute before 429'),
('rateLimit.playerPerMinute', 'global', '600'::jsonb, 'HTTP requests a signed-in player can make per minute before 429'),
('rateLimit.routePerMinute', 'global', '{"default":120,"routes":{"POST /api/v1/puzzles/:id/intent":240,"GET /api/v1/avatars/:id":600,"POST /api/v1/me/avatar":10,"POST /api/v1/realtime/ticket":30}}'::jsonb, 'Requests per minute for one API route from one IP and user agent; `routes` overrides the default per `METHOD /path` (ids as `:id`)'),
('realtime.failedJoinsPerMinute', 'global', '10'::jsonb, 'Failed room.join attempts (missing, full, started, or kicked) a player may make per minute before joins are refused'),
('realtime.maxQueuedMessages', 'global', '20'::jsonb, 'WebSocket messages one connection may have waiting to be handled; more closes it with 1008'),
('realtime.messagesPerSecond', 'global', '{"rate":5,"burst":20}'::jsonb, 'WebSocket messages one connection may send: a token bucket refilling `rate` per second up to `burst`; going over closes it with 1008'),
('rooms.kickBlockSeconds', 'global', '21600'::jsonb, 'Seconds a player the host removed from a room can''t join that room again'),
('rooms.requireReady', 'global', 'true'::jsonb, 'Whether every human seat but the host must be ready before the host can start a room')
ON CONFLICT ("key", "scope") DO NOTHING;
--> statement-breakpoint
-- Friend-mode quotas are gone (every non-Coin room is free); drop any rows an older seed or admin wrote.
DELETE FROM "platform_config" WHERE "key" LIKE 'friend.%';
