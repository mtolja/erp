-- 0009 Documents: fixed invoice layouts with logo, and the stored PDF of each issued invoice
-- (spec §4.6 Phase 1: Classic / Modern / Compact configured in settings; decided 7 Dec 2026).

-- Uploaded images (company logo), stored by content hash so a version that refers to a logo
-- always prints the same picture. Never changed or deleted.
CREATE TABLE document_asset (
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  media_type   text NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg')),
  bytes        bytea NOT NULL,
  size_bytes   integer NOT NULL CHECK (size_bytes > 0),
  file_name    text NOT NULL DEFAULT '',
  uploaded_by  uuid REFERENCES app_user(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, sha256)
);
CREATE TRIGGER document_asset_immutable BEFORE UPDATE OR DELETE ON document_asset FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Template settings, one row per approved version; the highest version is in force. A new version
-- is written only when a second person approves it (the commercial terms are legal wording).
-- Legally required content (parties, IDs, dates, tax breakdown, reverse-charge text, payment data
-- and code) is not configurable here, so it cannot be hidden.
CREATE TABLE document_template (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  version            integer NOT NULL CHECK (version > 0),
  layout             text NOT NULL CHECK (layout IN ('classic', 'modern', 'compact')),
  accent_color       text NOT NULL CHECK (accent_color ~ '^#[0-9a-f]{6}$'),
  logo_sha256        text,
  footer_hr          text NOT NULL DEFAULT '',
  footer_en          text NOT NULL DEFAULT '',
  terms_prices_hr    text NOT NULL DEFAULT '',
  terms_prices_en    text NOT NULL DEFAULT '',
  terms_wht_hr       text NOT NULL DEFAULT '',
  terms_wht_en       text NOT NULL DEFAULT '',
  show_kpd           boolean NOT NULL DEFAULT true,
  show_contract_po   boolean NOT NULL DEFAULT true,
  show_terms         boolean NOT NULL DEFAULT true,
  approval_id        uuid REFERENCES approval_request(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, version),
  FOREIGN KEY (tenant_id, logo_sha256) REFERENCES document_asset(tenant_id, sha256)
);
CREATE TRIGGER document_template_immutable BEFORE UPDATE OR DELETE ON document_template FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- A customer can use a different layout than the default (spec acceptance 33).
ALTER TABLE customer ADD COLUMN document_layout text CHECK (document_layout IN ('classic', 'modern', 'compact'));

-- Rendered documents of issued invoices. Version 1 is the original; a re-render adds a version
-- with a reason and never replaces an earlier one (spec §4.6).
CREATE TABLE document_artifact (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  invoice_id   uuid NOT NULL REFERENCES invoice(id),
  kind         text NOT NULL CHECK (kind IN ('pdf')),
  version      integer NOT NULL CHECK (version > 0),
  media_type   text NOT NULL,
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes        bytea NOT NULL,
  reason       text NOT NULL,
  created_by   uuid REFERENCES app_user(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, kind, version)
);
CREATE TRIGGER document_artifact_immutable BEFORE UPDATE OR DELETE ON document_artifact FOR EACH ROW EXECUTE FUNCTION forbid_change();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_asset', 'document_template', 'document_artifact'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON document_asset, document_template, document_artifact TO erp_app;
