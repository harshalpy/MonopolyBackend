# Agent instructions

Express 5 + TypeScript API on the Bun runtime with PostgreSQL (Drizzle ORM) and Redis.
Today it exposes one endpoint: `GET /health`.

Detailed, file-scoped rules live in [`.cursor/rules/`](.cursor/rules/). Read the relevant
rule before changing code. The most important ones:

- `core.mdc`: layout and definition of done
- `security.mdc`: secrets, logging, validation
- `api-contracts.mdc`: health contract, error format, versioning
- `database-migrations.mdc`: schema change workflow

## Commands

```bash
bun run check              # format, lint, unused code, typecheck, unit tests (must pass)
bun run test:integration   # needs `bun run db:up` (PostgreSQL + Redis)
bun run dev                # http://127.0.0.1:6060
```

Never commit secrets, edit applied migrations, or weaken lint/TypeScript settings to pass checks.
