-- 0017 Compliance calendar, month-end close and the bookkeeper package (spec §11 phase 1E;
-- gap review C2, C3, H7, L6).
--
-- The platform is not the ledger. Each month someone runs the month-end checks (everything
-- reported to MER on time), sends the bookkeeper what MER does not carry, and closes the month.
-- Closing is an attestation with the evidence attached; it does not lock data (period locks come
-- with the journal export in phase 3).

-- One-off dates to watch: regulatory changes, adviser reviews, renewals. Monthly deadlines are
-- computed in code (packages/domain/src/compliance), not stored.
CREATE TABLE compliance_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  -- Set for the dates the platform knows about (packages/domain/src/compliance/known-dates.ts),
  -- so they are added once per tenant and never twice; null for dates people add.
  key         text,
  title_hr    text NOT NULL CHECK (length(trim(title_hr)) > 0),
  title_en    text NOT NULL CHECK (length(trim(title_en)) > 0),
  category    text NOT NULL CHECK (category IN ('regulatory', 'tax', 'mer', 'internal')),
  due_on      date NOT NULL,
  note        text,
  done_at     timestamptz,
  done_by     uuid REFERENCES app_user(id),
  done_note   text,
  created_by  uuid REFERENCES app_user(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX compliance_event_due ON compliance_event (tenant_id, due_on);
CREATE UNIQUE INDEX compliance_event_key ON compliance_event (tenant_id, key) WHERE key IS NOT NULL;

-- A closed month: who closed it, when, and what the checks showed at that moment.
CREATE TABLE period_close (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  period         date NOT NULL CHECK (extract(day FROM period) = 1),
  state          text NOT NULL CHECK (state IN ('closed', 'reopened')),
  checks         jsonb NOT NULL,
  note           text,
  closed_by      uuid NOT NULL REFERENCES app_user(id),
  closed_at      timestamptz NOT NULL DEFAULT now(),
  reopened_by    uuid REFERENCES app_user(id),
  reopened_at    timestamptz,
  reopen_reason  text,
  UNIQUE (tenant_id, period),
  CHECK (state <> 'reopened' OR (reopened_at IS NOT NULL AND reopen_reason IS NOT NULL))
);

-- Where bookkeeper packages go. Changed only by an approved request: a wrong address would send
-- every invoice of the month to a stranger.
CREATE TABLE bookkeeper_settings (
  tenant_id        uuid PRIMARY KEY REFERENCES tenant(id),
  recipient_name   text NOT NULL,
  recipient_email  text NOT NULL CHECK (recipient_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  link_valid_days  integer NOT NULL DEFAULT 14 CHECK (link_valid_days BETWEEN 1 AND 60),
  approval_id      uuid NOT NULL REFERENCES approval_request(id),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- The monthly package (ZIP) of documents MER does not carry to the bookkeeper. A new version
-- replaces an unsent one; a sent package stays as it was sent.
CREATE TABLE bookkeeper_package (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  period              date NOT NULL CHECK (extract(day FROM period) = 1),
  version             integer NOT NULL CHECK (version > 0),
  state               text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared', 'sent', 'superseded')),
  file_name           text NOT NULL,
  sha256              text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes               bytea NOT NULL,
  -- What is inside: counts and document numbers, for the screen and the audit trail.
  contents            jsonb NOT NULL,
  prepared_by         uuid REFERENCES app_user(id),
  prepared_at         timestamptz NOT NULL DEFAULT now(),
  sent_by             uuid REFERENCES app_user(id),
  sent_at             timestamptz,
  sent_to             text,
  -- The download link: only the hash of its secret is stored.
  token_sha256        bytea,
  token_expires_at    timestamptz,
  UNIQUE (tenant_id, period, version),
  CHECK (state <> 'sent' OR (sent_at IS NOT NULL AND token_sha256 IS NOT NULL))
);
CREATE UNIQUE INDEX bookkeeper_package_token ON bookkeeper_package (token_sha256) WHERE token_sha256 IS NOT NULL;

CREATE FUNCTION bookkeeper_package_keep_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.bytes, NEW.sha256, NEW.contents, NEW.period, NEW.version) IS DISTINCT FROM (OLD.bytes, OLD.sha256, OLD.contents, OLD.period, OLD.version) THEN
    RAISE EXCEPTION 'bookkeeper package % cannot change; prepare a new version', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bookkeeper_package_file BEFORE UPDATE ON bookkeeper_package FOR EACH ROW EXECUTE FUNCTION bookkeeper_package_keep_file();

-- Every download through the link, as evidence of hand-over.
CREATE TABLE bookkeeper_download (
  id          bigserial PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  package_id  uuid NOT NULL REFERENCES bookkeeper_package(id),
  ip          text,
  user_agent  text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER bookkeeper_download_append_only BEFORE UPDATE OR DELETE ON bookkeeper_download FOR EACH ROW EXECUTE FUNCTION forbid_change();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['compliance_event', 'period_close', 'bookkeeper_settings', 'bookkeeper_package', 'bookkeeper_download'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON compliance_event, period_close, bookkeeper_settings, bookkeeper_package TO erp_app;
GRANT SELECT, INSERT ON bookkeeper_download TO erp_app;
GRANT USAGE ON SEQUENCE bookkeeper_download_id_seq TO erp_app;
