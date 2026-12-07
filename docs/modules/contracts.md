# Contracts and subscriptions

Code: `apps/api/src/contracts/`, `packages/domain/src/contracts/` (periods, proration, discount allocation), `apps/web/src/pages/contracts/`. Migration `0006_contracts.sql`. Spec §4.2, §4.4.1, §11 phase 1A; gap review H5.

A **contract** says what a customer is billed regularly. It belongs to one customer and one of its billing accounts, has its own currency, start and optional end date, and holds:

- **Subscriptions** (recurring lines): a recurring catalogue item, quantity, optional contract price, optional line discount %, start and optional end date.
- **One-time charges**: a one-time catalogue item (setup, implementation) with a charge date. It is invoiced in the run for the month containing that date, once.
- **Invoice-level discounts**: percent or fixed amount, valid from/to, with a label printed on the invoice. `appliesTo` says which invoice of a split group gets it (`all`, `licences`, `services`); a discount never spans the two legal documents.
- **Customer PO reference** (number, valid until), printed in the invoice header. The full PO register with reminders is Phase 2.

Usage items never go on a contract: they come from meters through the usage API (PR 16).

## Lifecycle

| Status | What can change | How |
|---|---|---|
| draft | everything | directly, by billing admin / operator / owner |
| active | lines, charges, discounts, end date | **amendment request**, approved by a finance approver or owner (not the requester) |
| any | PO reference | directly (audited): it only prints in the header |

Activation (`contract.activate`) is approved by a finance approver or owner. It is refused while the customer is blocked, the contract is empty, or any line or charge has an item that is not active on its start date or has no price in the contract currency.

**Lines are never edited once active.** A quantity change ends the old line the day before and starts a new line (`replacesLineId` links them), so every invoiced period traces back to the exact line that produced it. Ending a contract ends all open lines and discounts on that date and drops entries that would only start later.

### Invoiced periods are never rewritten

The invoice run records on each line the last invoiced day (`billed_through`). Until the commercial policy for mid-period changes is decided (gap review H5, question Q6), an amendment may only take effect **after** the last invoiced day. Anything earlier (a refund for a cancelled seat, a late upgrade) is a credit or debit note on the issued invoice (corrections, PR 14).

## How a month is billed

`ContractCharges.forMonth(contractId, 'YYYY-MM')`, also shown as "Charges for a month" on the contract page and used by the invoice run:

1. **Billing period.** Periods are whole calendar months counted from the contract's start month: monthly = every month; quarterly started in March = Mar–May, Jun–Aug, …; yearly = 12 months. The run for a month bills the period that **starts** in that month (in advance). No period starts after the contract end.
2. **Price.** The contract price if set (per unit for the whole billing period), otherwise the standard catalogue price valid on the day the line's part of the period starts, converted to the period length (a monthly price × 3 for a quarter; a yearly price ÷ 12 for a month).
3. **Proration** for lines active only part of the period, chosen per contract:
   - `daily` (default): days active ÷ days in the period, e.g. a line from 16 November = 15/30.
   - `none`: the full period if the line is active on any day of it.
4. **Amounts.** gross = quantity × price × fraction, rounded half-up to cents; discount = gross × line discount %, rounded; net = gross − discount. The working is kept as text, e.g. `10 × 25 × 15/30 days − 30 %`.
5. **Invoice-level discounts** valid in the month are returned for the invoice run, which spreads each over that invoice's lines pro rata (`allocateInvoiceDiscount`, largest remainder, so the parts add up exactly and each line keeps a correct VAT base). A fixed discount larger than the invoice is capped at the invoice net.

Problems that would block the run (`no_price`, `item_not_active`) are listed with the charges rather than thrown, so the preview can show them all at once.

## API

| Method | Path | Notes |
|---|---|---|
| GET | `/api/contracts?customerId=` | list |
| GET | `/api/contracts/:id` | header, lines, charges, discounts, pending approvals |
| GET | `/api/contracts/:id/charges?month=2026-11` | what the month bills |
| POST | `/api/contracts` | create a draft |
| PATCH | `/api/contracts/:id` | edit a draft header |
| PATCH | `/api/contracts/:id/po` | PO reference, any status |
| POST/DELETE | `/api/contracts/:id/lines`, `/charges`, `/discounts` | draft only |
| POST | `/api/contracts/:id/activation-requests` | `{reason}` |
| POST | `/api/contracts/:id/amendment-requests` | `{changes: [...], reason}`; ops: `add_line`, `end_line`, `change_quantity`, `add_charge`, `cancel_charge`, `add_discount`, `end_discount`, `end_contract` |

Amounts are decimal strings (`"25.00"`), never numbers.

## Runbook

**"The contract cannot be billed yet" (`contract_not_billable`).** The details list each item: either the item is not active on that date (activate it in the catalogue, needs approval) or it has no price in the contract currency (add a catalogue price, or put a contract price on the line).

**"… must take effect after …, the last invoiced day" (`already_invoiced`).** That period is already on an issued invoice. Choose a later date, and correct the issued invoice with a credit or debit note.

**"The contract is active: request an amendment" (`contract_not_draft`).** Use the amendment form on the contract page; a finance approver approves it.

**"A change to this record is already waiting for approval" (`approval_pending`).** One amendment per contract can wait at a time. Approve, reject or cancel the pending one first (Approvals screen). Several changes can go in one amendment.

**A customer says a prorated amount is wrong.** Open the contract, pick the month under "Charges for a month" and read the working column: quantity × price × days/period days − discount. The days count both the first and the last day.
