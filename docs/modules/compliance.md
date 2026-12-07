# Compliance: calendar, month-end check and close, bookkeeper package

Code:
- `packages/domain/src/compliance/`: monthly deadlines and month arithmetic (`calendar.ts`), known regulatory dates (`known-dates.ts`); pure, unit-tested
- `apps/api/src/compliance/`:
  - `month-end-checks.ts`: what the close checks
  - `compliance.service.ts`: calendar, close and reopen
  - `bookkeeper-package.ts`: builds the ZIP
  - `bookkeeper.service.ts`: recipient (by approval), prepare, send link, download
  - `compliance.controller.ts`: the API
- `apps/web/src/pages/compliance/`: "Kalendar i zaključak" (`/compliance`, tabs Kalendar, Zaključak mjeseca, Knjigovođa)

Migration `0017_compliance.sql`. Spec §4.5 (compliance calendar), §11 phase 1E; gap review C2, C3, H7, L6.

## Calendar

- **Monthly deadlines** are computed, not stored. For month M, due in M+1:
  - 5th: bookkeeper package *(guess)*. Done when a package for M is sent.
  - 15th: month-end check and close *(guess)*. Done when M is closed.
  - 20th: MER reports of rejections *(verified)* and payments *(guess, C3)*. Done when M is closed, because the close requires them.
  - 20th: VAT return and ZP, filed by the bookkeeper. Shown as "knjigovođa"; nothing to tick here. Confirm the company files monthly.
- **One-off dates**: the regulatory dates the platform knows (KPD 2025 amendments, EU OSS changes and the non-VAT e-invoice duty on 1 Jan 2027, Slovenian B2B e-invoicing in 2028 *(guess)*) are added to each tenant once, by key, the first time the calendar is read. People add their own (adviser reviews, renewals) and mark them done. Roles: `tax_manager`, `finance_approver`, `org_owner`.
- Dates still open from before the shown range keep showing.

## Month-end check

Each check looks at everything **up to the end of the month**, so an older miss keeps showing until it is fixed.

| Code | Level | What |
|---|---|---|
| `mer_payments_unreported` | block | A payment of an e-invoice whose MER payment report is queued or failed (C3) |
| `rejections_unreported` | block | A rejected received e-invoice whose report to the Tax Administration is queued or failed (C3) |
| `mer_not_fiscalized` | block | An issued e-invoice that is not at MER (queued, blocked, failed) or whose fiscalization failed (C2) |
| `mer_fiscalization_unconfirmed` | warn | Sent more than 2 days ago and still no fiscalization answer |
| `supplier_einvoices_undecided` | warn | A received e-invoice neither approved nor rejected |
| `bookkeeper_package_not_sent` | warn | No package for the month has been sent |

## Close

- Only after the month has ended, with no blocking finding. Remaining warnings need a note. Roles: `finance_approver`, `tax_manager`, `org_owner`.
- The close stores who closed the month, when, the note, and the checks as they were.
- It is an attestation; it **does not lock data**. Period locks come with the journal export in phase 3.
- `org_owner` can reopen a month with a reason; it can then be closed again.

## Bookkeeper package

MER already carries Croatian e-invoices to the bookkeeper. The ZIP holds the rest:
- `izlazni/`: PDFs of the month's issued documents that have no MER document (foreign customers: email or post).
- `izlazni_racuni.csv`: every issued document of the month, MER ones included, for reconciliation.
- `pdv_po_drzavama.csv`: taxable amount and VAT by buyer country, buyer VAT ID, tax category and rate, with the customer's current VIES status (H7: VAT return and ZP).
- `ulazni/` and `ulazni_racuni.csv`: approved non-MER supplier invoices with their original files. Each goes once, in the first package sent after its approval, even if dated earlier. Approved MER invoices of the month are listed without files.
- `PROCITAJ.txt`: what is inside, in Croatian and English.

How it works:
- CSV files use `;`, a decimal comma and a UTF-8 BOM, so Croatian Excel opens them as they are. Amounts are in the document currency.
- **Prepare** works only for an ended month. Preparing again makes a new version and replaces an unsent one. A sent package never changes (database trigger) and stays listed.
- **Send** emails the approved recipient a link: `APP_BASE_URL/api/bookkeeper/download/<secret>`.
  - The ZIP is never attached to the email.
  - The link expires after `link_valid_days` (default 14).
  - Sending again makes a new link, and the old one stops working.
  - Only the SHA-256 of the secret is stored.
  - Every download is logged with time and IP.
- **Recipient** changes only by approval (`bookkeeper.recipient`, approved by `finance_approver` or `org_owner`). A wrong address would send a month of invoices to a stranger.
- Roles for prepare and send: `finance_approver`, `tax_manager`, `treasury`, `org_owner`. Auditors can download too.

## Troubleshooting

- *"Send" refuses with `no_recipient` or `email_not_configured`*: set the bookkeeper (Knjigovođa tab) or the email sender (Settings → Email); each needs an approval.
- *The bookkeeper says the link does not work*: it expired or was replaced; send a new link. Refused downloads are logged as `bookkeeper download refused` with the IP.
- *A check stays red*: each finding links to the invoice. MER call details are in `provider_call`.

## Open points

- Confirm with the bookkeeper: the content and format of the package, the delivery by link, and the 5th as a deadline.
- Confirm with MER and the adviser: the deadline for payment reports.
