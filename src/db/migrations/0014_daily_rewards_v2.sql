-- Daily Deal rewards v2: base per attempt plus a speed bonus, and a 7-day streak timeline.
INSERT INTO "platform_config" ("key", "scope", "value", "description") VALUES
('daily.rewards', 'global', '{"attempts": [3000, 2000, 1000], "speedBonus": 1000, "fullSpeedSeconds": 30, "noSpeedSeconds": 300}'::jsonb, 'Daily Deal Coins: base per attempt (1, 2, 3, …), plus a speed bonus paid in full at fullSpeedSeconds and shrinking to 0 at noSpeedSeconds'),
('daily.streak', 'global', '[{"coins": 250, "shield": false}, {"coins": 500, "shield": false}, {"coins": 750, "shield": true}, {"coins": 1000, "shield": false}, {"coins": 1500, "shield": false}, {"coins": 2000, "shield": false}, {"coins": 5000, "shield": true}]'::jsonb, 'Daily Deal streak timeline: extra Coins (and a No-Coin-Loss Shield) for solving on consecutive days; repeats after the last day')
ON CONFLICT ("key", "scope") DO UPDATE SET "value" = EXCLUDED."value", "description" = EXCLUDED."description", "version" = "platform_config"."version" + 1, "updated_at" = now();
--> statement-breakpoint
-- Tops up solves paid under v1 to the v2 base and speed bonus, plus day 1 of the streak.
CREATE TEMP TABLE "daily_v2" ON COMMIT DROP AS
SELECT "user_id", "day", "coins" AS "paid",
    CASE "solved_attempt" WHEN 1 THEN 3000 WHEN 2 THEN 2000 ELSE 1000 END AS "base",
    (floor(1000 * greatest(0, least(1, (300 - coalesce("solved_ms", 300000) / 1000.0) / 270)) / 10) * 10)::int AS "speed",
    250 AS "streak"
FROM "daily_results"
WHERE "solved" = true AND "reward" IS NULL;
--> statement-breakpoint
INSERT INTO "currency_ledger" ("user_id", "currency", "delta", "reason", "reference_id")
SELECT "user_id", 'coins', "base" + "speed" - "paid", 'daily.solve.topup', "day" FROM "daily_v2" WHERE "base" + "speed" > "paid"
UNION ALL
SELECT "user_id", 'coins', "streak", 'daily.streak', "day" FROM "daily_v2"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "daily_results" AS d
SET "coins" = v."base" + v."speed" + v."streak",
    "reward" = jsonb_build_object('base', v."base", 'speed', v."speed", 'streak', v."streak", 'shield', false, 'streakDay', 1, 'coins', v."base" + v."speed" + v."streak")
FROM "daily_v2" AS v
WHERE d."user_id" = v."user_id" AND d."day" = v."day";
