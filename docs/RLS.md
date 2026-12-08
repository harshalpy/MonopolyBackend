# Row-Level Security (RLS) implementation guide

Step-by-step plan for locking down PostgreSQL (Neon) with five database roles and row-level
security. Follow the steps in order; every step lists what to change, where, and how to verify it.

## Why, and what it protects

Only the Backend talks to PostgreSQL; the web and mobile apps never do. RLS is a second line of
defence behind the repositories' own `where user_id = …` filters. It stops:

- a repository query that forgets its user filter from returning or changing other players' rows;
- a SQL injection from reading the whole database;
- a leaked runtime `DATABASE_URL` from exposing password hashes, OAuth tokens, session tokens, or
  letting anyone mint Coins.

It does **not** cover Redis (live rooms, in-progress matches, sessions cache) or the object-storage
bucket (already private, served through `GET /api/v1/avatars/:file`).

> **Today RLS would do nothing.** The API connects as `empiredeal_owner`, which owns every table,
> and table owners skip RLS. The core of this work is moving the running server onto roles that
> don't own anything.

## The five roles

| Role                      | Login  | Used by                                                       | Connection string                       |
| ------------------------- | ------ | ------------------------------------------------------------- | --------------------------------------- |
| `database_owner`          | yes    | Migrations and backfills only. Never the running server.      | `DATABASE_URL_UNPOOLED` (migration env) |
| `database_backend`        | yes    | The API server's game pool ("system" work).                   | `DATABASE_URL`                          |
| `database_authentication` | yes    | Better Auth's pool. Sign-in tables only.                      | `AUTH_DATABASE_URL`                     |
| `database_user`           | **no** | A signed-in player's request. `database_backend` switches in. | none                                    |
| `database_admin`          | yes    | Admin API routes (backend switches in) and your own SQL work. | `ADMIN_DATABASE_URL` (your laptop only) |

Membership: `database_backend` may `SET ROLE` to `database_user` and `database_admin`, but does not
inherit their privileges (`WITH INHERIT FALSE, SET TRUE`, PostgreSQL 16+; Neon and the local Docker
image are newer).

Nobody except `database_owner` skips RLS, and `database_owner` only does so because it owns the
tables (migrations and backfills need that). No role gets `BYPASSRLS` or `SUPERUSER`.

### The golden rules

1. **No context, no rows.** A query that isn't inside `withUser`, `withSystem`, or `withAdmin`
   sees zero rows and every write is rejected.
2. **Anything that decides an amount of Coins or XP runs as system.** The player context can never
   insert into `currency_ledger` or `xp_ledger`, set mission rewards, or mark a Daily Deal solved.
3. **Ledgers are append-only for every role.** No `UPDATE` or `DELETE` grant exists on
   `currency_ledger` or `xp_ledger`; corrections are new rows with a negative `delta`.
4. **Secrets stay with** `database_authentication`**.** No other role can read `accounts.password`,
   OAuth tokens, `sessions.token`, or `verifications`.

## Access matrix

`R` read, `I` insert, `U` update, `D` delete. "own" means `user_id = app.user_id()`.
"played" means the player has a seat in that match (`app.played_in(match_id)`).

