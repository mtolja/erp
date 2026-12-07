# Customers and bank accounts

Code: `apps/api/src/customers/`, `apps/api/src/bank-accounts/`, `packages/domain/src/parties/`, `apps/web/src/pages/customers/`. Spec §4.1, §4.7; gap review C5, H7, H14.

## Customer record

- **Number** `K-00001`, from a per-tenant counter.
- **Tax identity by country** (checked in `packages/domain/src/parties/customer-checks.ts`):
  - Croatia: OIB with a valid check digit; the VAT ID is `HR` + OIB and is filled in automatically.
  - Other EU (Slovenia at launch): VAT ID, checked in **VIES**. The result, consultation number and time are stored as evidence for reverse charge (H7). Changing the VAT ID resets the check.
  - Outside the EU: local tax number.
  An OIB can belong to only one customer.
- **Defaults from the country** (`customerDefaults`): Croatia → Croatian, MER; elsewhere → English, email; the seven WHT countries (RS, XK, BA, MK, TR, AL, ME) → two-invoice split. All can be changed.
- **Billing accounts**: a customer has one or more. The account **code** is what product platforms send as `account_id` to the usage API. The first account is created with the customer, using the customer number as its code unless another is given.
- **Contacts**: contacts marked "receives invoices" get invoice emails; such a contact needs an email address.

## Changes that need a second person

| Change | Approvers | Why |
|---|---|---|
| Add or deactivate one of our receiving bank accounts | finance approver, owner | Bank-detail fraud (C5) |
| Assign a receiving account to a customer | finance approver, owner | Same; the approver sees the old and new IBAN |
| Switch a customer between one invoice and the WHT split, with an effective date | finance approver, tax manager, owner | Spec §4.4 |

Our receiving accounts may only be at **PBZ or Erste** (closed list in `bank-accounts/seller-banks.ts`, with BIC and IBAN bank code). The IBAN checksum and that the bank code belongs to the chosen bank are both checked. An account still assigned to customers cannot be deactivated. Approved bank changes write audit events with `notifyFinance: true`, which the notification job (with the background worker) will turn into emails to finance.

## Readiness

Every customer shows what still stops invoicing (H14): blocked, no receiving bank account, no active billing account, email delivery without an invoice contact, consumer customer, country without a tax pack, EU VAT ID not valid in VIES, Croatian customer not on MER. The invoice run will repeat these checks and block finalization.

## Configuration

`VIES_ENABLED` (default `true`): set `false` for offline development; checks then return "unavailable".

## Runbook

**"The OIB check digit is wrong".** The last digit doesn't match the other ten. Ask the customer for their OIB again or look it up in the court register; don't guess.

**"Customer K-… already has this OIB" (`duplicate_oib`).** The company already exists. Use that customer and add a billing account to it if a separate invoice stream is needed.

**VIES says "unavailable".** VIES or a member-state service is down, or the server can't reach `ec.europa.eu` (check the firewall/proxy). Try again later; the customer stays "not ready" until the check succeeds.

**VIES says "invalid".** The VAT ID isn't registered for intra-EU trade. Ask the customer; until it is valid, reverse charge can't be applied.

**"The account is in EUR but the customer is invoiced in …".** The receiving account's currency must match the customer's invoice currency.

**"customers still pay into this account" (`account_in_use`).** Reassign those customers first (each needs approval), then deactivate.

**Who changed a customer's bank account?** Customer page → History. The entry `customer.bank_account_assigned` shows old and new account and the approval ID.
