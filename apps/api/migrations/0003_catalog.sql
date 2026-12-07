-- 0003 Catalogue: items, translations, effective-dated prices and KPD mappings (spec §4.2, §5.1).
--
-- Rules enforced here, not only in code:
--   * every usage item is a service for WHT purposes (spec §4.3: "all usage is a service");
--   * price versions and KPD mappings of one item never overlap in time;
--   * the KPD code looks like a KPD 2025 code with at least six digits (NN.NN.NN).
-- Changes to classification, prices and KPD go through approval_request (gap review M13).

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE catalog_item (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  code               text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{1,39}$'),
  -- How it is charged: a recurring fee, a one-time charge, or rated usage.
  charge_type        text NOT NULL CHECK (charge_type IN ('recurring', 'one_time', 'usage')),
  -- UN/ECE Recommendation 20 unit code, as used in UBL (C62 = one, MON = month, MIN = minute ...).
  unit_code          text NOT NULL CHECK (unit_code ~ '^[A-Z0-9]{2,3}$'),
  -- Tax engine input: what kind of service this is (spec §4.5.1). See catalog/service-classes.ts.
  service_class      text NOT NULL,
  -- Own service, or a resold telecom/messaging channel (spec §1 business model).
  supply_type        text NOT NULL CHECK (supply_type IN ('own_service', 'resold_channel')),
  -- Licence = customer may withhold tax (WHT); service = no WHT (spec §4.2, §4.4 split).
  wht_type           text NOT NULL CHECK (wht_type IN ('licence', 'service')),
  -- Which invoice of a split group, and which block of the invoice, the item belongs to.
  grouping_category  text NOT NULL DEFAULT 'general',
  -- Same service sold in-app and standalone through the API: one item per channel (spec §4.2).
  sales_channel      text CHECK (sales_channel IN ('in_app', 'standalone_api')),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  active_from        date,
  active_to          date,
  created_by         uuid REFERENCES app_user(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  CONSTRAINT usage_is_service CHECK (charge_type <> 'usage' OR wht_type = 'service'),
  CONSTRAINT active_dates_ordered CHECK (active_to IS NULL OR active_from IS NULL OR active_to >= active_from),
  CONSTRAINT active_needs_start CHECK (status = 'draft' OR active_from IS NOT NULL)
);
CREATE TRIGGER catalog_item_touch BEFORE UPDATE ON catalog_item FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE catalog_item_translation (
  item_id      uuid NOT NULL REFERENCES catalog_item(id) ON DELETE CASCADE,
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  lang         text NOT NULL CHECK (lang ~ '^[a-z]{2}$'),
  name         text NOT NULL CHECK (length(trim(name)) > 0),
  description  text,
  PRIMARY KEY (item_id, lang)
);

-- Prices are never edited; a new version starts on a date and the previous one ends the day before.
CREATE TABLE price_version (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  item_id        uuid NOT NULL REFERENCES catalog_item(id),
  price_book     text NOT NULL DEFAULT 'standard',
  currency       char(3) NOT NULL,
  unit_price     numeric(19, 6) NOT NULL CHECK (unit_price >= 0),
  -- For recurring items: the period the price covers.
  billing_period text CHECK (billing_period IN ('month', 'quarter', 'year')),
  valid_from     date NOT NULL,
  valid_to       date,
  approval_id    uuid REFERENCES approval_request(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT price_versions_do_not_overlap EXCLUDE USING gist (
    item_id WITH =, price_book WITH =, currency WITH =,
    daterange(valid_from, valid_to, '[]') WITH &&)
);

-- KPD 2025 classification per item for Croatian e-invoices (spec §5.1). Never derived from text.
CREATE TABLE kpd_mapping (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  item_id       uuid NOT NULL REFERENCES catalog_item(id),
  kpd_code      text NOT NULL CHECK (kpd_code ~ '^[0-9]{2}\.[0-9]{2}\.[0-9]{2}(\.[0-9]{1,2})?$'),
  kpd_version   text NOT NULL DEFAULT 'KPD2025',
  valid_from    date NOT NULL,
  valid_to      date,
  source        text NOT NULL,              -- who or what the code came from, e.g. "tax adviser letter 2026-12-10"
  approval_id   uuid REFERENCES approval_request(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT kpd_mappings_do_not_overlap EXCLUDE USING gist (
    item_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&)
);

CREATE INDEX price_version_item ON price_version (item_id, valid_from);
CREATE INDEX kpd_mapping_item ON kpd_mapping (item_id, valid_from);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['catalog_item', 'catalog_item_translation', 'price_version', 'kpd_mapping'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON catalog_item TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_item_translation TO erp_app;
-- Prices and KPD rows are only ever closed (valid_to), never changed otherwise or deleted.
GRANT SELECT, INSERT ON price_version, kpd_mapping TO erp_app;
GRANT UPDATE (valid_to) ON price_version, kpd_mapping TO erp_app;