| Table                 | `database_user` (player)                      | `database_backend` (system) | `database_admin`                  | `database_authentication` |
| --------------------- | --------------------------------------------- | --------------------------- | --------------------------------- | ------------------------- |
| `users`               | R `id, name, image` (anyone)                  | R `id, name, image`         | R all, U `name, image`, D         | R I U D                   |
| `sessions`            | –                                             | –                           | R (no `token`), D                 | R I U D                   |
| `accounts`            | –                                             | –                           | R `id, user_id, provider_id, …at` | R I U D                   |
| `verifications`       | –                                             | –                           | –                                 | R I U D                   |
| `currency_ledger`     | R own                                         | R I                         | R, I (`reason` must be `admin.*`) | –                         |
| `xp_ledger`           | R own                                         | R I                         | R                                 | –                         |
| `player_progress`     | R anyone; I/U own, `pinned` only              | R I U                       | R U                               | –                         |
| `player_achievements` | R anyone                                      | R I                         | R                                 | –                         |
| `player_counters`     | R own                                         | R I U                       | R                                 | –                         |
| `player_missions`     | R own                                         | R I U                       | R                                 | –                         |
| `player_likes`        | R sent or received; I as sender, not to self  | R                           | R D                               | –                         |
| `daily_results`       | R own; I/U own, `attempts` only, never solved | R I U                       | R                                 | –                         |
| `coin_table_ratings`  | R own                                         | R I                         | R                                 | –                         |
| `matches`             | R played                                      | R I                         | R                                 | –                         |
| `match_players`       | R played                                      | R I                         | R                                 | –                         |
| `match_events`        | R played                                      | R I                         | R                                 | –                         |
| `platform_config`     | R                                             | R                           | R I U                             | –                         |
| `drizzle.*`           | –                                             | –                           | –                                 | –                         |

Profile data (level, trophies, pinned medals, achievements) is public because profiles and lobby
seats show it. Change the `player_progress` and `player_achievements` player policies to "own" if
that should be private.

## As built: differences from the steps below

Steps 2–10 are implemented. Where the code differs from the snippets below, the code wins:

- **Bootstrap URL.** `db:roles` and `db:owner` (`scripts/db-roles.ts`, `scripts/db-owner.ts`) read
  `DATABASE_BOOTSTRAP_URL` first (the role that created the database: `app_user` locally,
  `empiredeal_owner` on Neon), then fall back to `DATABASE_URL_UNPOOLED`. After step 3
  `DATABASE_URL_UNPOOLED` is `database_owner`, which can't create roles, so re-running needs the
  bootstrap role. Both scripts print the user and host they connect to, never the password.
- **Re-running** `db:roles` **on Neon.** An existing role is altered with only `LOGIN PASSWORD …` plus
  whichever of `NOSUPERUSER`/`NOBYPASSRLS`/`NOCREATEDB`/`NOCREATEROLE` it actually needs, since a
  non-superuser may not even restate `NOSUPERUSER`. The script stops if any `database_*` role can
  become `neon_superuser`.
- **Step 3 order.** The grants come before the ownership changes, because a non-superuser may only
  give a table to a role that can create in its schema: `GRANT CREATE ON DATABASE` (via
  `current_database()`), then `GRANT USAGE, CREATE ON SCHEMA public TO database_owner WITH GRANT OPTION` (so `0029` can grant schema usage to the other roles), then the `drizzle` schema (if it
  exists yet), tables, and any remaining sequences. It skips anything already owned, so it re-runs.
- **Player-context writes list their columns.** Drizzle inserts every column (as `default`), and
  PostgreSQL checks column `INSERT` grants for each listed column, so `setPins`, `like`, and
  `startAttempt` use the `sql` tag with only the granted columns. The grants stay as below.
- **Profiles read as viewer or system.** `progress.overview`, `progress.player`, and
  `stats.forPlayer` take a `viewerId`: the player's own data runs in `withUser`, anyone else's
  (and the public `GET /players/:id`) in `withSystem` via `withReader` in `src/db/context.ts`.
  `matches.events` takes the caller's id so it runs in `withUser`.
- `users.image` **(avatar upload) is written on Better Auth's pool** (`players.repository.ts` is
  built with the `AUTH_DATABASE_URL` handle). `database_authentication` already has full access to
  `users`, so `database_backend` keeps no write on `users` at all.
- `users.email_verified` **needs no grant.** The API reads it from Better Auth's session
  (`getSession` on the auth pool); no game query selects it.
- **Better Auth** `databaseHooks` only reshape user rows and report ended sessions; they touch no
  game tables.
- **Env.** `AUTH_DATABASE_POOL_MAX` (default 4) sits beside `DATABASE_POOL_MAX` (default 8).
  Production also refuses `ADMIN_DATABASE_URL` on the API host and an `AUTH_DATABASE_URL` equal to
  `DATABASE_URL`. The startup guard fails closed in production if it can't inspect a pool.
