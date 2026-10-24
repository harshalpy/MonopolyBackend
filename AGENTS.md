# Agent instructions

Express 5 + TypeScript API on the Bun runtime with PostgreSQL (Drizzle ORM) and Redis.
It exposes `GET /health`, player accounts under `/api/v1/auth`, and game HTTP under `/api/v1`
(see the README intro for every area) plus a WebSocket gateway.

Detailed, file-scoped rules live in [`.cursor/rules/`](.cursor/rules/). Read the relevant
rule before changing code. The most important ones:

- `core.mdc`: layout and definition of done (`modules/*/router/*.ts` → `routes/v1.ts`)
- `express-architecture.mdc`: DI, thin handlers, mount prefix
- `security.mdc`: secrets, logging, validation
- `api-contracts.mdc`: health contract, error format, versioning
- `database-migrations.mdc`: schema change workflow
- `platform-config.mdc`: tunable values in `platform_config`; shipped vs M2 endpoints
- `layering.mdc`: router → service → repository, enforced by ESLint `no-restricted-imports`

## Commands

```bash
bun run check              # format, lint, unused code, typecheck, unit tests (must pass)
bun run test:integration   # needs `bun run db:up` (PostgreSQL, Redis)
bun run dev                # http://127.0.0.1:6060
```

Never commit secrets, edit applied migrations, or weaken lint/TypeScript settings to pass checks.
PostgreSQL runs with row-level security ([`docs/RLS.md`](docs/RLS.md), "As built" first): every query goes through `withUser`,
`withSystem`, or `withAdmin` in `src/db/context.ts`. `.env` may point at Neon production: never run
`db:roles`, `db:owner`, or `db:migrate` against it without explicit approval.

## Sibling repos

Deal Empire is three sibling repos (Backend, Frontend, Application), not a monorepo; the card
catalogue is `docs/CARDS.md`; rules are in `src/engine/` and the README "Rules engine" section.
Local ports: Backend API 6060, WebSocket 6061, Frontend 8000, Expo Metro 8081, PostgreSQL 5432,
Redis 6379.

The Backend README "API" section is the HTTP contract and `Backend/src/realtime/protocol.ts` the
WebSocket one. When an endpoint or message changes, update the Backend README first, then mirror
the shapes in Frontend `src/lib/api/` + `src/schemas/` and Application `src/schemas/` + `src/services/`.
