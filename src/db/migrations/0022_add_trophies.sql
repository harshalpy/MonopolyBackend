ALTER TABLE "player_progress" ADD COLUMN "trophies" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "player_progress" ADD COLUMN "best_trophies" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('ranks.trophies', 'global', '{"finish":5,"win":30,"coinTableWin":40,"loss":-15}'::jsonb, 'Trophies per finished match: finishing, plus a win (more at Coin tables) or a loss; never below your tier floor'),
('ranks.tiers', 'global', '[{"id":"bronze","name":"Bronze","min":0,"coins":0},{"id":"silver","name":"Silver","min":400,"coins":1000},{"id":"gold","name":"Gold","min":1000,"coins":2500},{"id":"diamond","name":"Diamond","min":2000,"coins":5000},{"id":"legend","name":"Legend","min":3500,"coins":10000}]'::jsonb, 'Rank tiers by trophy count, lowest first; reaching a tier pays its Coins once and it becomes your floor')
ON CONFLICT ("key", "scope") DO NOTHING;
