# Backend

Express 5 + TypeScript API on the **Bun** runtime, with PostgreSQL (**Drizzle ORM**) and **Redis**
(Bun's built-in client). It currently exposes one endpoint, `GET /health`, which reports the
status of the process, the database, and Redis.

## API

`GET /health`

| Situation                     | Status | Body                                                    |
| ----------------------------- | ------ | ------------------------------------------------------- |
| PostgreSQL and Redis answer   | 200    | `{"status":"ok","database":"ok","redis":"ok"}`          |
| Either one is down            | 503    | `{"status":"degraded","database":"ok","redis":"error"}` |
| Graceful shutdown in progress | 503    | `{"status":"shutting_down",…}`                          |

Each dependency is pinged in parallel with a 2-second timeout. Failure details are logged, never
returned. Any other route returns `404` with the standard error body:
`{"error":{"code":"NOT_FOUND","message":"…","requestId":"…"}}`. Every response carries `X-Request-Id`.

## Architecture

```text
request → pino-http (request ID, redacted logs) → helmet → CORS allowlist → /health → 404 → error handler
```

- `src/app.ts` builds the app from injected dependencies (`checkDatabase`, `checkRedis`), so tests
  run it with Supertest and fakes; it never opens a port.
- `src/server.ts` validates config, creates the PostgreSQL pool and Redis client, listens, and
  shuts down gracefully: stop accepting requests, drain keep-alive sockets, close the pool and Redis.

## Prerequisites

| Tool    | Version                 | Notes                                           |
| ------- | ----------------------- | ----------------------------------------------- |
| Bun     | ≥ 1.4.3                 | Runtime, package manager, test runner           |
| Node.js | 24 LTS (`.nvmrc`)       | Used by `drizzle-kit` and editor tooling        |
| Docker  | Engine 29+ with Compose | Local PostgreSQL 18.6 and Redis 8.10 containers |

## Local ports

Shared across the three repositories:

| Service                                                    | Port | URL                                            |
| ---------------------------------------------------------- | ---- | ---------------------------------------------- |
| Backend API (`Backend`)                                    | 6060 | [http://127.0.0.1:6060](http://127.0.0.1:6060) |
| Frontend (`Frontend`)                                      | 8000 | [http://localhost:8000](http://localhost:8000) |
| Expo / Metro dev server (`Application`, Android, iOS, web) | 8081 | [http://localhost:8081](http://localhost:8081) |
| PostgreSQL (local container)                               | 5432 | 127.0.0.1 only                                 |
| Redis (local container)                                    | 6379 | 127.0.0.1 only                                 |
| Frontend Playwright test server                            | 3100 | started by the Frontend's `test:e2e` script    |

## Setup

```bash
bun install
cp .env.example .env      # then replace every "replace_me…" with strong local passwords
bun run db:up             # starts PostgreSQL and Redis on 127.0.0.1 and waits until healthy
bun run db:migrate        # applies committed migrations
bun run dev               # http://127.0.0.1:6060, pretty logs, restarts on change
curl http://127.0.0.1:6060/health
```

## Environment

Validated by Zod in `src/config/env.ts`. The process exits listing the offending variable
**names** (never their values) if anything is missing or invalid.

| Variable              | Required | Default              | Purpose                                                      |
| --------------------- | -------- | -------------------- | ------------------------------------------------------------ |
| `DATABASE_URL`        | yes      |                      | `postgresql://user:password@host:5432/db`                    |
| `REDIS_URL`           | yes      |                      | `redis://:password@host:6379` (`rediss://` for TLS)          |
| `CORS_ORIGINS`        | yes      |                      | Comma-separated exact origins, e.g. `http://localhost:8000`  |
| `NODE_ENV`            |          | `development`        | `development`, `test`, or `production`                       |
| `HOST` / `PORT`       |          | `127.0.0.1` / `6060` | Use `HOST=0.0.0.0` for physical-device testing or containers |
| `LOG_LEVEL`           |          | `info`               | `fatal` … `trace`, or `silent`                               |
| `DATABASE_POOL_MAX`   |          | `10`                 | Max pool connections                                         |
| `DATABASE_SSL`        |          | `false`              | `true` for managed databases (certificates always verified)  |
| `SHUTDOWN_TIMEOUT_MS` |          | `10000`              | Forced exit if graceful shutdown stalls                      |

`POSTGRES_*` and `REDIS_PASSWORD` / `REDIS_PORT` configure only the local Compose containers;
keep them in sync with the URLs. Use least-privilege credentials outside local development.

## Commands

| Command                                   | What it does                                                  |
| ----------------------------------------- | ------------------------------------------------------------- |
| `bun run dev`                             | Watch mode with pretty logs                                   |
| `bun run build` / `bun run start`         | Bundle to `dist/` (source maps) / run the bundle              |
| `bun run check`                           | Format check, lint, unused code (Knip), typecheck, unit tests |
| `bun run lint` / `bun run lint:fix`       | ESLint (type-aware, maintainability limits, comment style)    |
| `bun run lint:unused`                     | Knip: unused files, exports, dependencies                     |
| `bun run typecheck`                       | `tsc --noEmit`                                                |
| `bun run test` / `bun run test:watch`     | Unit tests (`tests/unit`, no external services)               |
| `bun run test:integration`                | Integration tests against real PostgreSQL and Redis           |
| `bun run format` / `bun run format:check` | Prettier write / verify                                       |

## Database, Redis, and migrations

| Command                                  | What it does                                                  |
| ---------------------------------------- | ------------------------------------------------------------- |
| `bun run db:up` / `bun run db:down`      | Start / stop PostgreSQL and Redis (PostgreSQL data is kept)   |
| `bun run db:generate --name=<verb_noun>` | Generate SQL from schema changes into `src/db/migrations/`    |
| `bun run db:migrate`                     | Apply pending migrations                                      |
| `bun run db:check`                       | Verify migration files are consistent                         |
| `bun run db:studio`                      | Local Drizzle Studio for inspection                           |
| `bun run db:push:local-only`             | **Local experiments only.** Pushes schema without a migration |

Workflow: edit `src/db/schema/` → `db:generate` → **review the SQL** → `db:migrate` locally →
`test:integration` → commit schema + SQL + `meta/` together. `0000_baseline` is an intentional
no-op that anchors the journal; no application tables exist yet. Redis runs without persistence.

**Production migrations** run explicitly from a reviewed release, never from pull-request CI,
after a verified backup, with a written roll-forward or restore plan. Destructive changes are
split across releases (add → backfill → switch → drop). `docker compose down -v` deletes local
data irreversibly; do it only deliberately.

## Debugging

With the recommended extensions (`.vscode/extensions.json`), use **Run and Debug**:
**Backend: debug server** (Bun debugger on `src/server.ts`) and **Backend: debug current test file**.
Search logs for a response's `X-Request-Id` to trace a request.

## Directory structure

```text
src/
├── app.ts / server.ts      app factory / process entry and shutdown
├── config/env.ts           Zod-validated configuration
├── db/                     client.ts, schema/, migrations/ (generated)
├── redis/client.ts         Redis client with ping and close
├── lib/                    errors, logger (redaction), withTimeout
├── middleware/             request logger, 404 and error handling
└── routes/health.ts        GET /health
tests/  unit/ · integration/ · helpers.ts
```

## AI agent rules and skills

- `AGENTS.md` and `.cursor/rules/*.mdc`: core, security, TypeScript, code quality, comments,
  testing, Express architecture, API contracts, migrations, docs.
- `.agents/skills/` (pinned in `skills-lock.json`, reviewed before install):
  `supabase-postgres-best-practices` (supabase/agent-skills), plus `test-driven-development`,
  `systematic-debugging`, `verification-before-completion` (obra/superpowers).
- Restore after cloning: `bunx skills experimental_install`. Update: `bunx skills update -p`.

## Security practices

Secrets live only in `.env` (gitignored). Logs never include bodies, query strings, credential
headers, or connection strings. Health responses expose only `ok`/`error`. Both containers bind to
127.0.0.1, and Redis requires a password locally. Helmet and an exact-origin CORS allowlist are on.

## Quality gates

Husky's pre-commit hook blocks `.env` files and private keys, then runs lint-staged; commitlint (Conventional Commits) on the message, and typecheck +
unit tests on push. CI runs every check and the build, then migrations and integration tests
against disposable PostgreSQL and Redis services, with SHA-pinned actions and read-only permissions.
Dependabot opens grouped weekly updates.

## Troubleshooting

| Symptom                                                 | Fix                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------- |
| `Invalid environment configuration` on start            | Fix the listed variables in `.env`                            |
| `/health` reports `database: error`                     | `bun run db:up`; check `DATABASE_URL` credentials             |
| `/health` reports `redis: error`                        | `bun run db:up`; check `REDIS_URL` matches `REDIS_PASSWORD`   |
| Compose says `Set POSTGRES_PASSWORD` / `REDIS_PASSWORD` | Copy `.env.example` to `.env` and set them                    |
| Port 6060, 5432, or 6379 in use                         | Change `PORT` / `POSTGRES_PORT` / `REDIS_PORT` (and the URLs) |
| Browser CORS error                                      | Add the exact origin (scheme + host + port) to `CORS_ORIGINS` |