- `match_players_match_user_idx` exists only in `0029_enable_rls.sql` (a comment in the
  Drizzle schema says so); a custom migration's snapshot doesn't include schema changes.
- Local Docker, CI, and the Neon flow are in the README ("Database roles and row-level security").

---

## Step 1: Branch and prerequisites

1. Work on a throwaway Neon branch, never `production` first:

```bash
  neon checkout dev-rls --create
  neon env pull            # writes this branch's DATABASE_URL / DATABASE_URL_UNPOOLED into .env
```

2. Start local services for integration tests: `bun run db:up`.
3. Create a git branch: `git switch -c feat/rls`.

## Step 2: Create the roles (`scripts/db-roles.ts`)

Create the roles **with SQL, not the Neon console**. Console-created roles join `neon_superuser`,
and any member can `SET ROLE neon_superuser`, which defeats RLS. SQL-created roles get only what we
grant. Neon requires strong passwords (≥ 60 bits of entropy): use `openssl rand -base64 32`.

Add an idempotent script that runs as the current owner (`DATABASE_URL_UNPOOLED`) and reads the
passwords from env, so the same command works locally and on every Neon branch:

```ts
// scripts/db-roles.ts - `bun run db:roles`
import { Client } from "pg";

const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
const roles = {
    database_owner: process.env.DATABASE_OWNER_PASSWORD,
    database_backend: process.env.DATABASE_BACKEND_PASSWORD,
    database_authentication: process.env.DATABASE_AUTHENTICATION_PASSWORD,
    database_admin: process.env.DATABASE_ADMIN_PASSWORD,
} as const;

const client = new Client({ connectionString: url });
await client.connect();
try {
    for (const [role, password] of Object.entries(roles)) {
        if (!password) throw new Error(`Set ${role.toUpperCase()}_PASSWORD`);
        const { rowCount } = await client.query("select 1 from pg_roles where rolname = $1", [
            role,
        ]);
        const verb = rowCount ? "ALTER" : "CREATE";
        const { rows } = await client.query(
            "select format('%I', $1::text) as r, format('%L', $2::text) as p",
            [role, password]
        );
        await client.query(
            `${verb} ROLE ${rows[0].r} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${rows[0].p}`
        );
    }
    await client.query(`
        DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'database_user') THEN
                CREATE ROLE database_user NOLOGIN NOBYPASSRLS;
            END IF;
        END $$;
        GRANT database_user  TO database_backend WITH INHERIT FALSE, SET TRUE;
        GRANT database_admin TO database_backend WITH INHERIT FALSE, SET TRUE;
        -- lets the current owner hand tables over in step 3
        GRANT database_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
    `);
} finally {
    await client.end();
}
```

Add `"db:roles": "bun scripts/db-roles.ts"` to `package.json` and the four `DATABASE_*_PASSWORD`
names (empty) to `.env.example`. The passwords live in your password manager and the hosting
platform's secret store, never in git.

Verify:

```sql
select rolname, rolcanlogin, rolsuper, rolbypassrls
from pg_roles where rolname like 'database\_%' order by 1;
-- every rolsuper and rolbypassrls must be false
```

## Step 3: Hand ownership to `database_owner`

Run once per branch as the current owner (`empiredeal_owner` on Neon, `app_user` locally). It
moves every table, sequence, and the `drizzle` schema to `database_owner`:

```sql
DO $$
DECLARE r record;
BEGIN
    FOR r IN SELECT schemaname, tablename FROM pg_tables WHERE schemaname IN ('public', 'drizzle') LOOP
        EXECUTE format('ALTER TABLE %I.%I OWNER TO database_owner', r.schemaname, r.tablename);
    END LOOP;
    FOR r IN SELECT sequence_schema, sequence_name FROM information_schema.sequences
             WHERE sequence_schema IN ('public', 'drizzle') LOOP
        EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO database_owner', r.sequence_schema, r.sequence_name);
    END LOOP;
END $$;
ALTER SCHEMA drizzle OWNER TO database_owner;
GRANT USAGE, CREATE ON SCHEMA public TO database_owner;
GRANT CREATE ON DATABASE empiredeal TO database_owner;  -- `app_db` locally
```

