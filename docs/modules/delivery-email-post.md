# Delivery: invoice email and post

Code: `apps/api/src/delivery/email/`
- `email-delivery.service.ts`: sending, bounces, print queue, follow-up
- `email-settings.service.ts`: sender and templates
- `email-template.ts`, `bounce-parser.ts`: pure logic, unit-tested in `email.test.ts`
- `mail.transport.ts`: SMTP or log mode
- `bounce-mailbox.ts`: IMAP

Web: `apps/web/src/pages/delivery/DeliveryPage.tsx` (route `/delivery`), `apps/web/src/pages/settings/EmailSettings.tsx` (route `/email-settings`), and the "Email and post" card on the invoice page. Migration `0012_email_post.sql`. Spec §5.3 v2 (Phase 1), acceptance 31.

Croatian e-invoices go through MER (`delivery-mer.md`). This module covers customers whose delivery route is **email** or **post**, and copies sent on request for any issued invoice.

## How an invoice email is sent

1. **Route.** When an invoice is issued, the router queues `email.send` for customers on the email route, or `post.print` for customers on the post route.
2. **Prepare** (`email.send`, one transaction). The worker builds the message and writes a `delivery_attempt` (state **queued**) with everything that will be sent:
   - recipients: every customer contact with "receives invoices", or the addresses a person typed for a resend;
   - From and Reply-To;
   - subject and body, rendered from the template in the invoice language (English when that language has no template);
   - the template version;
   - the SHA-256 of the attached PDF. The attachment is the stored original (`documents.md`), never re-rendered.
3. **Send** (outside any transaction) through SMTP. Each message carries two tags so a bounce can be traced back to its attempt:
   - Message-ID `<attemptId@sender-domain>`;
   - envelope sender `bounces+<attemptId>@…` (VERP), from `MAIL_BOUNCE_ADDRESS`.
4. **Outcome:**
   - **sent**: the server's reply is kept. Earlier failed or bounced attempts for the same invoice are closed automatically.
   - **failed**: the server refused for good (5xx, for example a relay denied). There is no automatic retry; the attempt goes to the follow-up list.
   - Outage or 4xx: the job retries (outbox backoff) and reuses the same attempt and Message-ID, so what the customer gets never changes.
   - **failed** before sending: no sender is set up, or the customer has no invoice contact. The error says what to fix.

What was sent cannot be changed. A database trigger refuses changes to recipients, subject, body and attachment hash, and deletes are refused too. A resend is always a new attempt with its reason and the person who asked for it.

## Bounces

- **Bounce mailbox (IMAP).** When `IMAP_HOST` is set, the worker reads unseen messages every 15 minutes (`email.bounces` job, scheduled at worker start).
  - Each message goes through `parseBounce` (RFC 3464 fields: Action, Status, Final-Recipient, Diagnostic-Code), which finds the attempt by its VERP tag or the quoted Message-ID.
  - `failed` → **bounced**; `delayed` → **delayed** (a warning; a later "failed" still wins).
  - Messages that are not bounces (auto-replies, people writing back) are marked read but stay in the mailbox for a person.
- **By hand.** **Mark bounced** on a sent email, with a reason, for bounces read elsewhere.
- A bounce never changes the invoice's legal status (spec §5.3). It only puts the invoice on the follow-up list.

## Follow-up list ("Undelivered" tab)

The list shows attempts that are **failed**, **bounced** or **delayed**, plus emails still **queued** after 1 hour (stuck). Actions, each with a required reason and recorded in the audit log:
- **Send by email**, optionally to another address. The customer's contacts stay unchanged; fix them on the customer for future invoices.
- **Send by post**: adds the invoice to the print queue.
- **Close without sending**, for example "customer confirmed receipt by phone".

## Post

- `post.print` (post-route customers) or **Send by post** creates an attempt in state **to_print**.
- Someone prints the PDF, posts it and clicks **Printed and posted**. Printed counts as posted (decided 7 Dec 2026). Returned mail is handled with **Close without sending** plus a new attempt.

## Settings (Settings → Email)

- **Sender** (From address and name, Reply-To, BCC). A change is a maker-checker approval (`email_settings.change`):
  - a billing admin or the owner asks;
  - a different person approves under Approvals;
  - each approved change is a new row.
  - From and Reply-To must be on a domain listed in `MAIL_ALLOWED_DOMAINS`. List only domains with SPF, DKIM and DMARC in place, or invoices land in spam.
- **Templates** (HR, EN): plain text with `{{placeholders}}` from a fixed list. An unknown placeholder is refused when saved. Each save is a new version, audited. Subjects are forced onto one line.

## Server configuration (environment, never in the repository)

| Variable | Meaning |
|---|---|
| `MAIL_MODE` | `log` (default: messages are logged and kept in memory, nothing is sent; refused in production) or `smtp` |
| `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_SECURE` | Mail server. With `SMTP_SECURE=false`, STARTTLS is required; mail is never sent in clear text |
| `SMTP_USER`, `SMTP_PASSWORD` | SMTP account, if the server needs one |
| `MAIL_ALLOWED_DOMAINS` | Comma-separated sending domains |
| `MAIL_BOUNCE_ADDRESS` | e.g. `bounces@example.hr`. The mail server must deliver `bounces+anything@` to that mailbox (plus-addressing) |
| `IMAP_HOST`, `IMAP_PORT` (993), `IMAP_USER`, `IMAP_PASSWORD` | Bounce mailbox, TLS only. Optional |

## Troubleshooting

- **"No email sender is set up"**: approve a sender under Settings → Email, then use **Send by email** on the follow-up list.
- **Emails stay queued**: check that `erp-worker` runs (`journalctl -u erp-worker`), and look under MER → Parked jobs for `email.send` jobs with their last error. Log lines `outbox job will retry` show the SMTP error and a `correlationId`.
- **A bounce did not show up**:
  - check that the bounce reached the mailbox, and that the attempt's Message-ID domain is in `MAIL_ALLOWED_DOMAINS`;
  - the worker logs `bounce without our tag` for bounces it could not match;
  - use **Mark bounced** by hand.
- **What exactly did we send?** Open **Details** on the attempt. The PDF hash matches `GET /api/invoices/:id/documents`.

## API

| Method and path | Who | Purpose |
|---|---|---|
| `GET /api/settings/email` | all readers | Mode, sender, templates, allowed placeholders |
| `POST /api/settings/email/requests` | billing_admin, org_owner | Propose a sender change `{fromAddress, fromName, replyTo, bcc, reason}` |
| `PUT /api/settings/email/templates` | billing_admin, org_owner | Save a template `{language, subject, body}` |
| `GET /api/delivery/attempts?followUp=&state=&channel=&invoiceId=` | all readers | Attempts |
| `POST /api/invoices/:id/email` | operators | Send by email `{reason, recipients?}` |
| `POST /api/invoices/:id/post` | operators | Send by post `{reason}` |
| `POST /api/delivery/attempts/:id/printed` | operators | Printed and posted |
| `POST /api/delivery/attempts/:id/bounced` | operators | Mark bounced `{reason}` |
| `POST /api/delivery/attempts/:id/resolve` | operators | Close without sending `{resolution}` |
| `GET /api/invoices/:id/delivery` | all readers | MER state, MER calls, and email/post attempts |
