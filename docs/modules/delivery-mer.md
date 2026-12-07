# Delivery: outbox worker and MER

Code: `apps/api/src/delivery/` (`outbox/` worker and service, `delivery.router.ts`, `mer/` client, status rules and service), entry point `apps/api/src/worker.ts`, web `apps/web/src/pages/delivery/MerPage.tsx`. Migration `0011_delivery.sql`. Spec §5.2; architecture "MER outbound".

## How an invoice gets to MER

1. **Issue.** Finalization writes an `invoice.issued` outbox row in the same transaction as the invoice (PR 10).
2. **Route.** The worker reads the customer's delivery route. For `mer` it creates a `mer_document` (state `queued`) and a `mer.send` job; `email` and `post` get `email.send` and `post.print` jobs (handled by the email and print module, `docs/modules/delivery-email-post.md`).
3. **Send** (`mer.send`):
   - Pre-checks run first (`docs/modules/e-invoice.md`). If they fail, the state becomes **blocked** with the problems listed, and MER is not called.
   - Otherwise the stored UBL is taken (generated once, with the PDF inside). The state is set to **sending** and committed, then the XML goes to MER.
   - MER accepts: the state becomes **sent**, with the ElectronicId kept and a status check scheduled.
   - MER refuses (4xx): the state becomes **failed** with MER's message. There is no automatic retry.
   - MER unreachable (timeout, 5xx, 429): the job is retried later and the state stays **sending**.
4. **Status** (`mer.status`): checks MER's outbox status and the sender fiscalization for the ElectronicId. Checks run after 2, 5, 15, 30 and 60 minutes, then every 3 hours for two weeks. They end with:
   - **delivered** (status 40), once fiscalization is no longer waiting;
   - **ereporting** (status 70: MER could not deliver electronically, so the buyer needs a PDF or paper copy);
   - **failed** (status 50, or unsuccessful fiscalization).
5. **Reconcile** (`mer.reconcile`, hourly, plus "Compare with MER" on the screen): compares MER's outbox for the last 3 days with ours. It:
   - adopts ElectronicIds of sends we never recorded;
   - lists documents MER has that the ERP did not send (for example, sent in the MER portal);
   - lists documents we think MER has but MER does not show.

## Never the same number twice

MER and the Tax Administration accept one send per number per calendar year. Four rules protect that:
- The state **sending** is committed *before* the call. A crash leaves a trace.
- Before sending again after such a crash, the worker searches MER's outbox for the invoice number (from 15 minutes before the first attempt). If the number is found, the worker adopts it instead of sending.
- A document with an ElectronicId is never sent again. **Send again** exists only for a refused send without an ElectronicId, and needs a reason. An accepted document is corrected with a storno or credit note (PR 15).
- The mock MER refuses a duplicate number per year, so tests prove it.

## The worker

- One systemd unit, `erp-worker` (`node dist/worker.js`; in development `pnpm --filter @erp/api worker:dev`). It is the same code as the API, without HTTP.
- The worker takes one due job at a time with `FOR UPDATE SKIP LOCKED` and a 5-minute lease, so several workers can run.
- Failures are retried after 30 s, then 1, 2, 4 ... minutes, at most an hour apart. After 12 attempts, or immediately for problems that can't heal, the job is **parked** (`dead_at`). Parked jobs show on the MER screen with **Run again** (billing admin or owner).
- Handlers call providers outside database transactions and commit each step right after. Every MER call is written to `provider_call`: operation, HTTP status, duration, response, and error. Credentials are never logged. The XML is referenced by its hash.

## Configuration (server environment only, never the repository)

| Variable | Meaning |
|---|---|
| `MER_MODE` | `mock` (default; local simulation, refused in production), `demo` (demo.moj-eracun.hr) or `live` |
| `MER_USERNAME`, `MER_PASSWORD`, `MER_COMPANY_ID` (our OIB), `MER_COMPANY_BU` (optional), `MER_SOFTWARE_ID` (issued by MER) | Required for demo and live |
| `MER_TIMEOUT_MS` | Default 30000 |
| `WORKER_POLL_MS` | How often the worker looks for due jobs; default 2000 |

In mock mode, the API and the worker each simulate MER in memory. The MER screen shows a banner, and nothing leaves the server.

## Troubleshooting

| What you see | What to do |
|---|---|
| **blocked** | Read the problems. The snapshot cannot change, so fix the master data for future invoices. For this invoice, correct it with a storno and a new invoice. |
| **failed**, no ElectronicId, MER message about credentials or the recipient | Fix the cause (credentials in the environment file, buyer registered at MER), then **Send again** on the invoice page. |
| **failed** with an ElectronicId (status 50 or fiscalization error) | The number is used at MER. Correct with storno/credit note (PR 15); do not send again. |
| **sending** for long | MER is unreachable. Check `provider_call` and worker logs (`outbox job will retry`). The next attempt searches MER first. |
| **ereporting** | Give the buyer the PDF: **Send by email** or **Send by post** on the invoice (email and post module). |
| Parked job | The error is on the MER screen. Fix it, then **Run again**. |
| Reconciliation lists unknown documents | Someone sent invoices in the MER portal. Check their numbers against the ERP sequence. |

Logs: `invoice routed`, `invoice sent to MER`, `MER refused invoice`, `MER document failed`, `outbox job done | will retry | parked`, `MER reconciliation found differences`. Each job has its own correlation ID, which also goes on its audit events and provider calls.

## Not yet (later PRs)

- Inbound (received e-invoices from MER into supplier invoices) comes in PR 18.
- Mark paid and reject toward MER come with payments (PR 16) and supplier invoices.
- The first real check against MER's demo validator needs the demo credentials and a MER SoftwareId.
