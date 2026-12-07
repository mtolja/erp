# Catalogue

Code: `apps/api/src/catalog/`, `packages/domain/src/catalog/`, `apps/web/src/pages/catalog/`. Spec §4.2, §4.3, §5.1; gap review M13.

## What an item carries

| Field | Why it matters |
|---|---|
| `code` | Stable identifier (`LIC-AGENT`); unique per tenant. |
| `charge_type` | `recurring`, `one_time` or `usage`. |
| `unit_code` | UN/ECE Rec. 20 code printed in UBL (`MON`, `MIN`, `C62`). |
| `service_class` | What the tax engine looks at (SaaS, AI, bots, storage, support, consulting, own messaging services, resold telecom, resold messages). List in `packages/domain/src/catalog/catalog.ts`. |
| `supply_type` | Own service or resold channel; must match the service class. |
| `wht_type` | `licence` (customer may withhold tax) or `service`. Decides which invoice of a split pair a line lands on. Usage is always `service` (enforced by the database). |
| `grouping_category` | Block on the invoice (platform, licences, usage, services). |
| `sales_channel` | For items sold both in-app and standalone through the API: one item per channel, each with its own KPD. |
| translations | Name and description per language. HR and EN are required before activation. |
| price versions | Effective-dated, per price book and currency, never overlapping (database exclusion constraint). |
| KPD mappings | Effective-dated KPD 2025 code with its source, never overlapping. |

## Lifecycle and who approves

1. A billing administrator creates an item as a **draft** and can edit everything while it is a draft.
2. **Activation** is requested with a start date and approved by a tax manager, finance approver or organization owner.
3. After activation, names, descriptions, grouping and unit are edited directly (audited). These need a second person:
   - **classification** (service class, supply type, WHT type): tax or finance approver;
   - **new price version**: finance approver or owner;
   - **new KPD code**: tax or finance approver.
4. **Retiring** sets an end date; the item stays on issued invoices and in history.

A new price or KPD version must start after every existing version. When approved, the current version is closed the day before the new one starts, so a change never re-prices or re-classifies periods that may already be invoiced (spec §4.2: "a price change applies to new service periods").

## Mock data

`pnpm --filter @erp/api seed:dev` creates eight mock items with draft-guess KPD codes, marked `MOCK` in the source field. The real catalogue is entered at go-live.

## Runbook

**"A version starting … already exists" (`version_order`).** Someone tried to insert a price or KPD version before the newest one. Decide whether the newest version is wrong; if it has not been used on an invoice yet, add a later version with the correct value. Never edit rows directly.

**"The item needs a name in: en" (`missing_translation`).** Add the missing name on the item's overview tab, then request activation again.

**An invoice line has no KPD code.** Open the item, KPD tab: either no mapping exists or none is valid on the invoice date. Request one; a tax or finance approver approves it.

**Who changed a price?** Item page → History tab, or `GET /api/audit?entityType=catalog_item&entityId=<id>`. The approval request ID is in each event's metadata.
