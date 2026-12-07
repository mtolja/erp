# Approval, numbering and finalization

Code: `apps/api/src/invoice-runs/invoice-run.finalizer.ts`, `apps/api/src/invoice-runs/invoice-snapshot.builder.ts`, `apps/api/src/invoice-runs/snapshot.ts`, `apps/api/src/numbering/`, `packages/domain/src/invoicing/numbering.ts`. Migration `0008_finalization.sql`. Spec §4.4 steps 3-4, "Numbering and payment reference"; gap review C1.

## Approval

A calculated run with **no blockers** is sent for approval (`POST /api/invoice-runs/:id/approval-requests`, `{reason}`). The run is then locked (`pending_approval`), so it can't be recalculated or cancelled. A finance approver or owner who is **not the requester** approves it on the Approvals screen. Rejecting or cancelling the request unlocks the run.

The preview must still be current. If anything recorded in the audit trail changed after the run was calculated (a contract, customer, catalogue item, tax rule set, bank account, numbering format, document template or the legal entity), both the request and the approval are refused with `run_stale` until the run is recalculated. If the run was recalculated after the request, approval is refused with `run_changed`.

## Finalization (one transaction, on approval)

For every preview invoice, in order of customer, contract, then services before licences (so a split group gets consecutive numbers):

1. **Number.** Take the next number of the invoice date's year and format the number and payment reference with the format in force on the invoice date.
2. **Snapshot.** Freeze everything a printed or e-invoice needs as JSON, with its SHA-256 hash in `snapshot_hash`:
   - seller, buyer and our receiving bank account;
   - lines with tax decisions, totals, discounts and legal texts;
   - number, payment reference, references and who requested and approved;
   - the document template settings in force (layout, logo hash, colour, footer, terms wording), see [documents.md](documents.md).
   PDFs and UBL are generated from the snapshot, never from live data.
3. **Issue.** Set the status to `issued`. From then on a database trigger refuses any update or delete of the invoice or its lines; a correction is a new document.
4. **Mark sources.** Each contract line's `billed_through` moves to the end of the invoiced period, and one-time charges get `invoiced_at`, so nothing is billed twice.
5. **Outbox.** Write an `invoice.issued` outbox entry for delivery (MER, email, post), in the same transaction.

If any step fails, everything rolls back. No invoice is issued and no number is used.

## Numbering

| | Default (today's format) | Example |
|---|---|---|
| Invoice number | `{seq}-{premises}-{device}`, premises 1, device 1 | `2-1-1` |
| Payment reference | model `HR00`, `{yy}-{mm}-{seq}` | `HR00 26-11-2` |

- **One sequence per calendar year**, starting at 1, shared by invoices, storno and credit notes (decided 7 Dec 2026, **[Guess]** on the meaning of "same number sequences").
- **Gap-free.** The year's row in `document_sequence` is locked while a number is taken, and the number is used in the same transaction. A rolled-back finalization gives its number back. The unique index on `(tenant, year, seq)` is a second guard.
- **Format changes** (Settings → Invoice numbers) are proposed with a start date and approved by the tax manager or an owner (the tax-compliance owner). The rules:
  - The number format must keep `{seq}`, `{premises}` and `{device}`, the Croatian structure.
  - References must be valid HR00: digits, at most 3 parts, 22 characters.
  - The start date must be after the current format's start and after the last issued invoice.
  - The yearly sequence continues across a format change. Issued numbers never change.

Tokens: number `{seq} {premises} {device} {yyyy}`; reference `{seq} {yy} {yyyy} {mm}`.

## Outbox

`outbox` rows are the hand-off to background jobs (delivery and MER, next PRs): `topic`, `aggregate_id`, `processed_at`, `attempts`, `last_error`. Writing them in the issuing transaction means an issued invoice can't be "forgotten" by delivery.

## Runbook

**"Source data changed after the run was calculated" (`run_stale`).** Someone changed a contract, customer, catalogue or other source after the preview. Press Recalculate, review the preview again and resubmit. The message names the first change found.

**"The run has N blocker(s)" (`run_blocked`).** Fix them first (see `docs/modules/invoice-runs.md`).

**Checking an issued invoice was not altered.** Recompute the hash: `snapshotHash(invoice.snapshot)` (in `snapshot.ts`, SHA-256 of canonical JSON with sorted keys) must equal `snapshot_hash`. The `invoice.issued` audit event records the same hash, and the audit chain itself can be verified with `GET /api/audit/verify`.

**Numbers look out of order.** Numbers are taken when the run is approved, in customer-name order within the run. Two runs approved one after another continue the same yearly sequence. A gap is impossible by design; if `SELECT seq FROM invoice WHERE number_year = 2026 ORDER BY seq` shows one, stop issuing and investigate.

**Logs.** `invoice run finalized` with `runId` and invoice count, under the approving request's correlation ID.
