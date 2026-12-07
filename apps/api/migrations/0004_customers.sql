-- 0004 Customers, billing accounts, contacts and seller bank accounts (spec §4.1, §4.7; gap review C5, H14).
--
-- Bank details are the main fraud risk (gap review C5): seller accounts come from a closed list of
-- banks, and both adding a seller account and assigning one to a customer need a second person.

CREATE TABLE seller_bank_account (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  legal_entity_id  uuid NOT NULL REFERENCES legal_entity(id),
  bank             text NOT NULL CHECK (bank IN ('PBZ', 'ERSTE')),
  iban             text NOT NULL CHECK (iban ~ '^HR[0-9]{19}$'),
  bic              text NOT NULL,
  currency         char(3) NOT NULL DEFAULT 'EUR',
  label            text NOT NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  approval_id      uuid REFERENCES approval_request(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, iban)
);

CREATE TABLE customer (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                   uuid NOT NULL REFERENCES tenant(id),
  number                      text NOT NULL,                 -- our customer number, e.g. K-00042
  legal_name                  text NOT NULL CHECK (length(trim(legal_name)) > 0),
  customer_type               text NOT NULL DEFAULT 'business' CHECK (customer_type IN ('business', 'consumer')),
  country                     char(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  oib                         char(11) CHECK (oib ~ '^[0-9]{11}$'),
  vat_id                      text,
  tax_id                      text,                          -- local tax number outside the EU
  street                      text NOT NULL,
  postal_code                 text NOT NULL,
  city                        text NOT NULL,
  language                    text NOT NULL CHECK (language ~ '^[a-z]{2}$'),
  currency                    char(3) NOT NULL DEFAULT 'EUR',
  payment_terms_days          integer NOT NULL DEFAULT 15 CHECK (payment_terms_days BETWEEN 0 AND 365),
  delivery_route              text NOT NULL CHECK (delivery_route IN ('mer', 'email', 'post')),
  -- Our account the customer pays into (spec §4.1: set per customer). Changed only via approval.
  receiving_bank_account_id   uuid REFERENCES seller_bank_account(id),
  -- One combined invoice, or the WHT split into services and licences (spec §4.4). Changed only via approval.
  split_profile               text NOT NULL DEFAULT 'combined' CHECK (split_profile IN ('combined', 'wht_split')),
  split_profile_from          date,
  -- Latest VIES result for EU VAT IDs (gap review H7: evidence for reverse charge).
  vies_status                 text NOT NULL DEFAULT 'not_checked' CHECK (vies_status IN ('not_checked', 'valid', 'invalid', 'unavailable')),
  vies_checked_at             timestamptz,
  vies_reference              text,
  vies_name                   text,
  status                      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
  notes                       text,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number),
  CONSTRAINT hr_customer_has_oib CHECK (country <> 'HR' OR customer_type <> 'business' OR oib IS NOT NULL)
);
CREATE UNIQUE INDEX customer_oib_unique ON customer (tenant_id, oib) WHERE oib IS NOT NULL;
CREATE INDEX customer_name ON customer (tenant_id, lower(legal_name));
CREATE TRIGGER customer_touch BEFORE UPDATE ON customer FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- A customer can have several billing accounts (spec §4.1). The code is what product platforms
-- send as account_id in the usage API.
CREATE TABLE billing_account (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  customer_id  uuid NOT NULL REFERENCES customer(id),
  code         text NOT NULL CHECK (code ~ '^[A-Za-z0-9_.:-]{2,64}$'),
  name         text NOT NULL,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX billing_account_customer ON billing_account (customer_id);

CREATE TABLE customer_contact (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  customer_id        uuid NOT NULL REFERENCES customer(id),
  name               text NOT NULL,
  email              text CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone              text,
  receives_invoices  boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_contact_has_email CHECK (NOT receives_invoices OR email IS NOT NULL)
);
CREATE INDEX customer_contact_customer ON customer_contact (customer_id);

-- Customer numbers come from a counter per tenant, so they are short and readable.
CREATE TABLE customer_number_counter (
  tenant_id  uuid PRIMARY KEY REFERENCES tenant(id),
  last_value integer NOT NULL DEFAULT 0
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['seller_bank_account', 'customer', 'billing_account', 'customer_contact', 'customer_number_counter'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON seller_bank_account TO erp_app;
GRANT UPDATE (status) ON seller_bank_account TO erp_app;
GRANT SELECT, INSERT, UPDATE ON customer, billing_account, customer_number_counter TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON customer_contact TO erp_app;
