-- 0007 Invoice runs and invoice documents (spec §4.4 steps 1-2: prepare and preview).
--
-- A run is one billing month for the legal entity. Calculating it writes PREVIEW invoices: no
-- number, freely thrown away and rebuilt when source data changes (users fix the source, never
-- the lines). Approval, numbering and the frozen snapshot come with finalization (next migration).

CREATE TABLE invoice_run (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  billing_month  text NOT NULL CHECK (billing_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  invoice_date   date NOT NULL,
  status         text NOT NULL DEFAULT 'calculated' CHECK (status IN ('calculated', 'pending_approval', 'finalized', 'cancelled')),
  calculated_at  timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES app_user(id),
  approval_id    uuid REFERENCES approval_request(id),
  finalized_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
-- One live run per month, so nothing is billed twice from two parallel runs.
CREATE UNIQUE INDEX invoice_run_month_live ON invoice_run (tenant_id, billing_month) WHERE status <> 'cancelled';
CREATE TRIGGER invoice_run_touch BEFORE UPDATE ON invoice_run FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE invoice (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id),
  run_id                uuid REFERENCES invoice_run(id),
  -- The documents of one split group share this id (spec §4.4: reconcile them together).
  group_id              uuid NOT NULL,
  kind                  text NOT NULL CHECK (kind IN ('combined', 'licences', 'services')),
  document_type         text NOT NULL DEFAULT 'invoice' CHECK (document_type IN ('invoice', 'credit_note', 'storno')),
  status                text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'issued')),
  customer_id           uuid NOT NULL REFERENCES customer(id),
  billing_account_id    uuid NOT NULL REFERENCES billing_account(id),
  contract_id           uuid REFERENCES contract(id),
  currency              text NOT NULL,
  language              text NOT NULL,
  invoice_date          date NOT NULL,
  due_date              date NOT NULL,
  service_period_start  date NOT NULL,
  service_period_end    date NOT NULL,
  contract_number       text,
  po_number             text,
  line_net_total        numeric(19, 2) NOT NULL,
  tax_total             numeric(19, 2) NOT NULL,
  grand_total           numeric(19, 2) NOT NULL,
  -- [{category, rate, exemptionCode, taxableAmount, taxAmount}] per EN 16931 BG-23.
  tax_breakdown         jsonb NOT NULL,
  -- [{discountId, label, total, capped}] invoice-level discounts applied.
  discounts             jsonb NOT NULL DEFAULT '[]',
  -- Legal sentences to print, already in the invoice language: [{key, text}].
  legal_texts           jsonb NOT NULL DEFAULT '[]',
  -- Preview problems: [{severity: block|warn, code, message}]. A run with a block cannot be approved.
  problems              jsonb NOT NULL DEFAULT '[]',
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invoice_run_idx ON invoice (run_id);
CREATE INDEX invoice_customer_idx ON invoice (tenant_id, customer_id);

CREATE TABLE invoice_line (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id),
  invoice_id            uuid NOT NULL REFERENCES invoice(id) ON DELETE CASCADE,
  position              integer NOT NULL CHECK (position > 0),
  source_type           text NOT NULL CHECK (source_type IN ('recurring', 'one_time', 'usage')),
  contract_line_id      uuid REFERENCES contract_line(id),
  one_time_charge_id    uuid REFERENCES one_time_charge(id),
  item_id               uuid NOT NULL REFERENCES catalog_item(id),
  item_code             text NOT NULL,
  name                  text NOT NULL,
  note                  text NOT NULL DEFAULT '',
  unit_code             text NOT NULL,
  quantity              numeric(19, 6) NOT NULL,
  unit_price            numeric(19, 6) NOT NULL,
  -- Share of the period charged (proration), e.g. 0.5.
  fraction              numeric(12, 10) NOT NULL DEFAULT 1,
  gross_amount          numeric(19, 2) NOT NULL,
  line_discount_percent numeric(7, 4),
  line_discount_amount  numeric(19, 2) NOT NULL DEFAULT 0,
  net_amount            numeric(19, 2) NOT NULL,
  invoice_discount      numeric(19, 2) NOT NULL DEFAULT 0,
  taxable_amount        numeric(19, 2) NOT NULL,
  service_period_start  date NOT NULL,
  service_period_end    date NOT NULL,
  explanation           text NOT NULL,
  wht_type              text NOT NULL,
  vat_category          text CHECK (vat_category IN ('S', 'AE', 'E', 'Z', 'O')),
  vat_rate              numeric(7, 4),
  exemption_code        text,
  -- The full tax decision, with the facts it relied on (spec §4.5.1 evidence).
  tax_decision          jsonb NOT NULL,
  kpd_code              text,
  UNIQUE (invoice_id, position)
);
CREATE INDEX invoice_line_invoice ON invoice_line (invoice_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoice_run', 'invoice', 'invoice_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

-- Issued invoices can never change or disappear (spec §4.4 step 7). Previews can be deleted and rebuilt.
CREATE FUNCTION invoice_protect_issued() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status = 'issued' THEN
    RAISE EXCEPTION 'Issued invoice % cannot be deleted; issue a correction document', OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'issued' THEN
    RAISE EXCEPTION 'Issued invoice % cannot be changed; issue a correction document', OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER invoice_issued_immutable BEFORE UPDATE OR DELETE ON invoice FOR EACH ROW EXECUTE FUNCTION invoice_protect_issued();

CREATE FUNCTION invoice_line_protect_issued() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text;
BEGIN
  SELECT status INTO parent_status FROM invoice WHERE id = COALESCE(OLD.invoice_id, NEW.invoice_id);
  IF parent_status = 'issued' THEN
    RAISE EXCEPTION 'Lines of an issued invoice cannot change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER invoice_line_issued_immutable BEFORE INSERT OR UPDATE OR DELETE ON invoice_line FOR EACH ROW EXECUTE FUNCTION invoice_line_protect_issued();

GRANT SELECT, INSERT, UPDATE ON invoice_run TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice, invoice_line TO erp_app;
