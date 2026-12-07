# Documents: invoice PDF, payment codes and templates

Code: `apps/api/src/documents/`, `packages/domain/src/invoicing/payment-codes.ts`, web `apps/web/src/pages/settings/TemplateSettings.tsx`. Migration `0009_documents.sql`. Spec §4.6 (Phase 1 fixed layouts), §4.7 (payment code), decisions of 7 Dec 2026.

## What it does

- Prints every invoice as an A4 PDF in the customer's language (HR, or EN for every other language).
- Three fixed layouts: **Classic** (logo left, details right), **Modern** (header band in the brand colour), **Compact** (dense rows for long invoices). All three print the same content; only spacing, sizes and colour differ.
- Puts a payment code on every invoice that can carry one: **HUB3 PDF417** for payers in Croatia, **EPC QR** (SEPA) for other euro payers. The IBAN, reference and amount are always printed as text too.
- Keeps the PDF of an issued invoice: the first download renders it from the frozen snapshot and stores it (`document_artifact`, version 1, reason `original`). Every later download returns the same bytes; the SHA-256 is in the `X-Document-SHA256` header and on `GET /api/invoices/:id/documents`.

## Template settings

Screen: **System → Document templates**. API: `GET /api/settings/document-template`, `POST /api/settings/document-template/requests`.

| Setting | Notes |
|---|---|
| Layout | classic, modern, compact. A customer can have its own layout (customer page → Billing → Invoice layout; `PUT /api/customers/:id/document-layout`). |
| Logo | PNG or JPEG up to 512 KB, `POST /api/settings/document-assets` with the raw file as body. Stored by SHA-256 and never changed, so an old invoice always prints its own logo. The file's first bytes decide the type, not its name. SVG is refused on purpose (it can carry scripts). |
| Brand colour | `#rrggbb`. |
| Footer HR / EN | Free text, e.g. court registration. |
| Commercial terms HR / EN | Prices/taxes and WHT clauses (Dalibor's standard quote terms by default). Printed on invoices to **foreign** buyers only [guess, spec §4.5 v2]. |
| Optional elements | KPD code per line, contract and PO in the header, commercial terms. |

**Cannot be switched off:** seller and buyer with OIB/VAT ID/tax ID, number, dates and issue time, lines, VAT summary, tax legal texts (e.g. reverse charge), payment data and code. They are not settings at all.

A change is a request; it takes effect only when a **tax manager or owner** (not the requester) approves it, because the terms are legal wording. Each approval writes a new version (append-only). Until the first approval the built-in defaults are used (`version: null`).

## Issued vs preview

| | Preview | Issued |
|---|---|---|
| Data | Built now from live data, same shape as the snapshot | The frozen snapshot, including `template` |
| Watermark | NACRT / PREVIEW and a note in the header | none |
| Payment code | not printed (no number or reference yet) | printed |
| `?layout=` | allowed, to compare layouts | ignored |
| Stored | no | yes, version 1 on first download |

A template or layout change made while a run is open makes the run stale (they are recorded on `document_template` and `customer`), so what is approved is what gets issued.

## Payment codes

- **HUB3** (Croatian Banking Association "2D barkod" recommendation): text `HRVHUB30`, 14 fields each ending in LF; amount in cents padded to 15 digits; field limits counted in characters; characters outside the allowed set are replaced by spaces. PDF417, error correction level 4, 9 data columns, binary, UTF-8, printed 58 mm wide. Payer address uses "postal code + city" as the second line. Purpose code `COST`. Description `RAČUN <number>`.
- **EPC QR** (EPC069-12 v002): BIC, payee name (≤70), IBAN, `EUR<amount>`, and `HR00 <reference> <description>` as unstructured remittance (HR00 is not an RF reference). QR with error correction M.
- No code for non-EUR currencies or amounts ≤ 0 (credit notes, storno).
- Choosing the code by buyer country is an assumption from the mockups. Banks outside SEPA (e.g. TR) may not read EPC QR; the text remains.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `logo_missing` on a template request | The logo hash was never uploaded in this tenant; upload again. |
| `asset_type` | The file is not a real PNG/JPEG (checked by its bytes). |
| `asset_too_large` | Logo over 512 KB; export it smaller. |
| PDF of an issued invoice looks "old" after a template change | Expected: issued documents keep the template they were issued with. |
| Payment code missing on an issued invoice | Currency not EUR, total ≤ 0, or the customer has no receiving bank account. |
| Banking app rejects the HUB3 code | Check the decoded text against the field rules above; log line `invoice pdf rendered` carries number, layout and render time. |

Logs: `invoice pdf rendered` (number, preview, layout, bytes, ms). Audit: `document_template.changed`, `document_asset.uploaded`, `customer.document_layout_changed`.

## Open points

- Scanning test of HUB3 and EPC codes with real banking apps (PBZ, Erste, another SEPA bank) before go-live.
- Re-rendering an issued invoice as a new version with a reason (spec §4.6) has storage in place (`document_artifact.version`) but no endpoint yet.
- Fonts: Roboto shipped with pdfmake. A brand font can be added later as a template setting.
