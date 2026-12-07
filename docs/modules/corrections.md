# Corrections: storno, credit note, cancel-and-reissue

Code:
- `packages/domain/src/invoicing/corrections.ts`: pure amounts, unit-tested
- `apps/api/src/corrections/`: service and API
- `apps/web/src/pages/runs/CorrectionsPanel.tsx`: the "Corrections" card on an issued invoice

Migration `0013_corrections.sql`. Spec §4.4.2, §5.2 (routing), acceptance 22, 23, 27 and 29.

## The rules

- **An issued invoice never changes.** A correction is a new issued document linked to the original:
  - `invoice.corrects_invoice_id` links the document;
  - `invoice_line.corrects_line_id` links each line.
- Every correction takes the **next number from the shared yearly sequence** (decided 7 Dec 2026: invoices, storno and credit notes share one sequence). It gets its own payment reference, snapshot, PDF, UBL and delivery, by the customer's route (MER, email or post).
- Every correction is a **maker-checker approval** (`invoice.correction`):
  - billing staff or finance asks, with a reason that is printed on the document;
  - a finance approver or owner approves;
  - nobody approves their own request;
  - only one open request per invoice at a time.
- The amounts are **recomputed when the request is approved**, under a row lock on the original. Two requests can therefore never reverse the same amount twice.
- Only documents of type `invoice` are corrected. A storno or credit note is never corrected again; correct the original. A replaced invoice is corrected through its replacement.

## The three kinds

| Kind | UBL | When | Amounts |
|---|---|---|---|
| **Full storno** | 384 / P10, reference to the original (BG-3) | The invoice should not exist (wrong customer, cancelled contract) | Everything not yet reversed, as exact negatives. The tax mirrors the original, because half-up rounding is symmetric |
| **Partial storno** | 384 / P10 | Part of a quantity was wrong (3 of 10 seats) | Quantity × the original line's share of net and invoice discount, rounded to the cent. Reversing the last part takes exactly what is left, so a line nets to zero |
| **Credit note** | CreditNote 381 / P9, no KPD on lines (Tax Administration Q&A) | Money back without changing the quantity: price reduction, goodwill, outage credit | A taxable amount per line; VAT is computed on top. The line is quantity −1 at that price |
| **Cancel and reissue** | storno 384/P10, then a new 380 | The buyer rejected the invoice, or master data on it was wrong | A full storno, plus a replacement with the same lines and tax decisions and today's buyer data (`invoice.replaces_invoice_id`) |

What is left to correct per line = the original amount plus the sum of earlier correction lines. A request above that is refused with `over_correction`.

**Reissue guard.** The replacement keeps the original tax decisions. So it is refused when:
- the buyer's country changed; or
- a reverse-charge line no longer has a VIES-valid VAT ID.

In those cases, issue a storno and bill again in a run.

## Printed document

The title is "STORNO RAČUNA / CANCELLATION INVOICE" or "ODOBRENJE / CREDIT NOTE".
- Each line says which invoice and line it corrects.
- The total is labelled "Ukupno ispravak".
- Instead of payment details (IBAN, payment code), the box names the corrected invoice, its date and the reason, and says that nothing is payable on this document.
- A replacement invoice prints "Zamjenjuje račun …" with the reason.

## Open points (to confirm before go-live)

- **Storno type 384 + P10.** From Fiskalopedija and spec v1.3. Confirm in MER's demo validator (spec acceptance 29). Storno lines keep their KPD; credit-note lines carry none.
- **Correction date.** A correction is dated the day it is approved (Zagreb time). Its due date is the same day.
- **Billing marks.** A storno does not reopen contract billing (`billed_through` stays as it is). To bill a period again, use cancel-and-reissue, or a one-time charge.
- **Never reached MER.** If the original was never accepted by MER (blocked or refused before an ElectronicId), a storno that references it still goes to MER. Ask the adviser whether such a number should be voided instead.
- **Not built yet.** The same-number correction exception (spec §4.4.2) and the advance-invoice sequence. Advance invoices are not issued in Phase 1.

## API

| Method and path | Who | Purpose |
|---|---|---|
| `GET /api/invoices/:id/corrections` | all readers | Linked documents, and what is left per line |
| `POST /api/invoices/:id/corrections` | billing_admin, billing_operator, finance_approver, org_owner | Ask for one of: `{action:'storno', scope:'full', reason}`; `{action:'storno', scope:'partial', lines:[{lineId, quantity}], reason}`; `{action:'credit_note', lines:[{lineId, amount}], reason}`; `{action:'reissue', reason}`. Returns the approval request with `payload.preview` totals |
| `POST /api/approvals/:id/approve` | finance_approver, org_owner | Issues it |

## Troubleshooting

- **`over_correction` or `nothing_to_correct`**: open the invoice's Corrections card to see what is left per line.
- **`approval_pending`**: another correction for this invoice waits under Approvals. Approve it or withdraw it first.
- **`replaced`**: correct the replacement invoice instead; its number is in the message.
- Audit actions are `invoice.corrected` / `invoice.reissued` on the original, and `invoice.storno_issued`, `invoice.credit_note_issued` or `invoice.issued` on the new documents. Each carries the approval id and the reason.
