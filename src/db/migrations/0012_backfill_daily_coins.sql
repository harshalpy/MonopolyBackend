-- Pays Daily Deal solves made before Coin rewards existed, at the default rates (150 / 100 / 50).
UPDATE "daily_results"
SET "coins" = CASE "solved_attempt" WHEN 1 THEN 150 WHEN 2 THEN 100 ELSE 50 END
WHERE "solved" = true AND "coins" = 0;
--> statement-breakpoint
INSERT INTO "currency_ledger" ("user_id", "currency", "delta", "reason", "reference_id")
SELECT "user_id", 'coins', "coins", 'daily.solve', "day"
FROM "daily_results"
WHERE "solved" = true AND "coins" > 0
ON CONFLICT DO NOTHING;
