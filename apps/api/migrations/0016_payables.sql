-- 0016 Suppliers and received supplier invoices (spec §4.5.2, phase 1C; gap review C3, C5, H9).
--
-- Phase 1 has no procurement: supplier invoices are captured (MER inbox or manual entry/upload),
-- checked, approved by a second person or rejected (reported through MER), and marked paid by
-- hand. The received document is kept byte for byte and never changes.

CREATE TABLE supplier (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  name               text NOT NULL CHECK (length(trim(name)) > 0),
  country            text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  oib                text CHECK (oib IS NULL OR oib ~ '^\d{11}$'),
  vat_id             text,
  tax_id             text,
  street             text,
  postal_code        text,
  city               text,
  -- Email domains allowed to send this supplier's invoices to the AP inbox (gap review H9).
  email_domains      text[] NOT NULL DEFAULT '{}',
  payment_terms_days integer NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 365),
  default_cost_center text,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
  created_by         uuid REFERENCES app_user(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX supplier_oib ON supplier (tenant_id, oib) WHERE oib IS NOT NULL;
CREATE UNIQUE INDEX supplier_vat ON supplier (tenant_id, vat_id) WHERE vat_id IS NOT NULL;

-- Approved bank details. Rows are added only by an approved request (maker-checker, C5) and ended,
-- never edited, so the history of who approved which IBAN stays.
CREATE TABLE supplier_bank_account (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  supplier_id  uuid NOT NULL REFERENCES supplier(id),
  iban         text NOT NULL CHECK (iban ~ '^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$'),
  -- How the IBAN was verified, e.g. "Called Ana Horvat on +385 1 ... from the contract".
  verification text NOT NULL,
  approval_id  uuid NOT NULL REFERENCES approval_request(id),
  valid_from   timestamptz NOT NULL DEFAULT now(),
  ended_at     timestamptz,
  ended_reason text
);
CREATE INDEX supplier_bank_account_supplier ON supplier_bank_account (supplier_id);

CREATE TABLE supplier_invoice (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id),
  source                text NOT NULL CHECK (source IN ('mer', 'upload', 'email')),
  supplier_id           uuid REFERENCES supplier(id),
  -- MER
  mer_electronic_id     bigint,
  mer_status_id         integer,
  mer_status_name       text,
  -- As the supplier wrote it (MER documents), for matching and evidence.
  sender_name           text,
  sender_tax_id         text,
  document_type         text NOT NULL DEFAULT 'invoice' CHECK (document_type IN ('invoice', 'credit_note')),
  number                text,
  issue_date            date,
  due_date              date,
  delivery_period       text,
  currency              text CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  net_total             numeric(19, 2),
  vat_total             numeric(19, 2),
  total                 numeric(19, 2),
  tax_breakdown         jsonb NOT NULL DEFAULT '[]',
  lines                 jsonb NOT NULL DEFAULT '[]',
  iban                  text,
  payment_reference     text,
  po_reference          text,
  -- Our coding: how input VAT is treated and where the cost goes.
  tax_treatment         text CHECK (tax_treatment IS NULL OR tax_treatment IN ('domestic_vat', 'reverse_charge_eu', 'import_non_eu', 'no_vat')),
  cost_center           text,
  description           text,
  -- draft: manual entry not finished; received: complete, checks shown; in_approval: waiting for
  -- the second person; approved; rejected; paid.
  state                 text NOT NULL DEFAULT 'received' CHECK (state IN ('draft', 'received', 'in_approval', 'approved', 'rejected', 'paid')),
  checks                jsonb NOT NULL DEFAULT '[]',
  -- A hold stops approval until someone other than the person who entered it releases it.
  hold_reason           text,
  hold_released_by      uuid REFERENCES app_user(id),
  hold_released_at      timestamptz,
  hold_release_note     text,
  entered_by            uuid REFERENCES app_user(id),
  received_at           timestamptz NOT NULL DEFAULT now(),
  approval_id           uuid REFERENCES approval_request(id),
  approved_at           timestamptz,
  rejected_at           timestamptz,
  rejected_by           uuid REFERENCES app_user(id),
  rejection_reason      text,
  rejection_reason_type text CHECK (rejection_reason_type IS NULL OR rejection_reason_type IN ('N', 'U', 'O')),
  -- Croatian e-invoices: the rejection goes to the Tax Administration through MER by a deadline (C3).
  rejection_report      text CHECK (rejection_report IS NULL OR rejection_report IN ('queued', 'reported', 'failed', 'not_needed')),
  rejection_report_due  date,
  rejection_reported_at timestamptz,
  rejection_report_error text,
  paid_on               date,
  paid_reference        text,
  paid_by               uuid REFERENCES app_user(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, mer_electronic_id),
  CHECK (source <> 'mer' OR mer_electronic_id IS NOT NULL),
  CHECK (state <> 'rejected' OR (rejection_reason IS NOT NULL AND rejected_at IS NOT NULL)),
  CHECK (state <> 'paid' OR paid_on IS NOT NULL)
);
CREATE INDEX supplier_invoice_state ON supplier_invoice (tenant_id, state, received_at DESC);
CREATE INDEX supplier_invoice_dup ON supplier_invoice (tenant_id, supplier_id, number);
CREATE TRIGGER supplier_invoice_touch BEFORE UPDATE ON supplier_invoice FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- The amounts, dates and parties of an invoice in approval or later never change; a wrong invoice
-- is rejected and the supplier sends a new one.
CREATE FUNCTION supplier_invoice_keep_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state NOT IN ('draft', 'received') AND
     (NEW.supplier_id, NEW.number, NEW.issue_date, NEW.due_date, NEW.currency, NEW.net_total, NEW.vat_total, NEW.total, NEW.iban, NEW.tax_treatment, NEW.cost_center, NEW.lines, NEW.tax_breakdown)
     IS DISTINCT FROM (OLD.supplier_id, OLD.number, OLD.issue_date, OLD.due_date, OLD.currency, OLD.net_total, OLD.vat_total, OLD.total, OLD.iban, OLD.tax_treatment, OLD.cost_center, OLD.lines, OLD.tax_breakdown) THEN
    RAISE EXCEPTION 'supplier invoice % is % and its content cannot change', OLD.id, OLD.state USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_invoice_content BEFORE UPDATE ON supplier_invoice FOR EACH ROW EXECUTE FUNCTION supplier_invoice_keep_content();

