# Invoice runs (prepare and preview)

Code: `apps/api/src/invoice-runs/`, `packages/domain/src/invoicing/` (split and discount assembly), `apps/web/src/pages/runs/`. Migration `0007_invoice_runs.sql`. Spec §4.4 steps 1-2, §4.4 invoice splitting, §4.5.1, §4.6.

This module prepares and previews. Approval, numbering, payment reference and the frozen snapshot are added by the finalization module (next PR).

## A run

One run per billing month (`2026-11`) and invoice date. Only one run per month can be live; cancel it to start again. Creating a run calculates it at once:

1. Take every **active contract** that overlaps the month.
2. Get the month's charges from the contract (`ContractCharges.forMonth`; see `docs/modules/contracts.md`). Periods already on an issued invoice are skipped.
3. For each charge:
   - **Tax** from the tax engine, using the invoice date as the tax point **[Guess: confirm with the tax adviser]**. The full decision, with its evidence, is stored on the line.
   - **KPD code** valid on the invoice date.
   - **Item name** in the customer's language; English if that is missing (warning); blocked if neither exists.
4. **Split** by catalogue WHT type when the customer's split profile is in force on the invoice date: licences go on the licence invoice, everything else on the maintenance and services invoice. Both share a `group_id`. An invoice with no lines is not created.
5. **Invoice-level discounts** are spread pro rata over the lines of the invoice they target, so each line keeps a correct VAT base. On a combined invoice, a licence- or services-only discount is spread over those lines only.
6. **Totals** per VAT category and rate (EN 16931), and the **legal sentences** for the tax decisions, in the invoice language.
7. **Due date** = invoice date + the customer's payment terms.

Users never edit generated lines (spec §4.4). To change a preview, fix the source (customer, contract, catalogue, tax rules) and press **Recalculate**: the preview invoices are deleted and built again.

## Checks

Every problem is stored on the invoice; the calculation never stops halfway, so the preview shows all problems at once. A problem shared by a split group appears on both documents and is counted once.

| Severity | Code | Meaning |
|---|---|---|
| block | `customer.*` | Customer readiness: blocked, no receiving bank account, no invoice email, VIES not valid, HR not on MER, … |
| block | `contract.no_price`, `contract.item_not_active` | The contract can't be priced for this month |
| block | `tax_review` | The tax engine could not decide (no rule set, unconfirmed EU VAT ID, …) |
| block | `kpd_missing` | No approved KPD on the invoice date, for a customer receiving e-invoices through MER |
| block | `legal_text_missing` | A legal sentence has no translation in the invoice language (never falls back to English) |
| block | `translation_missing` | The item has neither a name in the invoice language nor in English |
| block | `discount_target_ambiguous` | A fixed "all invoices" discount on a split customer |
| warn | `translation_fallback` | English item name used |
| warn | `po_expired` | The contract's PO expired before the invoice date |
| warn | `discount_capped`, `discount_without_invoice` | Discount larger than the invoice, or its target invoice has no lines |

A run with any blocker cannot be sent for approval.

Invoice states are not yet tracked here. `status` is `preview` or `issued`. Delivery, MER, payment and fiscalization states will live in their own tables, so an issued invoice row never changes (database trigger).

## API

| Method | Path | Who |
|---|---|---|
| GET | `/api/invoice-runs`, `/api/invoice-runs/:id` | all signed-in roles |
| POST | `/api/invoice-runs` `{billingMonth, invoiceDate}` | billing admin / operator, owner |
| POST | `/api/invoice-runs/:id/recalculate` `{invoiceDate?}` | same |
| POST | `/api/invoice-runs/:id/cancel` | same |
| GET | `/api/invoices/:id` | all; lines with working, tax decision and KPD |

## Runbook

**"There is already a … run for 2026-11" (`run_exists`).** Open that run. If it is still a preview, recalculate it, or cancel it and create a new one.

**A customer is missing from the run.** Its contract is not active, does not overlap the month, has no lines active in the period, or the period was already invoiced (`billed_through` on the lines). Check the contract page's "Charges for a month".

**Totals look wrong.** Open the invoice: each line shows `quantity × price × days − discount`, the invoice-discount share and the VAT category. The tax column's tooltip names the rule and rule-set version.

**"Tax review needed".** See the tax module runbook (`docs/modules/tax.md`).

**Logs.** Each calculation logs `invoice run calculated` with `runId`, month, contract and invoice counts, under the request's correlation ID.
