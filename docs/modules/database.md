# Database foundation: migrations, tenancy, audit trail, approvals

Code: `apps/api/migrations/`, `apps/api/src/infra/db/`, `apps/api/src/audit/`, `apps/api/src/approvals/`.

## What it does

- **Migrations** are numbered SQL files (`0001_foundation.sql`, …) applied in order by `node dist/migrate.js`. Each file runs in one transaction. The runner records a SHA-256 of each applied file in `schema_migration` and stops if an applied file was edited later. Never edit an applied migration; add a new one.
- **Two database roles.** The schema owner runs migrations (`MIGRATION_DATABASE_URL`). The application connects as `erp_app` (`DATABASE_URL`), which owns nothing, so row-level security always applies to it.
- **Tenant isolation.** Every business table has `tenant_id` and a policy `tenant_id = app_tenant_id()`. `Database.withTenant()` opens a transaction and sets `app.tenant_id` and `app.user_id` for it. Outside `withTenant`, the application sees no rows at all.
- **One transaction per request.** The API wraps each signed-in request in `withTenant()`. A failure rolls back everything the request did, including its audit entries. Services read the current transaction with `ctx()`.
- **Audit trail** (`audit_event`). Append-only: triggers refuse UPDATE, DELETE and TRUNCATE. Each event stores the hash of the previous event of the same tenant, so editing or removing any old event breaks the chain from that point. The chain is built by a trigger (`audit_event_chain`) that locks `audit_chain_head`, so concurrent writes cannot fork it.
- **Maker-checker** (`approval_request`). A high-impact change is saved as a proposal with old and new values. It is applied only when a different user, holding one of the approver roles for that kind of change, approves it. The database itself refuses self-approval and any edit to a decided request, and allows one pending request per record.

## Main tables

| Table | Purpose |
|---|---|
| `tenant`, `legal_entity` | Issuing company and its legal data |
| `app_user`, `role`, `entra_group_role`, `user_role` | Users and how they get roles (see `auth.md`) |
| `audit_event`, `audit_chain_head` | Tamper-evident history |
| `approval_request` | Proposed changes waiting for a second person |
| `schema_migration` | Applied migrations and their checksums |

## Runbook

**Check the audit chain.** As any signed-in user with access, or in SQL as the owner:
```sql
SELECT audit_verify_chain('<tenant uuid>');  -- NULL = intact, otherwise the first broken seq
```
A non-NULL result means history was changed outside the application. Treat it as a security incident: keep a copy of the database, compare with the last backup to find what changed, and do not "repair" the chain.

**"permission denied" or "append-only" errors from the API (HTTP 403, code `forbidden`).** A guard in the database refused the change: usually code tried to edit an audit event, a decided approval, or (later) a finalized invoice. The message names the table. This is working as designed; fix the calling code.

**"new row violates row-level security policy".** Code tried to write a row for a different tenant than the request's. Check where `tenant_id` comes from: it must be `ctx().tenantId`, never request input.

**A query returns nothing although the data exists.** It probably ran outside `withTenant()` (for example in a script). Wrap it in `database.withTenant(tenantId, actor, ...)`.

**Migration refused: "was changed after it was applied".** Someone edited an applied file. Restore the file from git history and put the change in a new migration.

**Migration failed halfway.** Each file is one transaction, so nothing from the failed file was kept. Fix the file (it was never applied) and run again.

**Approval stuck as pending.** List it with `GET /api/approvals?status=pending`. The requester can cancel it (`POST /api/approvals/:id/cancel`); an approver can reject it with a note.

**Finding everything about one request.** Take the `correlationId` from the error body or the `x-correlation-id` response header, then search the logs for it and run:
```sql
SELECT seq, occurred_at, action, entity_type, entity_id FROM audit_event WHERE correlation_id = '<id>' ORDER BY seq;
```
