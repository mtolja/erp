# Development

Requirements: Node.js 22.12+, pnpm 10, PostgreSQL 16, Redis 7 (installed natively; the project does not use containers for deployment).

```sh
pnpm install
pnpm build          # domain package first, then api and web
pnpm test           # unit tests
pnpm test:integration   # needs TEST_DATABASE_URL pointing at an empty test database
pnpm dev:api        # http://localhost:3000/health
pnpm dev:web        # http://localhost:5173
```

Rules that every change follows:

- Amounts are `Money`/`Decimal` from `@erp/domain`, never JavaScript numbers; JSON carries them as strings.
- Business rules live in `packages/domain` (no I/O), so they can be unit-tested and reused by the UI.
- Database changes are new forward-only SQL files in `apps/api/migrations`.
- No secrets in the repository. Local values go in `apps/api/.env` (ignored by git).