From now on `DATABASE_URL_UNPOOLED` (used by `drizzle-kit`) connects as `database_owner`.

If Neon rejects any of this with a permission error, skip the step and treat `empiredeal_owner` as
`database_owner` everywhere below; nothing else changes.

## Step 4: The RLS migration (`0029_enable_rls`)

Generate an empty custom migration and paste the SQL below:

```bash
bun run db:generate --custom --name=enable_rls
```

Policies live in this SQL (not in `pgPolicy` in the Drizzle schema) so the whole security model is
readable in one file. Drizzle's diff ignores them, so `db:generate` stays clean. Don't run
`db:push:local-only` against a database with RLS: it may drop policies it doesn't know about.

```sql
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
```

Notes on the SQL:

- `(SELECT app.user_id())` is wrapped in a sub-select on purpose: PostgreSQL then evaluates it once
  per query instead of once per row.
- Every `user_id` column used in policies is already indexed; `match_players_match_user_idx` covers
  `app.played_in`.
- Foreign-key cascades (deleting a user removes their rows) bypass RLS by design, so account
  deletion keeps working.
- `ON CONFLICT DO UPDATE` needs both the `INSERT` and `UPDATE` grants and policies; that's why
  `player_progress` (pins) and `daily_results` (attempts) have both.

Apply locally, then on the branch:

```bash
bun run db:migrate
bun run db:check
```

## Step 5: Context helpers (`src/db/context.ts`)

Neon's pooled URL runs PgBouncer in transaction mode, so a session-level `SET` would leak into
someone else's request. Everything is transaction-local (`SET LOCAL`, `set_config(…, true)`).

```ts
import { sql } from "drizzle-orm";

import type { Database } from "./client";

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** A signed-in player's request: only their own rows (plus public profile data). */
export function withUser<T>(db: Database, userId: string, fn: (tx: Tx) => Promise<T>) {
    return db.transaction(async (tx) => {
        await tx.execute(sql`set local role database_user`);
        await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
        return fn(tx);
    });
}

/** Server-side work across players: match results, payouts, ratings, leaderboards. */
export function withSystem<T>(db: Database, reason: string, fn: (tx: Tx) => Promise<T>) {
    return db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.ctx', 'system', true)`);
        await tx.execute(sql`select set_config('application_name', ${`system:${reason}`}, true)`);
        return fn(tx);
    });
}

