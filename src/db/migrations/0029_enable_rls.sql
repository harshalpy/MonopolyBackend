-- Row-level security for the five database roles; the model is explained in docs/RLS.md.
-- Needs `bun run db:roles` (the roles) and `bun run db:owner` (table ownership) first.

-- 1. Context helpers ---------------------------------------------------------------------------
CREATE SCHEMA app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO database_backend, database_user, database_admin;

CREATE FUNCTION app.user_id() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app.is_system() RETURNS boolean
    LANGUAGE sql STABLE
    AS $$ SELECT coalesce(current_setting('app.ctx', true), '') = 'system' $$;

-- SECURITY DEFINER so the match_players lookup doesn't re-enter match_players' own policy.
CREATE FUNCTION app.played_in(match uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
    AS $$ SELECT EXISTS (
        SELECT 1 FROM public.match_players mp
        WHERE mp.match_id = match AND mp.user_id = app.user_id()
    ) $$;

REVOKE ALL ON FUNCTION app.user_id(), app.is_system(), app.played_in(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.user_id(), app.is_system(), app.played_in(uuid)
    TO database_backend, database_user, database_admin;

-- Not in the Drizzle schema on purpose: it exists only for app.played_in (see docs/RLS.md).
CREATE INDEX match_players_match_user_idx ON match_players (match_id, user_id);

-- 2. Start from zero ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA drizzle FROM PUBLIC;
GRANT USAGE ON SCHEMA public
    TO database_backend, database_user, database_admin, database_authentication;
ALTER DEFAULT PRIVILEGES FOR ROLE database_owner IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;

-- 3. Grants (what a role may touch at all) -----------------------------------------------------
-- authentication: the four Better Auth tables, nothing else
GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, accounts, verifications
    TO database_authentication;

-- user (player context)
GRANT SELECT (id, name, image) ON users TO database_user;
GRANT SELECT ON currency_ledger, xp_ledger, player_progress, player_achievements, player_counters,
    player_missions, player_likes, daily_results, coin_table_ratings, matches, match_players,
    match_events, platform_config TO database_user;
GRANT INSERT (user_id, pinned), UPDATE (pinned, updated_at) ON player_progress TO database_user;
GRANT INSERT (from_user_id, to_user_id, day) ON player_likes TO database_user;
GRANT INSERT (user_id, day, attempts, updated_at), UPDATE (attempts, updated_at)
    ON daily_results TO database_user;

-- backend (system context): no DELETE anywhere, no UPDATE on ledgers
GRANT SELECT (id, name, image) ON users TO database_backend;
GRANT SELECT ON currency_ledger, xp_ledger, player_progress, player_achievements, player_counters,
    player_missions, player_likes, daily_results, coin_table_ratings, matches, match_players,
    match_events, platform_config TO database_backend;
GRANT INSERT ON currency_ledger, xp_ledger, player_achievements, coin_table_ratings,
    matches, match_players, match_events TO database_backend;
GRANT INSERT, UPDATE ON player_progress, player_counters, player_missions, daily_results
    TO database_backend;

-- admin
GRANT SELECT, DELETE ON users TO database_admin;
GRANT UPDATE (name, image, updated_at) ON users TO database_admin;
GRANT SELECT (id, user_id, expires_at, ip_address, user_agent, created_at, updated_at), DELETE
    ON sessions TO database_admin;
GRANT SELECT (id, user_id, provider_id, created_at, updated_at) ON accounts TO database_admin;
GRANT SELECT ON currency_ledger, xp_ledger, player_progress, player_achievements, player_counters,
    player_missions, player_likes, daily_results, coin_table_ratings, matches, match_players,
    match_events, platform_config TO database_admin;
GRANT INSERT ON currency_ledger TO database_admin;
GRANT UPDATE ON player_progress TO database_admin;
GRANT DELETE ON player_likes TO database_admin;
GRANT INSERT, UPDATE ON platform_config TO database_admin;

-- 4. Turn RLS on ------------------------------------------------------------------------------
ALTER TABLE users               ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions            ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts            ENABLE ROW LEVEL SECURITY;
ALTER TABLE verifications       ENABLE ROW LEVEL SECURITY;
ALTER TABLE currency_ledger     ENABLE ROW LEVEL SECURITY;
ALTER TABLE xp_ledger           ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_progress     ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_achievements ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_counters     ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_missions     ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_likes        ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_results       ENABLE ROW LEVEL SECURITY;
ALTER TABLE coin_table_ratings  ENABLE ROW LEVEL SECURITY;
ALTER TABLE matches             ENABLE ROW LEVEL SECURITY;
ALTER TABLE match_players       ENABLE ROW LEVEL SECURITY;
ALTER TABLE match_events        ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_config     ENABLE ROW LEVEL SECURITY;

-- 5. Policies: authentication -----------------------------------------------------------------
CREATE POLICY auth_all ON users         FOR ALL TO database_authentication USING (true) WITH CHECK (true);
CREATE POLICY auth_all ON sessions      FOR ALL TO database_authentication USING (true) WITH CHECK (true);
CREATE POLICY auth_all ON accounts      FOR ALL TO database_authentication USING (true) WITH CHECK (true);
CREATE POLICY auth_all ON verifications FOR ALL TO database_authentication USING (true) WITH CHECK (true);

-- 6. Policies: admin (grants above decide which commands; rows are unrestricted) ---------------
CREATE POLICY admin_all ON users               FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON sessions            FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON accounts            FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_read ON currency_ledger    FOR SELECT TO database_admin USING (true);
CREATE POLICY admin_grant ON currency_ledger   FOR INSERT TO database_admin WITH CHECK (reason LIKE 'admin.%');
CREATE POLICY admin_all ON xp_ledger           FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON player_progress     FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON player_achievements FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON player_counters     FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON player_missions     FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON player_likes        FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON daily_results       FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON coin_table_ratings  FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON matches             FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON match_players       FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON match_events        FOR ALL TO database_admin USING (true) WITH CHECK (true);
CREATE POLICY admin_all ON platform_config     FOR ALL TO database_admin USING (true) WITH CHECK (true);

-- 7. Policies: backend (only inside withSystem) ------------------------------------------------
CREATE POLICY system_all ON users               FOR SELECT TO database_backend USING ((SELECT app.is_system()));
CREATE POLICY system_all ON currency_ledger     FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON xp_ledger           FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON player_progress     FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON player_achievements FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON player_counters     FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON player_missions     FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON player_likes        FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON daily_results       FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON coin_table_ratings  FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON matches             FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON match_players       FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON match_events        FOR ALL TO database_backend USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON platform_config     FOR SELECT TO database_backend USING ((SELECT app.is_system()));

-- 8. Policies: user (player context) ----------------------------------------------------------
CREATE POLICY profile_read ON users FOR SELECT TO database_user USING (true);

CREATE POLICY own_read ON currency_ledger FOR SELECT TO database_user
    USING (user_id = (SELECT app.user_id()));
CREATE POLICY own_read ON xp_ledger FOR SELECT TO database_user
    USING (user_id = (SELECT app.user_id()));

CREATE POLICY public_read ON player_progress FOR SELECT TO database_user USING (true);
CREATE POLICY own_insert ON player_progress FOR INSERT TO database_user
    WITH CHECK (user_id = (SELECT app.user_id()));
CREATE POLICY own_update ON player_progress FOR UPDATE TO database_user
    USING (user_id = (SELECT app.user_id())) WITH CHECK (user_id = (SELECT app.user_id()));

CREATE POLICY public_read ON player_achievements FOR SELECT TO database_user USING (true);

CREATE POLICY own_read ON player_counters FOR SELECT TO database_user
    USING (user_id = (SELECT app.user_id()));
CREATE POLICY own_read ON player_missions FOR SELECT TO database_user
    USING (user_id = (SELECT app.user_id()));

CREATE POLICY mine_read ON player_likes FOR SELECT TO database_user
    USING (from_user_id = (SELECT app.user_id()) OR to_user_id = (SELECT app.user_id()));
CREATE POLICY send_like ON player_likes FOR INSERT TO database_user
    WITH CHECK (from_user_id = (SELECT app.user_id()) AND to_user_id <> from_user_id);

CREATE POLICY own_read ON daily_results FOR SELECT TO database_user
    USING (user_id = (SELECT app.user_id()));
CREATE POLICY own_attempt ON daily_results FOR INSERT TO database_user
    WITH CHECK (user_id = (SELECT app.user_id()) AND NOT solved AND coins = 0);
CREATE POLICY own_attempt_update ON daily_results FOR UPDATE TO database_user
    USING (user_id = (SELECT app.user_id()) AND NOT solved)
    WITH CHECK (user_id = (SELECT app.user_id()) AND NOT solved);

CREATE POLICY own_read ON coin_table_ratings FOR SELECT TO database_user
    USING (user_id = (SELECT app.user_id()));

CREATE POLICY played_read ON matches       FOR SELECT TO database_user USING (app.played_in(id));
CREATE POLICY played_read ON match_players FOR SELECT TO database_user USING (app.played_in(match_id));
CREATE POLICY played_read ON match_events  FOR SELECT TO database_user USING (app.played_in(match_id));

CREATE POLICY public_read ON platform_config FOR SELECT TO database_user USING (true);