-- The received file (MER XML, uploaded PDF or image, email attachment), byte for byte.
CREATE TABLE supplier_document (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  supplier_invoice_id uuid NOT NULL REFERENCES supplier_invoice(id),
  file_name           text NOT NULL,
  media_type          text NOT NULL,
  sha256              text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes               bytea NOT NULL,
  created_by          uuid REFERENCES app_user(id),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX supplier_document_invoice ON supplier_document (supplier_invoice_id);
CREATE TRIGGER supplier_document_immutable BEFORE UPDATE OR DELETE ON supplier_document FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Where the MER inbox poll got to, so an outage never loses a document (overlap window on resume).
CREATE TABLE mer_inbox_cursor (
  tenant_id     uuid PRIMARY KEY REFERENCES tenant(id),
  polled_until  timestamptz NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- MER calls about received invoices are logged like the outbound ones.
ALTER TABLE provider_call ADD COLUMN supplier_invoice_id uuid REFERENCES supplier_invoice(id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier', 'supplier_bank_account', 'supplier_invoice', 'supplier_document', 'mer_inbox_cursor'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON supplier, supplier_invoice, mer_inbox_cursor TO erp_app;
GRANT SELECT, INSERT ON supplier_document TO erp_app;
GRANT SELECT, INSERT ON supplier_bank_account TO erp_app;
GRANT UPDATE (ended_at, ended_reason) ON supplier_bank_account TO erp_app;
