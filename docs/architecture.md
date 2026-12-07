# Architecture and repository plan

Status: proposal for Phase 1, 7 December 2026.
Source of truth: `erp-spec-v2.md` (sections 11 and 12) and the gap review. Section numbers below (for example §4.4) refer to the spec; C1–C7 and H1–H14 refer to gap-review findings, all of which are treated as requirements where they touch Phase 1.

Assumptions made while writing this plan are marked **[Assumption]**. Each one is cheap to change.

## 1. Goals that shape the design

| Requirement | Design answer |
|---|---|
| Money is exact (§4.5.1) | `decimal.js` in code, PostgreSQL `numeric` in the database, decimal **strings** in JSON. No `number` ever holds an amount. Rounding is explicit, per line, half-up to 2 places unless a rule says otherwise. |
| Gap-free yearly numbering, shared by invoice, storno and credit note (§4.4, C1, H1) | A `number_sequence` row per legal entity, series and calendar year, locked with `SELECT … FOR UPDATE` inside the finalize transaction. A rollback releases the number, so no gap. A unique index on (legal entity, year, premises, device, sequential number) is the last line of defence. |
| Immutable finalized invoices (§4.4, §4.6) | On finalize, the full canonical invoice (lines, tax decisions, buyer, bank account, template version, KPD version) is written to `invoice_snapshot` as JSONB with a SHA-256 hash. Database triggers reject `UPDATE`/`DELETE` on snapshots and on finalized invoice rows. Corrections are new linked documents. |
| Full, tamper-evident audit trail (§6, H11) | `audit_event` is append-only (trigger-enforced) and hash-chained per tenant: each row stores the hash of the previous row. A verify job recomputes the chain. Artifact hashes (PDF, XML) go into the audit payload. |
| Tenant isolation (acceptance 13) | `tenant_id` on every business table, plus PostgreSQL row-level security driven by `app.tenant_id`, set per request transaction. The application connects as a non-owner role, so RLS cannot be bypassed by a coding mistake. |
| Maker-checker, no self-approval (§3, C5, C6, M13) | One generic `approval_request` table for high-impact changes (bank accounts, numbering formats, approval bands, catalogue tax/KPD/price, group-to-role mapping, email sender). The change is stored as a proposed payload and applied only when a different user approves. Enforced in the service layer and by a database check (`approved_by <> requested_by`). |
| No duplicate legal documents (§5.2, §9) | Transactional outbox: every external effect (MER send, email, mark-paid) is an `outbox_message` row written in the same transaction as the business change, with a deterministic idempotency key. Workers deliver at least once; providers are queried before any resend after a timeout. |
| Own tax engine with approved scenarios (§4.5.1, C7) | Pure TypeScript rules engine in `packages/domain`, rules stored as versioned, effective-dated data. Each country has an approved scenario table that runs as automated tests in CI. Unknown cases return `REVIEW_REQUIRED`, never zero tax. |
| MER responsibility stays with us (C2, C3) | Daily reconciliation job comparing our documents with MER statuses, alerts on anything not fiscalized in time, and a compliance calendar check before month close for unreported payments and rejections. |
| 10× scale (§1, §9) | Stateless API, horizontally scalable workers, invoice runs partitioned per customer and resumable. 3,000 invoices a month is small for PostgreSQL; the design does not need sharding. |

