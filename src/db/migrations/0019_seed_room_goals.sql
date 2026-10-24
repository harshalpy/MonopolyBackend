-- The win goal is now chosen per room: seed the choices and drop the old fixed keys (see config.registry.ts).
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('rooms.setsToWin', 'global', '{"options":[2,3,4],"default":3}'::jsonb, 'Complete sets (different districts) needed to win, chosen per room together with rooms.cashToWin'),
('rooms.cashToWin', 'global', '{"options":[10,15,20],"default":15}'::jsonb, 'Mynt (M) needed in the bank to win, chosen per room together with rooms.setsToWin')
ON CONFLICT ("key", "scope") DO NOTHING;
--> statement-breakpoint
DELETE FROM "platform_config" WHERE "key" IN ('game.setsToWin', 'game.cashToWin');
