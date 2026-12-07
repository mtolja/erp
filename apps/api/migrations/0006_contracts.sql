-- 0006 Contracts: recurring subscription lines, one-time charges, invoice-level discounts and the
-- customer's contract / PO reference for the invoice header (spec §4.2, §4.4.1, phase 1A).
--
-- A contract is a draft until a second person approves it. After that its lines are never edited:
-- a quantity change ends the old line and starts a new one, so every invoiced period can be traced
-- back to the exact line, price and discount that produced it.

CREATE TABLE contract (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  customer_id        uuid NOT NULL REFERENCES customer(id),
  billing_account_id uuid NOT NULL REFERENCES billing_account(id),
  -- The contract number as agreed with the customer (e.g. UG-LUMEN-2026); printed on the invoice.
  number             text NOT NULL CHECK (number ~ '^\S.{0,59}$'),
  title              text NOT NULL DEFAULT '',
  currency           text NOT NULL DEFAULT 'EUR' CHECK (currency ~ '^[A-Z]{3}$'),
  start_date         date NOT NULL,
  end_date           date,
  billing_frequency  text NOT NULL DEFAULT 'month' CHECK (billing_frequency IN ('month', 'quarter', 'year')),
  proration          text NOT NULL DEFAULT 'daily' CHECK (proration IN ('daily', 'none')),
  -- Customer purchase order reference for the invoice header (Phase 1); the full PO register is Phase 2.
  po_number          text CHECK (po_number IS NULL OR length(trim(po_number)) BETWEEN 1 AND 60),
  po_valid_to        date,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'ended')),
  approval_id        uuid REFERENCES approval_request(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number),
  CHECK (end_date IS NULL OR end_date >= start_date),
  CHECK (status = 'draft' OR approval_id IS NOT NULL)
);
CREATE INDEX contract_customer ON contract (tenant_id, customer_id);
CREATE TRIGGER contract_touch BEFORE UPDATE ON contract FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE contract_line (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  contract_id      uuid NOT NULL REFERENCES contract(id),
  item_id          uuid NOT NULL REFERENCES catalog_item(id),
  quantity         numeric(19, 6) NOT NULL CHECK (quantity > 0),
  -- Price per unit per contract billing period; NULL = the catalogue price valid at each period start.
  unit_price       numeric(19, 6) CHECK (unit_price IS NULL OR unit_price >= 0),
  discount_percent numeric(7, 4) CHECK (discount_percent IS NULL OR (discount_percent > 0 AND discount_percent <= 100)),
  start_date       date NOT NULL,
  end_date         date,
  -- Extra text printed under the item name, e.g. "Team Zagreb".
  note             text NOT NULL DEFAULT '',
  -- The last day already invoiced (set by the invoice run). A line may not end before it.
  billed_through   date,
  -- The line this one replaced (quantity or price change), for history.
  replaces_line_id uuid REFERENCES contract_line(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX contract_line_contract ON contract_line (contract_id);

CREATE TABLE one_time_charge (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  contract_id      uuid NOT NULL REFERENCES contract(id),
  item_id          uuid NOT NULL REFERENCES catalog_item(id),
  quantity         numeric(19, 6) NOT NULL CHECK (quantity > 0),
  unit_price       numeric(19, 6) CHECK (unit_price IS NULL OR unit_price >= 0),
  discount_percent numeric(7, 4) CHECK (discount_percent IS NULL OR (discount_percent > 0 AND discount_percent <= 100)),
  -- Invoiced in the run for the month that contains this date.
  charge_date      date NOT NULL,
  note             text NOT NULL DEFAULT '',
  invoiced_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX one_time_charge_contract ON one_time_charge (contract_id);

CREATE TABLE contract_discount (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  contract_id  uuid NOT NULL REFERENCES contract(id),
  kind         text NOT NULL CHECK (kind IN ('percent', 'fixed')),
  value        numeric(19, 6) NOT NULL CHECK (value > 0),
  applies_to   text NOT NULL DEFAULT 'all' CHECK (applies_to IN ('all', 'licences', 'services')),
  valid_from   date NOT NULL,
  valid_to     date,
  -- Printed on the invoice, e.g. "Loyalty discount (contract clause 5)".
  label        text NOT NULL CHECK (length(trim(label)) > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CHECK (kind <> 'percent' OR value <= 100)
);
CREATE INDEX contract_discount_contract ON contract_discount (contract_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contract', 'contract_line', 'one_time_charge', 'contract_discount'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

-- Deletes are allowed only while the contract is a draft; the service checks that, and the
-- invoice run will reference lines by id so an invoiced line can never be deleted (FK).
GRANT SELECT, INSERT, UPDATE ON contract TO erp_app;
GRANT SELECT, INSERT, DELETE ON contract_line, one_time_charge, contract_discount TO erp_app;
GRANT UPDATE (end_date, billed_through) ON contract_line TO erp_app;
GRANT UPDATE (invoiced_at) ON one_time_charge TO erp_app;
GRANT UPDATE (valid_to) ON contract_discount TO erp_app;
