-- 0011 Delivery through MER (spec §5.2; architecture "MER outbound"): outbox leasing, the state of
-- each invoice at MER, a log of every provider call, and reconciliation runs.

-- A worker leases a row while it works on it; a crashed worker's lease simply runs out.
-- After too many failed attempts a row is parked ("dead") and shown to people instead of retried.
ALTER TABLE outbox
  ADD COLUMN locked_until timestamptz,
  ADD COLUMN dead_at      timestamptz;
DROP INDEX outbox_pending;
CREATE INDEX outbox_due ON outbox (tenant_id, available_at) WHERE processed_at IS NULL AND dead_at IS NULL;

-- One row per invoice sent (or to be sent) through MER.
CREATE TABLE mer_document (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id),
  invoice_id            uuid NOT NULL REFERENCES invoice(id),
  -- queued: waiting; blocked: our pre-checks failed; sending: a send started and its result is not
  -- yet recorded; sent / delivered / ereporting: MER statuses 20-30 / 40 / 70; failed: MER status 50,
  -- a refused send or failed fiscalization.
  state                 text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'blocked', 'sending', 'sent', 'delivered', 'ereporting', 'failed')),
  electronic_id         bigint,
  mer_status_id         integer,
  mer_status_name       text,
  fiscalization_status  text CHECK (fiscalization_status IN ('waiting', 'successful', 'unsuccessful')),
  fiscalization_error   text,
  ubl_sha256            text,
  sending_started_at    timestamptz,
  sent_at               timestamptz,
  delivered_at          timestamptz,
  last_checked_at       timestamptz,
  status_checks         integer NOT NULL DEFAULT 0,
  problems              jsonb NOT NULL DEFAULT '[]',
  last_error            text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, invoice_id),
  UNIQUE (tenant_id, electronic_id)
);
CREATE TRIGGER mer_document_touch BEFORE UPDATE ON mer_document FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Every call to an outside provider, for troubleshooting and as evidence (spec §5.2: keep provider
-- requests and responses). Credentials are never written here.
CREATE TABLE provider_call (
  id           bigserial PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  provider     text NOT NULL,
  operation    text NOT NULL,
  invoice_id   uuid REFERENCES invoice(id),
  http_status  integer,
  ok           boolean NOT NULL,
  duration_ms  integer NOT NULL,
  request      jsonb NOT NULL DEFAULT '{}',
  response     jsonb,
  error        text,
  correlation_id uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX provider_call_invoice ON provider_call (tenant_id, invoice_id, created_at);
CREATE TRIGGER provider_call_append_only BEFORE UPDATE OR DELETE ON provider_call FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Comparing MER's outbox with ours finds documents sent outside the ERP (e.g. in the MER portal)
-- and sends whose result we never recorded.
CREATE TABLE mer_reconciliation (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  window_from     timestamptz NOT NULL,
  window_to       timestamptz NOT NULL,
  mer_documents   integer NOT NULL,
  matched         integer NOT NULL,
  adopted         integer NOT NULL,
  unknown         jsonb NOT NULL DEFAULT '[]',
  missing         jsonb NOT NULL DEFAULT '[]',
  created_at      timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mer_document', 'provider_call', 'mer_reconciliation'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON mer_document TO erp_app;
GRANT SELECT, INSERT ON provider_call, mer_reconciliation TO erp_app;
GRANT USAGE ON SEQUENCE provider_call_id_seq TO erp_app;