/** Admin API routes; `adminId` lands in `platform_config.updated_by` and logs. */
export function withAdmin<T>(db: Database, adminId: string, fn: (tx: Tx) => Promise<T>) {
    return db.transaction(async (tx) => {
        await tx.execute(sql`set local role database_admin`);
        await tx.execute(sql`select set_config('app.admin_id', ${adminId}, true)`);
        return fn(tx);
    });
}
```

Inside an existing `db.transaction(...)`, replace it with the matching helper instead of nesting.

## Step 6: Wrap every repository call

Each method gets exactly one context. "system" means the method decides Coins/XP or reads across
players; "user" means it only reads the caller's own (or public) data.

| File                                            | Method                                              | Context                        |
| ----------------------------------------------- | --------------------------------------------------- | ------------------------------ |
| `modules/wallet/wallet.repository.ts`           | `balance`, `comebackClaimed`                        | user                           |
|                                                 | `escrow`, `credit`, `claimComeback`, `payout`       | system                         |
| `modules/progress/progress.repository.ts`       | `apply` (match end; uses `progress.apply.ts`)       | system                         |
|                                                 | `overview`, `player`, `likesGiven`                  | user                           |
|                                                 | `setPins`, `like`                                   | user                           |
|                                                 | `missions` (creates slots), `claim`, `reroll`       | system                         |
| `modules/progress/progress.ranks.ts`            | `addTrophies` (runs in `apply`'s transaction)       | system (inherits)              |
| `modules/puzzles/puzzles.repository.ts`         | `get`, `startAttempt`, `solvedDays`                 | user                           |
|                                                 | `recordSolve`, `leaderboard`, `solvers`, `standing` | system                         |
| `modules/rewards/rewards.repository.ts`         | `matchesBetween`, `claimed`                         | user                           |
| `modules/stats/stats.repository.ts`             | `forPlayer` (own profile)                           | user                           |
|                                                 | `forPlayer` (someone else's profile)                | system                         |
| `modules/matches/matches.repository.ts`         | `page`, `find`, `events`                            | user                           |
| `modules/coin-tables/coin-tables.repository.ts` | `ratings`, `rate`                                   | system                         |
| `modules/game/game.repositories.ts`             | `saveFinished`                                      | system                         |
| `modules/config/config.repository.ts`           | `loadGlobal`                                        | system                         |
|                                                 | `writeGlobal` (migration seeds / ops tooling)       | admin                          |
| `modules/auth/auth.ts`                          | Better Auth adapter                                 | `database_authentication` pool |
| `routes/health.ts`                              | `select 1` ping                                     | none needed                    |

While wrapping:

- `matches.find` and `matches.events` already check the player; RLS now enforces it too, so
  `events` returns nothing for a match the caller didn't play.
- `progress.like` already takes `pg_advisory_xact_lock`; keep it inside `withUser`.
- If a "user" method turns out to write Coins, XP, counters, or another player's rows, move it to
  system rather than widening `database_user`'s grants.
- Repositories should take `db` and call the helper themselves, so services never see raw `db`.

## Step 7: Two pools and env changes

`src/config/env.ts`:

- add `AUTH_DATABASE_URL` (required) and optional `ADMIN_DATABASE_URL` (tools only, never read by
  the server);
- `DATABASE_URL` now means `database_backend`;
- document `DATABASE_URL_UNPOOLED` as `database_owner`, used only by `drizzle-kit` and
  `db:roles`. Don't set it on the production API host.

`src/server.ts`: create two handles with `createDatabase` (pool sizes: game ~8, auth ~4) and pass
the auth one to `createAuth`. Close both on shutdown and ping both in the readiness check.

`.env.example`:

```bash
# PostgreSQL roles (see docs/RLS.md)
DATABASE_URL=postgresql://database_backend:replace_me@localhost:5432/app_db
AUTH_DATABASE_URL=postgresql://database_authentication:replace_me@localhost:5432/app_db
DATABASE_URL_UNPOOLED=postgresql://database_owner:replace_me@localhost:5432/app_db
# ADMIN_DATABASE_URL=postgresql://database_admin:replace_me@localhost:5432/app_db
DATABASE_OWNER_PASSWORD=
DATABASE_BACKEND_PASSWORD=
DATABASE_AUTHENTICATION_PASSWORD=
DATABASE_ADMIN_PASSWORD=
```

On Neon the pooled URL for each role is the same `-pooler` host with that role's user and password.

## Step 8: Startup guard

At boot (in `server.ts`, before listening), check both pools and refuse to start in production if
either connects as a privileged role:

```sql
select r.rolname,
       r.rolsuper,
       r.rolbypassrls,
       exists (select 1 from pg_tables where tableowner = current_user) as owns_tables,
       exists (select 1 from pg_roles s
               where s.rolname = 'neon_superuser' and pg_has_role(current_user, s.oid, 'MEMBER'))
           as neon_superuser
