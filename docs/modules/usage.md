# Usage: meters, API keys, ingestion, rating

Code:
- `packages/domain/src/usage/`: rating (allowance, flat or tiered price, discount, minimum) and aggregation (sum, peak, last, daily average). Pure and unit-tested.
- `apps/api/src/usage/`:
  - `usage-api.controller.ts`: the external API, with key authentication and rate limit;
  - `usage-ingest.service.ts`: per-record checks, quarantine and replay;
  - `meters.service.ts`, `api-clients.service.ts`, `usage-records.service.ts`: setup, browsing and reconciliation;
  - `usage-charges.ts`: what a contract bills for a month.
- `apps/web/src/pages/usage/UsagePage.tsx`: the Potrošnja screen.
  - Usage lines on the contract page.
  - Tiered prices on the catalogue item page.

Migration `0015_usage.sql`. Spec §4.2 (hybrid plans), §4.3 (usage), acceptance 3, 4 and 36. API contract: [docs/api/usage-v1.md](../api/usage-v1.md).

## How usage becomes an invoice line

1. **Meter.** A source sends a record for a meter, e.g. `vaas.requests` with `ai_service=sentiment`.
2. **Item.** The meter maps the record to a catalogue **usage item**: one item per value of the price dimension. For VaaS that is one item per AI service, each with its own price and KPD code. Sales channels (in-app or standalone API) are separate items, so they are separate meters or sources.
3. **Usage line.** The contract has a **usage line** for that item, with:
   - the monthly allowance;
   - an optional contract price, discount and minimum charge.
   Without a usage line the record is not billed. The run preview warns `usage_not_on_contract`, so nothing is dropped silently.
4. **Quantity.** The invoice run for month M adds the accepted, unbilled records with a Zagreb day up to the end of M:
   - event meters add the records up;
   - snapshot meters take the peak, the last value, or the daily average of the level in force each day.
   Older unbilled records (released from quarantine) join the month, and the explanation says how many.
5. **Rating.** In order:
   1. round the quantity (if the price says whole units);
   2. take off the allowance;
   3. price the rest at the contract price, or else at the catalogue price valid on the first day;
   4. apply the discount;
   5. top up to the minimum.
6. **Lines.** Every rating step is its own invoice line: each tier band, and the minimum top-up. Quantity × price is then exact on every line, which e-invoices require, and the customer sees the tier calculation.
7. **Issue.** The records are linked to the first line of their group. When the invoice is issued:
   - they get `billed_at`;
   - the usage line's `billed_through` moves to the month end;
   - if the number of records changed since the preview, issuing is refused (`usage_changed`): recalculate.

All usage is a service (no withholding tax), so it lands on the maintenance and services invoice of a split group.

## Rules worth knowing

- **Duplicates:** one record per (source, eventId). A replay gets the original answer. The same eventId with different content is refused (`event_id_reused`).
- **Billed records never change** (a database trigger enforces it). A correction is a reversal record with a negative quantity. It is linked to the original, never larger than what is left, and dated on the original's day.
- **Quarantine:** usage for a month already invoiced, or older than the meter's window (`late_after_days`, default 35), waits. A billing person releases it into the next run, or rejects it, with a reason. Both are audited.
- **Replay:** a record rejected because of ERP setup (e.g. an AI service not priced yet) can be checked again after the fix. The received content stays as it was.
- **Keys:** the secret is stored as SHA-256 only. Each key is limited to one source and, optionally, to some meters. Revoke with a reason.
- **Prices:** a tiered price is a catalogue price version with tiers, approved like any price (finance approver). Tier bounds count billable units, after the allowance.

## Troubleshooting

- *"Usage missing from the invoice"*: open Potrošnja → Zapisi and filter by account.
  - `rejected` gives the error code;
  - `quarantined` waits for release;
  - `accepted` with no invoice usually means the contract has no usage line for the item (the run preview warns about it).
- *"Numbers differ from the source"*: Potrošnja → Usklađivanje shows records and quantity per source, meter and month, with invoiced and not invoiced quantity.
- *Logs:* every batch logs `usage batch received` with source, client, counts and correlation ID. Refused keys log `usage API key refused` with the reason; the caller never sees it.

## Assumptions to confirm

- Usage is billed in arrears for the run's month, by Zagreb day (**[Guess]**). Recurring fees are billed in advance.
- The allowance is per calendar month and is not prorated in a partial month.
- The minimum charge applies only in a month that had usage.
- A snapshot from before the usage line starts still sets the level on the first day.
- Volume per meter is unknown (Phase 0 question). Records are processed one by one in the request transaction, which is fine for thousands a minute. Bulk asynchronous import and file import come when volumes are known.
