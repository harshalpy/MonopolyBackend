# Contributing

Thanks for helping improve Deal Empire.

## Setup

1. Install **Bun ≥ 1.4.3** (see `package.json` `packageManager`).
2. Copy `.env.example` to `.env` and fill placeholders (local Docker Postgres/Redis is fine).
3. `bun install`
4. `bun run db:up && bun run db:roles && bun run db:owner && bun run db:migrate`
5. `bun run dev` (HTTP `:6060`, WebSocket `:6061`)

For unit tests, use a committed or local `.env.test` with **localhost-only** URLs (see
`tests/local-only.ts`).

## Checks

```bash
bun run check                 # format, lint, knip, types, unit tests
bun run test:integration      # needs local Postgres + Redis + migrated roles
```

Use [Conventional Commits](https://www.conventionalcommits.org/).

## Scope

- Never connect tests or scripts to non-localhost databases from this tree.
- Do not commit `.env`, TLS keys, or production credentials.
- Schema changes: `db:generate` → review SQL → `db:migrate` → commit migrations with the code.
- Respect [`NOTICE`](NOTICE): independent game, not affiliated with Hasbro / Monopoly Deal.

## Pull requests

- Describe what changed and why.
- Include migration + RLS notes when touching `src/db/`.
- Keep diffs focused.
