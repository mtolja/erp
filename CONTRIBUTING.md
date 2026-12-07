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

## Code style: readable, maintainable, easy to troubleshoot

This is a standing rule for the project. A new developer, or someone on call at month-end, must be able to read a module and understand what it does and why, without a guided tour.

**Naming and structure**
- Names say what a thing is in business terms: `assignReceivingBankAccount`, not `updateCbaRef`. Use the spec's words (invoice run, storno, gross-up claim, KPD) consistently.
- One module per business area, one file per responsibility. A file over ~300 lines or a function over ~50 lines is a signal to split.
- Plain code first. No metaprogramming, deep inheritance or generic frameworks-within-the-framework. A little repetition is better than an abstraction nobody can follow.
- Keep business rules in `packages/domain` as plain functions with plain inputs and outputs. Controllers parse input and call services; services load data, call domain functions and save results.

**Comments**
- Explain *why*, not *what*: the legal rule, the spec section (`spec §4.4`), the gap-review finding (`C5`), or the incident a guard prevents.
- Mark assumptions that still need confirming with `[Assumption]` so they are easy to find.

**Errors**
- Throw the typed errors in `apps/api/src/common/errors.ts` with a stable `code` and a message a finance user can act on ("Customer ACME has no receiving bank account; set one in the customer's settings").
- Never swallow an error. If a user only sees a short code, log the full reason.

**Logging and troubleshooting**
- Logs are structured JSON (pino). Every request has a correlation ID; it is returned in the `x-correlation-id` response header and in error bodies, and is written on audit events, so one ID finds the request, its log lines and its audit trail.
- Log business events with identifiers (`invoiceId`, `customerId`, `runId`), never secrets, passwords, tokens or full personal data.
- Background jobs log their start, outcome and the record they worked on.

**Documentation**
- Each module has a short page in `docs/modules/` covering: what it does, its main tables, its rules with spec references, and a **runbook** (common problems, how to diagnose them, and the safe fix).
- Database changes explain themselves in comments at the top of the migration.
