-- 0014 Payments, allocation, WHT gross-up claims and the payment report to MER
-- (spec §5 "payment reconciliation" Phase 1 = manual entry, §4.5.3 v2 customer WHT, §6 AR).

-- Money received, entered by hand in Phase 1 (bank statement import comes in Phase 3).
-- What was received never changes; a wrong entry is voided with a reason and entered again.
CREATE TABLE payment (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenant(id),
  -- NULL = unidentified cash until someone knows who paid.
  customer_id            uuid REFERENCES customer(id),
  received_on            date NOT NULL,
  amount                 numeric(19, 2) NOT NULL CHECK (amount > 0),
  currency               text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  seller_bank_account_id uuid NOT NULL REFERENCES seller_bank_account(id),
  payer_name             text,
  payer_iban             text,
  -- Poziv na broj / remittance text as it appeared on the statement.
  reference              text,
  note                   text,
  created_by             uuid REFERENCES app_user(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  voided_at              timestamptz,
  voided_by              uuid REFERENCES app_user(id),
  void_reason            text,
  CHECK (voided_at IS NULL OR void_reason IS NOT NULL)
);
CREATE INDEX payment_customer_idx ON payment (tenant_id, customer_id, received_on);

-- Only the customer (once, for unidentified cash) and the void columns may change.
CREATE FUNCTION payment_keep_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.received_on, NEW.amount, NEW.currency, NEW.seller_bank_account_id, NEW.payer_name, NEW.payer_iban, NEW.reference, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.received_on, OLD.amount, OLD.currency, OLD.seller_bank_account_id, OLD.payer_name, OLD.payer_iban, OLD.reference, OLD.created_by, OLD.created_at)
     OR (OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id)
     OR (OLD.voided_at IS NOT NULL AND (NEW.voided_at, NEW.void_reason) IS DISTINCT FROM (OLD.voided_at, OLD.void_reason)) THEN
    RAISE EXCEPTION 'payment % cannot be changed; void it and enter it again', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_content BEFORE UPDATE ON payment FOR EACH ROW EXECUTE FUNCTION payment_keep_content();
CREATE TRIGGER payment_no_delete BEFORE DELETE ON payment FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- What settles an invoice: part of a payment, or an approved write-off. Reversed, never deleted.
CREATE TABLE payment_allocation (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  kind             text NOT NULL CHECK (kind IN ('payment', 'write_off')),
  payment_id       uuid REFERENCES payment(id),
  invoice_id       uuid NOT NULL REFERENCES invoice(id),
  amount           numeric(19, 2) NOT NULL CHECK (amount > 0),
  reason           text,
  approval_id      uuid REFERENCES approval_request(id),
  created_by       uuid REFERENCES app_user(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  reversed_at      timestamptz,
  reversed_by      uuid REFERENCES app_user(id),
  reversal_reason  text,
  CHECK ((kind = 'payment') = (payment_id IS NOT NULL)),
  CHECK (kind = 'payment' OR (approval_id IS NOT NULL AND reason IS NOT NULL)),
  CHECK (reversed_at IS NULL OR reversal_reason IS NOT NULL)
);
CREATE INDEX payment_allocation_invoice_idx ON payment_allocation (invoice_id) WHERE reversed_at IS NULL;
CREATE INDEX payment_allocation_payment_idx ON payment_allocation (payment_id) WHERE reversed_at IS NULL;

CREATE FUNCTION payment_allocation_keep_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.kind, NEW.payment_id, NEW.invoice_id, NEW.amount, NEW.reason, NEW.approval_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.kind, OLD.payment_id, OLD.invoice_id, OLD.amount, OLD.reason, OLD.approval_id, OLD.created_by, OLD.created_at)
     OR OLD.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'payment allocation % can only be reversed, once', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_allocation_content BEFORE UPDATE ON payment_allocation FOR EACH ROW EXECUTE FUNCTION payment_allocation_keep_content();
CREATE TRIGGER payment_allocation_no_delete BEFORE DELETE ON payment_allocation FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- A short payment the customer attributes to WHT stays open as a gross-up claim under the contract
-- (decided 7 Dec 2026: customers pay the full invoice plus any WHT; no certificate, no tax credit).
-- The claim does not change the open balance; it explains it and keeps it out of collections.
CREATE TABLE wht_claim (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  invoice_id   uuid NOT NULL REFERENCES invoice(id),
  amount       numeric(19, 2) NOT NULL CHECK (amount > 0),
  status       text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'paid', 'disputed', 'written_off')),
  note         text,
  created_by   uuid REFERENCES app_user(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz
);
-- One open claim per invoice; a resolved one can be followed by another.
CREATE UNIQUE INDEX wht_claim_open_once ON wht_claim (invoice_id) WHERE status IN ('claimed', 'disputed');
CREATE TRIGGER wht_claim_touch BEFORE UPDATE ON wht_claim FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER wht_claim_no_delete BEFORE DELETE ON wht_claim FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Payment data reported to the Tax Administration through MER (markPaid), one per allocation of
-- a payment to an invoice MER accepted. A report cannot be taken back; a reversed allocation after
-- a report is flagged for a person.
CREATE TABLE mer_payment_report (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 uuid NOT NULL REFERENCES tenant(id),
  allocation_id             uuid NOT NULL UNIQUE REFERENCES payment_allocation(id),
  invoice_id                uuid NOT NULL REFERENCES invoice(id),
  state                     text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'reported', 'failed', 'not_needed')),
  electronic_id             text,
  fiscalization_request_id  text,
  error                     text,
  reported_at               timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER mer_payment_report_touch BEFORE UPDATE ON mer_payment_report FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payment', 'payment_allocation', 'wht_claim', 'mer_payment_report'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON payment, payment_allocation, wht_claim, mer_payment_report TO erp_app;
