# Payables: suppliers and received supplier invoices (Ulazni računi)

Code:
- `packages/domain/src/payables/checks.ts`: the checks on a supplier invoice and the rejection-report deadline (pure, unit-tested)
- `apps/api/src/payables/`:
  - `suppliers.service.ts`: supplier master data; bank details by approval (`supplier.bank_account`)
  - `supplier-invoices.service.ts`: capture, checks, holds, approval (`supplier_invoice.approve`), rejection, paid
  - `mer-inbox.service.ts`: reads the MER inbox (outbox topic `mer.inbox`) and reports rejections (`mer.reject`)
  - `ubl-reader.ts`: reads a received UBL invoice or credit note
  - `payables.controller.ts`: the API; `document-limits.ts`: accepted files
- `apps/api/src/delivery/mer/`: `queryInbox`, `receive` and `reject` on the MER clients (mock, demo, live)
- `apps/web/src/pages/payables/`: "Ulazni računi" (`/ap`, `/ap/:id`) and "Dobavljači" (`/suppliers`)

Migration `0016_payables.sql`. Spec §4.5.2 (phase 1C, no procurement yet); gap review C3 (report rejections), C5 (bank-detail fraud), H9 (email capture).

## Where invoices come from

- **MER inbox** (Croatian e-invoices). The worker reads it every 15 minutes; "Pročitaj MER sada" reads it at once.
  - Each poll asks for documents from 2 days before the last successful poll up to now. Documents already imported are skipped by ElectronicId, so the overlap only costs a list call.
  - Each document is downloaded and imported in its own transaction. If one fails, the others still come in and the cursor stays put, so the next poll tries again.
  - Downloading marks the document delivered (status 40) at MER.
  - The XML is stored byte for byte (`supplier_document`, immutable) and read with `readUbl`. A document we cannot read is still imported, with the reason in its description, so nobody loses it.
  - The supplier is matched by OIB, then VAT ID. If none matches, the invoice waits with the check `supplier_unknown` until someone adds the supplier and links it.
  - On a first ever poll the inbox is read 30 days back.
- **Manual entry** of invoices that do not come through MER (foreign suppliers, paper). Roles: `supplier_invoice_entry`, `ap_clerk`, `billing_admin`, `finance_approver`, `org_owner`.
  - An invoice starts as a draft. The document is attached as the raw file (PDF, PNG, JPEG or XML, up to 10 MB).
  - An uploaded UBL XML fills the fields that are still empty.
- **Email inbox** (H9): not built yet. The `email` source value, the supplier `email_domains` allow-list and the screen texts are ready. It needs a mailbox and IMAP credentials like the bounce mailbox.

## Checks

Run on every change and shown on the invoice. Three levels:
- **block** (must be fixed before approval): supplier unknown or blocked, a required field missing, due date before invoice date, invalid OIB or IBAN, net + VAT ≠ total, VAT breakdown ≠ VAT total, no document on a manual invoice.
- **hold** (someone checks, then releases): an IBAN that is not among the supplier's approved bank accounts (C5); a possible duplicate (same supplier and number, or same supplier, date, currency and total).
- **warn**: the lines do not add up to the net total (document discounts or charges can explain that).

A hold is released by someone **other than the person who entered the invoice**, with a note on how it was checked. The release covers exactly the holds it saw: if the checks change (for example a different IBAN), the hold comes back.

## E-invoice data is the supplier's

For a MER invoice only our coding can change: supplier link, tax treatment, cost centre, PO reference, description. Amounts, dates and the IBAN come from the e-invoice. If they are wrong, **reject** it and the supplier sends a new one. Once an invoice is in approval, a database trigger keeps its content fixed.

## Approval, rejection, payment

- **Submit** sends the invoice to the approvals inbox. It is refused while a block or an unreleased hold remains.
- **Approve**: `finance_approver` or `org_owner`, and never the person who entered the invoice (spec §4.5.2). Approval runs the checks again, because bank details can change while the invoice waits.
- **Reject**: reason type N, U or O (MER API spec v2.6 §2.3.3) and a reason text. Roles: `ap_clerk`, `finance_approver`, `billing_admin`, `org_owner`.
  - For an e-invoice the rejection is reported to the Tax Administration through MER (`POST /api/fiscalization/reject`). It is due **by the 20th of the following month** (C3, verified on the Porezna uprava page). The due date is stored and shown.
  - A report MER refuses is marked `failed` with MER's message, and can be sent again after the cause is fixed. When MER is unreachable, the outbox retries with growing delays.
  - The rejection date sent is the Zagreb calendar day of the rejection.
- **Mark paid**: `treasury`, `finance_approver` or `org_owner`, with the date and the bank reference. Payment batches and bank files come in phase 3.

## Troubleshooting

- *An e-invoice is in MER but not here*: check the worker log for `MER inbox read` and `could not be imported`. Every MER call is in `provider_call` (operation `queryInbox`, `receive`, `reject`; `supplier_invoice_id` once imported). `mer_inbox_cursor.polled_until` shows where the last full poll got to.
- *A rejection report failed*: the invoice shows MER's message; `provider_call` has the full request and answer.
- *"You entered this invoice"* (403 `own_entry`): another person must approve or release the hold.

## Open points

- Credit notes received from suppliers are imported and approved like invoices; nothing nets them against the original yet.
- Messages of the checks are in English only.
- Confirm in the MER demo: the exact `receive` response format, and that `reject` accepts our reason text length (we send up to 1,000 characters).
