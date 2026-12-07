-- 0008 Finalization: invoice numbers, payment references, frozen snapshots and the outbox
-- (spec §4.4 steps 3-4; gap review C1 numbering).

-- Number and payment-reference formats, effective-dated and append-only. Without a row the code
-- uses today's formats (1-1-1, HR00 YY-MM-N). A change is approved by the tax-compliance owner.
CREATE TABLE numbering_config (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  valid_from       date NOT NULL,
  number_format    text NOT NULL,
  premises         text NOT NULL,
  device           text NOT NULL,
  reference_model  text NOT NULL,
  reference_format text NOT NULL,
  approval_id      uuid REFERENCES approval_request(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, valid_from)
);
CREATE TRIGGER numbering_config_immutable BEFORE UPDATE OR DELETE ON numbering_config FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- One gap-free sequence per calendar year, shared by every outbound document type (invoices,
-- storno and credit notes; decided 7 Dec 2026). The row is locked while a number is taken, and the
-- number is used in the same transaction, so a failed finalization leaves no gap.
CREATE TABLE document_sequence (
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  year       integer NOT NULL CHECK (year BETWEEN 2000 AND 2999),
  last_seq   integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  PRIMARY KEY (tenant_id, year)
);

ALTER TABLE invoice
  ADD COLUMN seq                     integer,
  ADD COLUMN number_year             integer,
  ADD COLUMN number                  text,
  ADD COLUMN payment_reference_model text,
  ADD COLUMN payment_reference       text,
  ADD COLUMN snapshot                jsonb,
  -- SHA-256 of the canonical snapshot JSON, so any later change to the stored document is detectable.
  ADD COLUMN snapshot_hash           text,
  ADD COLUMN issued_at               timestamptz,
  ADD COLUMN issued_by               uuid REFERENCES app_user(id),
  ADD CONSTRAINT issued_has_number CHECK (status <> 'issued' OR (number IS NOT NULL AND seq IS NOT NULL AND snapshot IS NOT NULL AND snapshot_hash IS NOT NULL AND issued_at IS NOT NULL));
CREATE UNIQUE INDEX invoice_number_unique ON invoice (tenant_id, number_year, seq) WHERE seq IS NOT NULL;

-- Work for background jobs (delivery, MER), written in the same transaction as the change that
-- causes it, so an issued invoice is never "forgotten" by delivery (transactional outbox).
CREATE TABLE outbox (
  id              bigserial PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  topic           text NOT NULL,
  aggregate_type  text NOT NULL,
  aggregate_id    uuid NOT NULL,
  payload         jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  available_at    timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text
);
CREATE INDEX outbox_pending ON outbox (available_at) WHERE processed_at IS NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['numbering_config', 'document_sequence', 'outbox'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON numbering_config TO erp_app;
GRANT SELECT, INSERT, UPDATE ON document_sequence TO erp_app;
GRANT SELECT, INSERT, UPDATE ON outbox TO erp_app;
GRANT USAGE ON SEQUENCE outbox_id_seq TO erp_app;
