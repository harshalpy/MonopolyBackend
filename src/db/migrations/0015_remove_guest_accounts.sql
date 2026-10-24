-- Every player needs an account: remove guest users (sessions, Coins, and Daily results cascade; match seats keep their name).
DELETE FROM "users" WHERE "is_anonymous" = true;
--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "is_anonymous";