from pg_roles r where r.rolname = current_user;
```

Any `true` → log the role name (never the URL) and exit with a non-zero code. In development, log
a warning instead so a fresh checkout still runs.

## Step 9: Local Docker and integration tests

- Run `bun run db:roles`, step 3's SQL, and `bun run db:migrate` against the Docker database
  (`app_user` is the local superuser that creates everything).
- `tests/helpers.ts`: the app under test connects as `database_backend` / `database_authentication`;
  test setup and cleanup (truncates, seeding) use the owner URL. Otherwise the existing integration
  tests run as a superuser and can't catch a missing wrapper.
- New `tests/integration/rls.test.ts`, run as the real roles:
    1. `database_backend` with no context: `select` from every game table returns 0 rows; every
       insert fails.
    2. Player A (`withUser`) can't read B's ledgers, counters, missions, daily results, ratings, or a
       match A didn't play; `match_events` for that match returns 0 rows.
    3. Player context can't insert into `currency_ledger` / `xp_ledger`, can't set
       `daily_results.solved`, can't like themselves, can't update `player_progress.xp`.
    4. No role can `UPDATE` or `DELETE` a ledger row.
    5. `database_backend` and `database_user` get `permission denied` on `users.email`, `accounts`,
       `sessions`, `verifications`.
    6. `database_authentication` gets `permission denied` on every game table.
    7. `withSystem` can save a full finished match, pay a payout, and read the Daily leaderboard.
    8. `withAdmin` can update `platform_config`; an admin ledger insert without an `admin.` reason
       fails.
    9. The startup guard rejects the owner URL with `NODE_ENV=production`.
- Then the full suite: `bun run check`, `bun run test:integration`, `bun run build`.

## Step 10: Docs and guardrails

- `README.md` (Neon section): the roles table, the env vars, and the `db:roles` → migrate flow.
- `.cursor/rules/security.mdc`: "Never query PostgreSQL outside `withUser`, `withSystem`, or
  `withAdmin`. Anything that decides Coins or XP runs in `withSystem`."
- Optional ESLint `no-restricted-syntax` rule flagging `db.select/insert/update/delete/transaction`
  outside `src/db/`.
- Optional `admin_audit` table (`id, admin_id, action, target, payload, at`): `database_admin` gets
  `INSERT` + `SELECT` only, so admin actions can't be erased.

## Step 11: Roll out on Neon

1. `dev-rls` **branch:** `bun run db:roles` → step 3 SQL → `bun run db:migrate`. Point a local
   server at the branch's `database_backend` / `database_authentication` URLs and smoke-test:
   sign up, Google sign-in, password reset, play a match to the end, check history and replay,
   Daily Deal solve + leaderboard, missions claim, coin table entry and payout, likes, pins,
   avatar upload, admin config edit.
2. **Production:** take a restore point (Neon keeps history; note the timestamp), then run
   `db:roles`, step 3, and `db:migrate` on `production`. Nothing changes for the live server yet:
   it still connects as the owner, which is exempt from RLS.
3. Deploy the release with the new code and set `DATABASE_URL` → `database_backend` and
   `AUTH_DATABASE_URL` → `database_authentication` in the host's secret store. Remove
   `DATABASE_URL_UNPOOLED` from the API host.
4. Watch logs for `permission denied` / `new row violates row-level security policy` for the first
   hours; each one is a call site in the wrong context (fix the call site, not the policy).

**Rollback:** redeploy the previous release with the old owner `DATABASE_URL`. The migration only
adds roles, grants, and policies, and the owner ignores them, so no schema rollback is needed.

## Final checklist

- [ ] Five roles exist; none has `SUPERUSER`, `BYPASSRLS`, or `neon_superuser` membership
    ```
    (except the owner, if you kept `empiredeal_owner`).
    ```
- [ ] All tables and sequences in `public` and `drizzle` are owned by `database_owner`.
- [ ] `0029_enable_rls` applied; `select relname from pg_class where relrowsecurity` lists all 17
    ```
    tables.
    ```
- [ ] Every repository method runs inside exactly one of `withUser` / `withSystem` / `withAdmin`.
- [ ] Better Auth uses `AUTH_DATABASE_URL`; the API uses `DATABASE_URL` (backend role).
- [ ] Startup guard refuses privileged roles in production.
- [ ] `rls.test.ts` passes, along with `bun run check`, `bun run test:integration`, `bun run build`.
- [ ] Production API host has no owner credentials.
- [ ] README, `.env.example`, and `security.mdc` updated.
