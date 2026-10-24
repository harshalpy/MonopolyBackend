-- History reads filter and sort on match_players alone: copy ended_at in, backfill, then require it.
ALTER TABLE "match_players" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
UPDATE "match_players" SET "ended_at" = "matches"."ended_at" FROM "matches" WHERE "matches"."id" = "match_players"."match_id";--> statement-breakpoint
ALTER TABLE "match_players" ALTER COLUMN "ended_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "match_players" ADD COLUMN "away" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "human_seats" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "matches" SET "human_seats" = "seats"."n" FROM (SELECT "match_id", count(*)::int AS "n" FROM "match_players" WHERE NOT "is_bot" GROUP BY "match_id") AS "seats" WHERE "seats"."match_id" = "matches"."id";--> statement-breakpoint
CREATE INDEX "match_players_user_ended_idx" ON "match_players" USING btree ("user_id","ended_at" DESC NULLS FIRST,"match_id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "match_players_user_totals_idx" ON "match_players" USING btree ("user_id") INCLUDE ("won","complete_sets","net_worth","steals","vetoes","collected");--> statement-breakpoint
DROP INDEX "match_players_user_id_idx";
