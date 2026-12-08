-- Speeds daily reward match counts: user_id + ended_at WHERE away = false
CREATE INDEX IF NOT EXISTS "match_players_user_day_active_idx"
    ON "match_players" ("user_id", "ended_at")
    WHERE "away" = false;
