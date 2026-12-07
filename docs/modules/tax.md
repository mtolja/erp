# Tax engine

Code: `packages/domain/src/tax/` (pure engine, launch rules, scenarios, totals), `apps/api/src/tax/` (storage, approval, API), `apps/web/src/pages/tax/`. Migration `0005_tax.sql`. Spec §4.5.1; gap review C7, H7.

We build our own tax engine (decision 7 Dec 2026). It does one thing: given the seller, the buyer and the catalogue item's service class on a tax-point date, it returns a VAT category, rate and the legal wording to print, **or** says "tax review needed". It never guesses.

## How a decision is made

1. Pick the **rule set** in force on the tax-point date (`ruleSetOn`). No set → `review_required` / `no_rule_set`.
2. Work out the buyer's **region**: their country code (e.g. `HR`), `EU_OTHER` (another EU country) or `NON_EU`.
3. Keep the rules that match region, customer type (business/consumer) and service class (`*` or a list).
4. Prefer the most specific match (exact country beats a region group; a listed service class beats `*`). Two equally specific matches → `conflicting_rules`. None → `no_matching_rule`.
5. If the rule needs a **valid VAT ID** (reverse charge) and VIES has not confirmed one → `vat_id_not_valid`.

The decision carries the rule id, rule-set version, rationale, legal basis and the input facts (`evidence`), so the finalized invoice can show why it was taxed that way.

Document totals (`computeTotals`) group VAT by category and rate as EN 16931 requires, rounding each group once.

## Launch rules (DRAFT)

`LAUNCH_RULES` in `launch-pack.ts`. **Not approved**: the tax adviser and CEO/CFO must approve them before production (C7).

| Rule | Buyer | Result | Printed note |
|---|---|---|---|
| `HR-B2B-STANDARD` | Croatian business | S 25 % | none |
| `EU-B2B-REVERSE-CHARGE` | Business in another EU country with a VIES-valid VAT ID | AE 0 % | Art. 17(1) reverse-charge sentence |
| `NON-EU-B2B-OUTSIDE-SCOPE` | Business outside the EU (RS, XK, BA, MK, TR, AL, ME) | O 0 % | outside-scope sentence |

Consumers are out of launch scope and always go to tax review. Withholding tax is **not** handled here: it is a payment-side matter (customer pays the full invoice plus WHT on top), see the payments module.

## Scenario table

`scenarios.ts` lists the expected outcome for every launch country × service class, plus the edge cases (no VAT ID, consumers). It is code, changed only by a reviewed release. A rule set cannot be proposed or approved unless **every** scenario passes. If the law changes, change the scenarios first (with the adviser's written opinion in the PR), then publish new rules.

## Publishing a rule set

- A tax manager or owner proposes it on the Tax screen (or `POST /api/tax/rule-sets`): start date, note, reason, rules.
- Checks on proposal **and again on approval**: rule shape, every scenario passes, and the start date is after the latest set (past periods may already be invoiced, so history is never rewritten).
- An **organization owner other than the requester** approves (`tax.rule_set.publish`). The set gets the next version number.
- `tax_rule_set` rows are append-only (database trigger). A correction is a new version from a later date.

## API

| Method | Path | Who |
|---|---|---|
| GET | `/api/tax/rule-sets` | all signed-in roles |
| GET | `/api/tax/launch-pack` | all |
| GET | `/api/tax/scenarios?date=` | all |
| GET | `/api/tax/decide?customerId=&itemId=&date=` | all |
| POST | `/api/tax/rule-sets` | tax manager, owner |

## Development

`pnpm --filter @erp/api seed:dev` inserts the draft launch rules as version 1 **without approval** (note starts with `MOCK:`), so previews work locally. Never do this in production.

## Runbook

**An invoice preview says "tax review needed".** Open the line's message:
- `no_rule_set`: nothing is published for that date. Publish the launch rules (after adviser approval).
- `vat_id_not_valid`: an EU customer's VAT ID is not confirmed. On the customer page, run the VIES check. If VIES is down, wait; don't switch the customer to a domestic rate.
- `no_matching_rule` / `conflicting_rules`: the rule set doesn't cover this case or covers it twice. The tax manager proposes a corrected set from a future date.
- `unknown_service_class`: the catalogue item has a class the rules don't know. Fix the item's classification (needs approval).

**"N approved tax scenario(s) fail" (`scenarios_failed`).** The proposed rules would change an approved outcome. The error details list each scenario with expected and actual results. Either the proposal is wrong, or the law changed and the scenario table must be updated in a reviewed release first.

**"A new rule set must start after the latest one" (`version_order`).** Pick a later start date. To fix an error already in force, publish a corrected set from tomorrow and handle affected invoices with corrections (credit note / storno).
