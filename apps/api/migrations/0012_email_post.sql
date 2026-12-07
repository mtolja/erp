-- 0012 Invoice email and post on request (spec §5.3 v2 Phase 1): sender settings, localized
-- templates, and one delivery attempt per send, print or resend.

-- Sender settings, one row per approved change; the newest is used. A change goes through
-- maker-checker approval (spec §3 v2: "change email sender settings"), because a wrong From or
-- Reply-To sends customers' replies and payment questions somewhere else. SMTP credentials stay in
-- the server environment; these are only the addresses people see.
CREATE TABLE email_settings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  from_address  text NOT NULL,
  from_name     text NOT NULL,
  reply_to      text,
  bcc           text,
  approval_id   uuid NOT NULL REFERENCES approval_request(id),
  created_by    uuid REFERENCES app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER email_settings_immutable BEFORE UPDATE OR DELETE ON email_settings FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Plain-text templates with {{variables}}, versioned per kind and language. A sent email keeps
-- its rendered text, so a template change never alters what was sent.
CREATE TABLE email_template (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  kind        text NOT NULL CHECK (kind IN ('invoice')),
  language    text NOT NULL CHECK (language ~ '^[a-z]{2}$'),
  version     integer NOT NULL CHECK (version > 0),
  subject     text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  created_by  uuid REFERENCES app_user(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, kind, language, version)
);
CREATE TRIGGER email_template_immutable BEFORE UPDATE OR DELETE ON email_template FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- One row per delivery attempt by email or post. The rendered message is written once; only the
-- outcome columns change afterwards. A resend is a new row.
CREATE TABLE delivery_attempt (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  invoice_id        uuid NOT NULL REFERENCES invoice(id),
  channel           text NOT NULL CHECK (channel IN ('email', 'post')),
  -- email: queued → sent → (bounced | delayed); failed = refused or no recipient.
  -- post:  to_print → printed (printed counts as posted, decided 7 Dec 2026).
  state             text NOT NULL CHECK (state IN ('queued', 'sent', 'delayed', 'bounced', 'failed', 'to_print', 'printed')),
  outbox_job_id     bigint UNIQUE,
  recipients        jsonb NOT NULL DEFAULT '[]',
  from_address      text,
  reply_to          text,
  subject           text,
  body              text,
  template_version  integer,
  attachment_sha256 text,
  message_id        text UNIQUE,
  provider_response text,
  error             text,
  bounce_status     text,
  bounce_reason     text,
  reason            text,
  requested_by      uuid REFERENCES app_user(id),
  sent_at           timestamptz,
  printed_at        timestamptz,
  printed_by        uuid REFERENCES app_user(id),
  resolved_at       timestamptz,
  resolved_by       uuid REFERENCES app_user(id),
  resolution        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_attempt_invoice ON delivery_attempt (tenant_id, invoice_id, created_at);
CREATE TRIGGER delivery_attempt_touch BEFORE UPDATE ON delivery_attempt FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- What was sent can never be rewritten, only its outcome.
CREATE FUNCTION delivery_attempt_keep_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.invoice_id, NEW.channel, NEW.recipients, NEW.from_address, NEW.subject, NEW.body, NEW.attachment_sha256)
     IS DISTINCT FROM (OLD.invoice_id, OLD.channel, OLD.recipients, OLD.from_address, OLD.subject, OLD.body, OLD.attachment_sha256) THEN
    RAISE EXCEPTION 'delivery_attempt content is immutable (attempt %)', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER delivery_attempt_content BEFORE UPDATE ON delivery_attempt FOR EACH ROW EXECUTE FUNCTION delivery_attempt_keep_content();
CREATE TRIGGER delivery_attempt_no_delete BEFORE DELETE ON delivery_attempt FOR EACH ROW EXECUTE FUNCTION forbid_change();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['email_settings', 'email_template', 'delivery_attempt'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON email_settings, email_template TO erp_app;
GRANT SELECT, INSERT, UPDATE ON delivery_attempt TO erp_app;
