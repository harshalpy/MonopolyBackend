DROP INDEX "currency_ledger_balance_idx";--> statement-breakpoint
CREATE INDEX "player_likes_from_day_idx" ON "player_likes" USING btree ("from_user_id","day");--> statement-breakpoint
CREATE INDEX "currency_ledger_balance_idx" ON "currency_ledger" USING btree ("user_id","currency","delta");