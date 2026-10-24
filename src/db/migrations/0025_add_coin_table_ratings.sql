CREATE TABLE "coin_table_ratings" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "coin_table_ratings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"match_id" text NOT NULL,
	"rating" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "coin_table_ratings" ADD CONSTRAINT "coin_table_ratings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coin_table_ratings_once_idx" ON "coin_table_ratings" USING btree ("user_id","match_id");--> statement-breakpoint
CREATE INDEX "coin_table_ratings_latest_idx" ON "coin_table_ratings" USING btree ("user_id","id");--> statement-breakpoint
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('coinTables.rating', 'global', '{"initial":1200,"kFactor":32}'::jsonb, 'Coin table skill rating (Elo): a new player''s rating, and K, the most one match can move it'),
('coinTables.ratingWindow', 'global', '{"points":150,"growthPerSecond":5}'::jsonb, 'Matchmaking: two players can share a table when their ratings differ by at most points, widening by growthPerSecond for every second the longer-waiting one has queued'),
('coinTables.pairCapPerHour', 'global', '3'::jsonb, 'Times the same two players can be seated at a Coin table together in a rolling hour')
ON CONFLICT ("key", "scope") DO NOTHING;