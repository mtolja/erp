-- 0015 Usage: meters, API clients, usage records, usage lines on contracts, tiered usage prices
-- (spec §4.2 hybrid plans, §4.3 usage ingestion and rating, phase 1B).
--
-- The rules that matter most are enforced here:
--   * one record per (source, event_id): a replay can never bill twice;
--   * a billed record never changes; a correction is a new record that points at the one it reverses;
--   * API secrets are stored only as a SHA-256 hash.

-- What a source application measures. The meter code is what the API caller sends.
CREATE TABLE meter (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  code               text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_.-]{1,59}$'),
  name               text NOT NULL CHECK (length(trim(name)) > 0),
  -- UN/ECE Rec 20 unit the caller must send (C62 = piece/request, MIN = minute, GB = gigabyte ...).
  unit_code          text NOT NULL CHECK (unit_code ~ '^[A-Z0-9]{2,3}$'),
  mode               text NOT NULL CHECK (mode IN ('event', 'snapshot')),
  aggregation        text NOT NULL CHECK (aggregation IN ('sum', 'max', 'last', 'daily_average')),
  -- Dimensions a record may carry, e.g. {ai_service} or {channel,direction}. Others are rejected.
  dimensions         text[] NOT NULL DEFAULT '{}',
  -- The dimension that selects the catalogue item (and so the price), e.g. ai_service for VaaS.
  price_dimension    text,
  -- Largest quantity one record may carry; protects against a runaway source.
  max_quantity       numeric(19, 6) NOT NULL DEFAULT 1000000 CHECK (max_quantity > 0),
  -- A record for a day more than this many days before it arrives is quarantined for review.
  late_after_days    integer NOT NULL DEFAULT 35 CHECK (late_after_days BETWEEN 0 AND 400),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  CHECK ((mode = 'event') = (aggregation = 'sum')),
  CHECK (price_dimension IS NULL OR price_dimension = ANY (dimensions))
);

-- Which catalogue item a meter bills. For a priced dimension, one row per value
-- (VaaS: sentiment -> VAAS-SENTIMENT, summary -> VAAS-SUMMARY); otherwise one row with value ''.
CREATE TABLE meter_item (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  meter_id         uuid NOT NULL REFERENCES meter(id),
  dimension_value  text NOT NULL DEFAULT '',
  item_id          uuid NOT NULL REFERENCES catalog_item(id),
  UNIQUE (meter_id, dimension_value)
);