## 2. Stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) end to end | One language for domain logic shared by API, worker and UI previews. |
| Backend | NestJS on Node.js 22 LTS | Modules, DI and guards fit a large, role-heavy business app. |
| Database | PostgreSQL 16 | `numeric`, JSONB snapshots, RLS, row locks for numbering. |
| Data access | Kysely (typed SQL builder) + plain SQL migrations | SQL stays reviewable; no ORM magic around money or locks. **[Assumption]** |
| Queues | The PostgreSQL outbox table, worked by `erp-worker` (`FOR UPDATE SKIP LOCKED`, leases, retries with backoff, delayed jobs) | *(changed in PR 13)* One place to look when something did not go out, one less service to install, back up and harden. At a few thousand documents a month this is far below what PostgreSQL handles. Redis/BullMQ can be added later if volume ever needs it. |
| Frontend | React 19 + TypeScript + Vite, TanStack Query, React Router | Screens follow the approved clickable mockups. |
| i18n | Resource bundles (HR, EN) shared by UI, PDF and email | New language packs without code changes (acceptance 14). |
| PDF | `pdfmake` (pure JavaScript, embedded Noto Sans with Croatian diacritics) for the Phase 1 fixed layouts | No headless browser to install and confine under SELinux. Phase 2 HTML templates will need Chromium; decide then. **[Assumption]** |
| Payment QR | `bwip-js` (pure JS) for HUB3 PDF417 and EPC QR | No native dependencies. |
| UBL 2.1 | `xmlbuilder2` for generation; XSD and Croatian CIUS schematron validation in CI and before submit | |
| Email | `nodemailer` over SMTP; bounce mailbox read with `imapflow`, DSN parsing, VERP return path per delivery attempt | Own mail server or SMTP (§4.7). |
| Archive | S3-compatible API with object lock (`@aws-sdk/client-s3`); filesystem driver for development | Write-once, 11 years (H11). Provider stays configurable. |
| Auth | Microsoft Entra ID, OIDC authorization code + PKCE (`openid-client`), server-side sessions in PostgreSQL | §6. |
| Tests | Vitest (unit), integration tests against a real PostgreSQL, Playwright for a few end-to-end flows | |
| Deployment | Ansible, Rocky Linux 9, systemd, SELinux enforcing, no containers | §7. |

## 3. Repository layout

```
erp/
├── apps/
│   ├── api/                 NestJS application
│   │   ├── src/
│   │   │   ├── main.ts          HTTP entry point
│   │   │   ├── worker.ts        Queue worker entry point (same code, other systemd unit)
│   │   │   ├── infra/           db (Kysely, tenant transaction), queue, archive, mail, config
│   │   │   ├── auth/            Entra OIDC, sessions, break-glass, RBAC guards
│   │   │   ├── audit/           hash-chained audit log
│   │   │   ├── approvals/       generic maker-checker
│   │   │   ├── tenancy/         tenant, legal entity, seller bank accounts, settings
│   │   │   ├── catalog/         items, translations, prices, KPD, meters
│   │   │   ├── customers/       customers, billing accounts, contacts, bank assignment
│   │   │   ├── contracts/       contracts, subscriptions, customer PO references
│   │   │   ├── tax/             tax rule storage, review queue (engine lives in domain)
│   │   │   ├── usage/           ingestion API, quarantine, file import
│   │   │   ├── billing/         invoice runs, preview, approval, finalize, numbering
│   │   │   ├── documents/       PDF, UBL, templates, translations
│   │   │   ├── delivery/        MER adapter, email, print/post, outbox workers
│   │   │   ├── corrections/     storno, credit notes, cancel-and-reissue
│   │   │   ├── payments/        manual payments, allocation, WHT gross-up claims
│   │   │   ├── payables/        MER inbox, manual supplier invoices, approval, rejection
│   │   │   ├── compliance/      MER reconciliation, compliance calendar, bookkeeper package
│   │   │   └── reports/         overdue list, usage reconciliation
│   │   ├── migrations/      0001_*.sql … forward-only SQL migrations
│   │   └── test/            integration tests (real PostgreSQL)
│   └── web/                 React + Vite single-page app
├── packages/
│   ├── domain/              Pure business logic, no I/O: money, rounding, tax engine,
│   │                        rating, invoice builder, split rules, numbering formats,
│   │                        OIB/IBAN/VAT checks, payment reference, QR payloads
│   ├── ubl/                 Croatian UBL 2.1 serializer and parser (pure)
│   └── contracts/           Shared API types and zod schemas used by api and web
├── deploy/
│   └── ansible/             Inventories (demo, test, production), roles, playbooks
├── docs/
│   ├── architecture.md      This file
│   └── adr/                 Short decision records
└── .github/workflows/       CI: lint, type-check, unit, integration, tax scenarios
```

