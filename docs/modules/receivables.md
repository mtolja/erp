# Receivables: payments, withholding-tax claims, overdue list, MER payment reports

Code:
- `packages/domain/src/invoicing/receivables.ts`: days past due, aging buckets, payment-reference normalisation (pure, unit-tested)
- `apps/api/src/receivables/`: balances and summary (`receivables.service.ts`), payments and allocations (`payments.service.ts`), WHT claims and write-offs (`wht-claims.service.ts`), API (`receivables.controller.ts`)
- `apps/api/src/delivery/mer/mer-payment.reporter.ts`: tells MER an invoice was paid (outbox topic `mer.mark_paid`)
- `apps/web/src/pages/receivables/`: the "Potraživanja" screen (`/ar`) and the "Settlement" card on an issued invoice

Migration `0014_payments.sql`. Spec §4.7 (payments and collections), §4.5.3 (customer WHT), gap review C-items on payment reporting.

## How a balance is computed

`open = invoiced + corrections (storno and credit notes, negative) − active allocations`

- Computed on read from the documents and allocations, never stored, so it cannot drift.
- `asOf` (default: today in Zagreb) decides what is overdue and in which aging bucket: not due, 1–30, 31–60, 61–90, over 90 days.
- Only documents of type `invoice` carry a balance. Corrections reduce the original's balance.

## Payments

- A payment is what arrived in the bank: date, amount, currency, receiving account (PBZ or Erste), payer, reference.
  - Its content never changes after saving. A wrong entry is **voided with a reason**, after its allocations are reversed.
  - The customer can be left empty ("unidentified payer") and set later, once.
- **Allocation** spreads a payment over one or more invoices of the same customer and currency.
  - Suggestions: invoices whose payment reference matches (spaces and case ignored) first, then the oldest due.
  - Refused with a clear code: `over_allocation` (more than the invoice's open amount), `payment_exhausted`, `customer_mismatch`, `currency_mismatch`.
  - Rows are locked while allocating, so two people cannot spend the same payment twice.
- An allocation is never deleted: it is **reversed with a reason**, and the history stays.
- Roles: `finance_approver`, `treasury`, `billing_admin`, `org_owner`. Billing operators can only ask for write-offs.

## Withholding tax (customer side)

Agreed terms: prices are net, and the customer pays the full invoice and the withholding tax on top. When a customer in RS, XK, BA, MK, AL, ME or TR withholds tax and pays short, the difference is **not** a tax credit for us:
- record a **WHT claim** on the invoice (one open claim per invoice): status claimed → paid, disputed, or written off;
- the claim becomes `paid` automatically when the invoice is fully settled;
- the customer-withholding tab lists all claims for follow-up.

## Write-offs

- A write-off (bank charges, a WHT claim the company gives up) is a **maker-checker approval** `receivable.write_off`: anyone with payment roles or a billing operator asks with a reason; a finance approver or owner approves; nobody approves their own request.
- The approved write-off becomes an allocation of kind `write_off`; when it covers a WHT claim, the claim is marked written off.

## Telling MER about payments

Croatian e-invoices must have their payment reported (Fiscalization Act, eReporting). MER does this through `POST /api/fiscalization/markPaid` (API v2.6): ElectronicId, payment date, amount and method (`T` transfer).
- An allocation on an invoice that has a MER document queues a `mer_payment_report` and an outbox job. Invoices to foreign buyers have no MER document and nothing is reported.
- The reporter waits until MER has issued an ElectronicId. If the MER document is blocked or failed, the report is `failed` with the reason, shown on the invoice's Settlement card.
- Reversing an allocation before it is reported marks the report `not_needed`. Reversing after it was reported keeps the report and records the reversal in its error text: MER has no "unmark paid" in the API we know, so a person must correct it in MER.
- `MER_MODE=mock` (default) records the call in memory; no real credentials are in the repo.

## Troubleshooting

- "Payment shows unallocated after allocating": check `GET /api/payments/:id`; allocations are per payment, reversed ones do not count.
- "MER report failed": open the invoice, Settlement card, hover the MER cell. Usually the MER document is blocked; fix and send it, then reverse and re-allocate the payment to queue a new report.
- Logs: outbox jobs log `topic=mer.mark_paid` with the allocation id and correlation id.

## Open points

- Confirm in the MER demo validator: payment method codes, partial payments (several markPaid calls per invoice), and how to correct a payment already reported.
- No cross-currency allocation (an EUR payment on a USD invoice). Refunds and overpayments stay as unapplied amounts.
- Bank statement import (camt.053) and automatic matching come in Phase 3; collections reminders in Phase 2.