-- A source application allowed to send usage. The secret is shown once and stored as a hash.
-- Rotation = create a new client, switch the source over, revoke the old one.
CREATE TABLE api_client (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  name             text NOT NULL CHECK (length(trim(name)) > 0),
  -- Public part of the key, sent with every call: erp_<key_id>_<secret>.
  key_id           text NOT NULL UNIQUE CHECK (key_id ~ '^[a-z0-9]{12}$'),
  secret_sha256    bytea NOT NULL,
  -- The `source` value this client must send (e.g. ccaas-prod); records carry it for reconciliation.
  source           text NOT NULL CHECK (source ~ '^[a-z0-9][a-z0-9_.-]{1,59}$'),
  -- Empty = any meter.
  allowed_meters   text[] NOT NULL DEFAULT '{}',
  expires_at       timestamptz,
  revoked_at       timestamptz,
  revoked_by       uuid REFERENCES app_user(id),
  revoke_reason    text,
  last_used_at     timestamptz,
  created_by       uuid REFERENCES app_user(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (revoked_at IS NULL OR revoke_reason IS NOT NULL)
);

-- Usage on a contract: which usage item the customer is billed for, with the plan's allowance and
-- optional contract price. Without a usage line, records for that item are not billed (they show
-- as an exception on the run preview, never silently priced).
CREATE TABLE contract_usage_line (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  contract_id        uuid NOT NULL REFERENCES contract(id),
  item_id            uuid NOT NULL REFERENCES catalog_item(id),
  -- Units included per month at no charge (e.g. 1,000 VaaS requests in the plan).
  included_quantity  numeric(19, 6) NOT NULL DEFAULT 0 CHECK (included_quantity >= 0),
  -- Contract price per unit; NULL = the catalogue usage price (flat or tiered) valid that month.
  unit_price         numeric(19, 6) CHECK (unit_price IS NULL OR unit_price >= 0),
  discount_percent   numeric(7, 4) CHECK (discount_percent IS NULL OR (discount_percent > 0 AND discount_percent <= 100)),
  -- Lowest monthly amount once there is any usage.
  minimum_charge     numeric(19, 2) CHECK (minimum_charge IS NULL OR minimum_charge > 0),
  start_date         date NOT NULL,
  end_date           date,
  note               text NOT NULL DEFAULT '',
  -- The last month already invoiced (its last day).
  billed_through     date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX contract_usage_line_contract ON contract_usage_line (contract_id);

-- Tiered catalogue prices for usage items. NULL = flat unit_price.
ALTER TABLE price_version
  ADD COLUMN tiers           jsonb,
  ADD COLUMN tier_mode       text NOT NULL DEFAULT 'graduated' CHECK (tier_mode IN ('graduated', 'volume')),
  ADD COLUMN quantity_rounding text NOT NULL DEFAULT 'none' CHECK (quantity_rounding IN ('none', 'up')),
  ADD CONSTRAINT tiers_is_array CHECK (tiers IS NULL OR jsonb_typeof(tiers) = 'array');

-- One received usage record, whatever its outcome. Rejected records are kept too, so a replay
-- returns the same answer and the source owner can see what was wrong.
CREATE TABLE usage_record (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  api_client_id       uuid REFERENCES api_client(id),
  source              text NOT NULL,
  event_id            text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 200),
  -- SHA-256 of the record as received: the same event_id with different content is refused.
  payload_sha256      bytea NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('event', 'snapshot')),
  state               text NOT NULL CHECK (state IN ('accepted', 'quarantined', 'rejected')),
  error_code          text,
  error_message       text,
  -- As sent, for evidence and for rejected records that never resolved.
  account_code        text,
  meter_code          text,
  unit                text,
  reverses_event_id   text,
  -- Resolved references (NULL when rejected).
  billing_account_id  uuid REFERENCES billing_account(id),
  meter_id            uuid REFERENCES meter(id),
  item_id             uuid REFERENCES catalog_item(id),
  occurred_at         timestamptz,
  -- Zagreb calendar day of occurred_at: usage is billed by the company's local month.
  usage_day           date,
  quantity            numeric(19, 6),
  dimensions          jsonb NOT NULL DEFAULT '{}',
  external_reference  text,
  reverses_record_id  uuid REFERENCES usage_record(id),
  received_at         timestamptz NOT NULL DEFAULT now(),
  -- Quarantine decisions.
  reviewed_by         uuid REFERENCES app_user(id),
  reviewed_at         timestamptz,
  review_reason       text,
  -- Billing: the preview line that includes it (rewritten by each recalculation), then billed_at at issue.
  invoice_line_id     uuid REFERENCES invoice_line(id) ON DELETE SET NULL,
  billed_at           timestamptz,
  UNIQUE (tenant_id, source, event_id),
  CHECK (state = 'rejected' OR (billing_account_id IS NOT NULL AND meter_id IS NOT NULL AND item_id IS NOT NULL AND usage_day IS NOT NULL AND quantity IS NOT NULL)),
  CHECK (state <> 'rejected' OR error_code IS NOT NULL),
  CHECK (billed_at IS NULL OR state = 'accepted')
);
CREATE INDEX usage_record_billing ON usage_record (tenant_id, billing_account_id, item_id, usage_day) WHERE state = 'accepted' AND billed_at IS NULL;
CREATE INDEX usage_record_received ON usage_record (tenant_id, received_at DESC);
CREATE INDEX usage_record_line ON usage_record (invoice_line_id) WHERE invoice_line_id IS NOT NULL;

-- A billed record never changes (spec §4.3: corrections are new linked records).
CREATE FUNCTION usage_record_keep_billed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.billed_at IS NOT NULL THEN
    RAISE EXCEPTION 'usage record % is already invoiced; send a reversal record instead', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  -- What was received never changes. What it resolved to may change only for a rejected record
  -- that an operator replays after fixing the cause (e.g. the missing meter mapping).
  IF (NEW.source, NEW.event_id, NEW.payload_sha256, NEW.quantity, NEW.occurred_at)
     IS DISTINCT FROM (OLD.source, OLD.event_id, OLD.payload_sha256, OLD.quantity, OLD.occurred_at)
     OR (OLD.state <> 'rejected' AND (NEW.billing_account_id, NEW.item_id, NEW.usage_day) IS DISTINCT FROM (OLD.billing_account_id, OLD.item_id, OLD.usage_day)) THEN
    RAISE EXCEPTION 'usage record % content cannot change', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER usage_record_billed BEFORE UPDATE ON usage_record FOR EACH ROW EXECUTE FUNCTION usage_record_keep_billed();

-- Invoice lines from usage: which usage line and month they rate, and how many records they cover
-- (checked again when the invoice is issued, so late records cannot slip in unseen).
ALTER TABLE invoice_line
  ADD COLUMN contract_usage_line_id uuid REFERENCES contract_usage_line(id),
  ADD COLUMN usage_record_count     integer,
  ADD COLUMN usage_quantity         numeric(19, 6);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['meter', 'meter_item', 'api_client', 'contract_usage_line', 'usage_record'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON meter, api_client, contract_usage_line, usage_record TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON meter_item TO erp_app;
GRANT DELETE ON contract_usage_line TO erp_app;