The API and the worker are one codebase with two entry points, so domain rules can never drift between them. `packages/domain` has no dependency on NestJS, the database or the network; that keeps the tax engine, rating and invoice arithmetic fully unit-testable and lets the web app show the same calculation on previews.

## 4. Core data model (Phase 1)

Every table below has `tenant_id`, and RLS restricts it. Amounts are `numeric(19,4)` for unit prices and quantities and `numeric(19,2)` for rounded money. Times are `timestamptz` (UTC); business dates are `date`.

- **Tenancy:** `tenant`, `legal_entity` (OIB, VAT ID, address, premises and device labels), `seller_bank_account` (closed list: PBZ, Erste), `setting` (effective-dated key/value with approval).
- **Identity:** `app_user`, `entra_group_role` (group-to-role map), `user_role` (break-glass only), `session`, `break_glass_account`.
- **Control:** `audit_event` (hash chain), `approval_request`.
- **Catalogue:** `catalog_item` (code, unit, tax category, service class own/resold, WHT type licence/service, grouping category, sales channel), `catalog_item_translation`, `price_version`, `kpd_mapping` (code, KPD version, valid from/to, approval), `meter_definition`, `rating_rule_version`.
- **Customers:** `customer` (type, country, OIB/VAT ID, VIES evidence, language, currency, payment terms, delivery route, assigned receiving bank account, split profile), `billing_account`, `customer_contact`, `customer_po_reference`.
- **Contracts:** `contract`, `subscription`, `subscription_item` (quantity, price override, discount, proration policy), `one_time_charge`.
- **Usage:** `api_client` (hashed keys, scopes), `usage_event` (unique per tenant + source + event_id), `usage_snapshot`, `usage_quarantine`, `rated_charge`.
- **Tax:** `tax_rule_version` (country, service class, customer type, treatment, rate, wording keys, approval), `tax_review_item`.
- **Billing:** `invoice_run`, `invoice_group` (split pair), `invoice` (draft → approved → finalized), `invoice_line`, `invoice_tax_line`, `invoice_snapshot` (immutable), `number_sequence`, `numbering_format_version`.
- **Documents:** `document_artifact` (PDF/XML, archive key, SHA-256, renderer and template version), `translation_resource`, `template_setting`.
- **Delivery:** `outbox_message`, `delivery_attempt` (channel, state, provider reference, rendered email snapshot), `provider_document` (MER ElectronicID, raw status), `status_event`.
- **Corrections:** `invoice` rows of type storno (384/P10) and credit note (381/P9), linked to the original with `corrects_invoice_id`.
- **Payments:** `payment`, `payment_allocation`, `short_payment_claim` (reason: WHT, bank charge, FX, dispute, unknown; gross-up claim status), `residence_certificate`.
- **Payables:** `supplier`, `supplier_bank_account` (approved IBAN), `supplier_invoice`, `supplier_invoice_line`, `supplier_invoice_event`.
- **Compliance:** `compliance_check_run`, `bookkeeper_package`.

## 5. Key flows

**Invoice run (§4.4).** Prepare collects subscriptions, one-time charges and rated usage for the period → the domain invoice builder produces lines → the tax engine decides each line → split rules form groups → preview with validation issues (missing KPD, translation, bank account, tax review, usage deltas over 50 % (H12)) → approval by a second user → finalize in one transaction per group: allocate numbers, build payment references, write snapshots, write outbox messages. PDF and UBL rendering run in the worker from the snapshot only, so a re-render can never differ from what was finalized.

**MER outbound (§5.2, H13).** Outbox → worker builds UBL from the snapshot → validate → submit with idempotency key → store ElectronicID and raw response → poll status with backoff. On timeout, query by document identity before any resend. A MER outage leaves finalized invoices queued; alerts fire after a configurable delay.

**MER inbound (§5.2).** Scheduled inbox poll with an overlap window → dedupe by ElectronicID → store original XML in the archive → parse → supplier invoice work item → duplicate check → approval (never by the person who entered it) → reject with reason through MER when needed.

**Payments (§4.7, H3, H4, C4).** Manual entry → allocation (services invoice of a split pair first, so a WHT shortfall lands on the licence invoice; editable with audit) → a short payment requires a reason → WHT reason opens a gross-up claim on any invoice, not only licence invoices → mark-paid message to MER through the outbox.

## 6. Security

- Entra ID OIDC with PKCE; sessions are server-side rows referenced by an `HttpOnly; Secure; SameSite=Lax` cookie, 8-hour absolute lifetime **[Assumption]**. Mutating requests also require a CSRF header token.
- Roles come only from Entra group membership mapped in settings; no mapped group means no access. Finance and admin roles require an MFA `amr` claim.
- Break-glass local admins use a password plus TOTP; every sign-in raises an alert and an audit event.
- Usage API: tenant-scoped API keys (hashed with a per-key salt), limited to meters and source applications; the tenant comes from the key, never from the payload.
- Secrets (MER, SMTP, OIDC client secret, archive keys) come from environment files written by Ansible Vault; nothing secret is committed. MER demo credentials are configured per environment, and production refuses the demo endpoint (M11).
- A local development login exists only when `NODE_ENV=development` and `AUTH_DEV_LOGIN=true`; the production build refuses to start with it enabled.

## 7. Deployment

Rocky Linux 9 **[Assumption: default distribution]**, SELinux enforcing, firewalld, no containers. Ansible roles: `base` (CIS hardening, chrony, auditd, dnf-automatic, SSH), `postgresql` (PGDG packages, TLS, WAL archiving, base backups), `nodejs` (NodeSource or AppStream module), `erp_app` (release directories, systemd units `erp-api` and `erp-worker` with sandboxing, migrations as a separate tagged step, symlink switch and rollback), `nginx` (TLS reverse proxy, static web build), `openscap` (scan after every run). Inventories: `demo`, `test`, `production`.

## 8. Pull request sequence

Each PR is small enough to review in one sitting and keeps `main` green.

1. **This plan** (docs only).
2. **Monorepo foundation:** pnpm workspaces, TypeScript strict, ESLint, Vitest, CI, API health endpoint, web shell, `packages/domain` with money and rounding.
3. **Database foundation:** migration runner, tenancy, users, audit hash chain, approval requests, RLS, tenant transaction middleware.
4. **Authentication and roles:** Entra OIDC, sessions, group-to-role mapping, MFA check, break-glass, RBAC guards, development login.
5. **Catalogue:** items, translations, price versions, KPD mappings, WHT type, maker-checker on sensitive fields; UI screens.
6. **Customers:** customers, billing accounts, contacts, OIB/VAT/IBAN validation, seller bank accounts and per-customer assignment with maker-checker; UI screens.
7. **Tax engine:** rules as data, scenario tables for the nine countries (mock rates pending adviser approval), review queue.
8. **Contracts and subscriptions:** recurring and one-time charges, discounts, proration, PO references.
9. **Invoice run:** builder, split groups, preview and validations, approval, numbering, payment reference, snapshots.
10. **Documents:** PDF fixed layouts HR/EN, payment QR, translation block/fallback, archive.
11. **Croatian UBL 2.1** serializer with KPD, storno 384/P10, credit note 381/P9, validation.
12. **MER adapter and outbox:** demo environment and mock server, status polling, reconciliation.
13. **Email delivery and bounces;** print and mark posted.
14. **Corrections:** storno, credit note, cancel and reissue.
15. **Payments, allocation and WHT gross-up claims;** mark-paid to MER; residence certificates; overdue list.
16. **Usage API and rating:** events, snapshots, meters, tiers, allowances, VaaS, file import.
17. **Supplier invoices:** MER inbox, manual entry, approval and rejection, IBAN hold.
18. **Compliance and hand-off:** compliance calendar, MER reconciliation, bookkeeper package, SI/VIES report (H7).
19. **Ansible deployment and hardening.**

## 9. Open points that do not block the build

These come from the gap review and stay configurable until answered: whether numbering formats may change mid-year (C1), whether international invoices share the MER sequence (H1), bank-charge policy (H3), proration and refund policy (H5), advance invoices (M2), and final tax rules and KPD codes (C7). Real MER credentials are never stored in the repository; development uses a mock MER server and, when credentials are provided through the environment, the MER demo endpoint.
