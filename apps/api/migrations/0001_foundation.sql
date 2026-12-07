-- 0001 Foundation: tenancy, users, roles, audit hash chain, maker-checker approvals, row-level security.
--
-- Migrations run as the schema owner. The application connects as the role `erp_app`, which owns
-- nothing, so row-level security always applies to it. Ansible (and the test setup) create `erp_app`.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app') THEN
    RAISE EXCEPTION 'Role erp_app must exist before migrations run (created by Ansible or the test setup)';
  END IF;
END $$;

-- Current tenant and user for this transaction, set by the application with set_config(..., true).
CREATE FUNCTION app_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- Generic guard for append-only tables.
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: the table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Tenancy
-- ---------------------------------------------------------------------------

CREATE TABLE tenant (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE legal_entity (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  name             text NOT NULL,
  oib              char(11) NOT NULL CHECK (oib ~ '^[0-9]{11}$'),
  vat_id           text NOT NULL,
  street           text NOT NULL,
  postal_code      text NOT NULL,
  city             text NOT NULL,
  country          char(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  default_currency char(3) NOT NULL DEFAULT 'EUR',
  email            text,
  phone            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, oib)
);
CREATE TRIGGER legal_entity_touch BEFORE UPDATE ON legal_entity FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Identity and roles (spec §3, §6)
-- ---------------------------------------------------------------------------

CREATE TABLE role (
  code        text PRIMARY KEY,
  name_hr     text NOT NULL,
  name_en     text NOT NULL,
  requires_mfa boolean NOT NULL DEFAULT true
);

INSERT INTO role (code, name_hr, name_en, requires_mfa) VALUES
  ('org_owner',              'Vlasnik organizacije',          'Organization owner',        true),
  ('billing_admin',          'Administrator naplate',         'Billing administrator',     true),
  ('billing_operator',       'Operater naplate',              'Billing operator',          true),
  ('finance_approver',       'Financijski odobravatelj',      'Finance approver',          true),
  ('tax_manager',            'Voditelj poreza i usklađenosti','Tax/compliance manager',    true),
  ('ap_clerk',               'Referent ulaznih računa',       'Accounts-payable clerk',    true),
  ('supplier_invoice_entry', 'Unos ulaznih računa',           'Supplier invoice entry',    true),
  ('payment_approver',       'Odobravatelj plaćanja',         'Payment approver',          true),
  ('treasury',               'Riznica',                       'Treasury/finance operator', true),
  ('auditor',                'Revizor (samo čitanje)',        'Read-only auditor',         false);

CREATE TABLE app_user (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  entra_oid       text,                       -- Entra object ID; null for break-glass accounts
  email           text NOT NULL,
  display_name    text NOT NULL,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  is_break_glass  boolean NOT NULL DEFAULT false,
  last_login_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, entra_oid),
  UNIQUE (tenant_id, email),
  CHECK (is_break_glass OR entra_oid IS NOT NULL)
);
CREATE TRIGGER app_user_touch BEFORE UPDATE ON app_user FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Entra security group -> platform role. Changes go through approval_request (maker-checker).
CREATE TABLE entra_group_role (
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  group_id    text NOT NULL,
  role_code   text NOT NULL REFERENCES role(code),
  group_name  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, group_id, role_code)
);

-- Roles held directly; used only for break-glass accounts, which have no Entra groups.
CREATE TABLE user_role (
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  user_id     uuid NOT NULL REFERENCES app_user(id),
  role_code   text NOT NULL REFERENCES role(code),
  PRIMARY KEY (tenant_id, user_id, role_code)
);

-- ---------------------------------------------------------------------------
-- Audit trail: append-only and hash-chained per tenant (spec §6, gap review H11)
-- ---------------------------------------------------------------------------

CREATE TABLE audit_chain_head (
  tenant_id  uuid PRIMARY KEY REFERENCES tenant(id),
  last_seq   bigint NOT NULL,
  last_hash  bytea NOT NULL
);

CREATE TABLE audit_event (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  seq             bigint NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_type      text NOT NULL CHECK (actor_type IN ('user', 'system', 'api_client')),
  actor_id        uuid,
  action          text NOT NULL,
  entity_type     text NOT NULL,
  entity_id       text,
  before          jsonb,
  after           jsonb,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  correlation_id  text,
  prev_hash       bytea NOT NULL,
  hash            bytea NOT NULL,
  UNIQUE (tenant_id, seq)
);
CREATE INDEX audit_event_entity ON audit_event (tenant_id, entity_type, entity_id);
CREATE INDEX audit_event_time ON audit_event (tenant_id, occurred_at);

-- Canonical text of an event for hashing. jsonb output is normalized, so the text is deterministic.
CREATE FUNCTION audit_event_canonical(e audit_event) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT concat_ws('|',
    e.tenant_id::text, e.seq::text,
    to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    e.actor_type, coalesce(e.actor_id::text, ''), e.action, e.entity_type, coalesce(e.entity_id, ''),
    coalesce(e.before::text, ''), coalesce(e.after::text, ''), e.metadata::text,
    coalesce(e.correlation_id, ''), encode(e.prev_hash, 'hex'))
$$;

-- Assigns seq, prev_hash and hash. Locking the chain head serializes audit writes per tenant,
-- so the chain cannot fork under concurrency.
-- SECURITY DEFINER: the application role cannot touch audit_chain_head directly.
CREATE FUNCTION audit_event_chain() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  head audit_chain_head;
BEGIN
  SELECT * INTO head FROM audit_chain_head WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO audit_chain_head (tenant_id, last_seq, last_hash)
      VALUES (NEW.tenant_id, 0, sha256(convert_to('genesis:' || NEW.tenant_id::text, 'UTF8')))
      ON CONFLICT (tenant_id) DO NOTHING;
    SELECT * INTO head FROM audit_chain_head WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  END IF;
  NEW.seq := head.last_seq + 1;
  NEW.occurred_at := clock_timestamp();
  NEW.prev_hash := head.last_hash;
  NEW.hash := sha256(convert_to(audit_event_canonical(NEW), 'UTF8'));
  UPDATE audit_chain_head SET last_seq = NEW.seq, last_hash = NEW.hash WHERE tenant_id = NEW.tenant_id;
  RETURN NEW;
END $$;

CREATE TRIGGER audit_event_chain BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION audit_event_chain();
CREATE TRIGGER audit_event_append_only BEFORE UPDATE OR DELETE ON audit_event FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON audit_event FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Recomputes the chain; returns the first broken sequence number, or null when intact.
CREATE FUNCTION audit_verify_chain(p_tenant uuid) RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE
  e audit_event;
  expected_prev bytea := sha256(convert_to('genesis:' || p_tenant::text, 'UTF8'));
  expected_seq bigint := 1;
BEGIN
  FOR e IN SELECT * FROM audit_event WHERE tenant_id = p_tenant ORDER BY seq LOOP
    IF e.seq <> expected_seq OR e.prev_hash <> expected_prev
       OR e.hash <> sha256(convert_to(audit_event_canonical(e), 'UTF8')) THEN
      RETURN e.seq;
    END IF;
    expected_prev := e.hash;
    expected_seq := expected_seq + 1;
  END LOOP;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- Maker-checker approvals (spec §3; gap review C5, C6, M13)
-- ---------------------------------------------------------------------------

CREATE TABLE approval_request (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  kind           text NOT NULL,              -- e.g. 'customer.bank_account', 'numbering.format'
  entity_type    text NOT NULL,
  entity_id      text,
  payload        jsonb NOT NULL,             -- the proposed change, applied only on approval
  current_value  jsonb,                      -- shown to the approver as "old" next to "new"
  reason         text NOT NULL CHECK (length(trim(reason)) > 0),
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by   uuid NOT NULL REFERENCES app_user(id),
  requested_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid REFERENCES app_user(id),
  decided_at     timestamptz,
  decision_note  text,
  CONSTRAINT approval_no_self_approval CHECK (decided_by IS NULL OR decided_by <> requested_by OR status = 'cancelled'),
  CONSTRAINT approval_decision_complete CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX approval_request_pending ON approval_request (tenant_id, status, requested_at);
-- At most one pending request per entity and kind, so two people cannot race conflicting changes.
CREATE UNIQUE INDEX approval_request_one_pending ON approval_request (tenant_id, kind, entity_type, coalesce(entity_id, ''))
  WHERE status = 'pending';

-- A decided request never changes again.
CREATE FUNCTION approval_request_freeze() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'approval requests are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'approval request % is already %', OLD.id, OLD.status USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.entity_id IS DISTINCT FROM OLD.entity_id THEN
    RAISE EXCEPTION 'the proposed change of an approval request cannot be edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_request_freeze BEFORE UPDATE OR DELETE ON approval_request
  FOR EACH ROW EXECUTE FUNCTION approval_request_freeze();

-- ---------------------------------------------------------------------------
-- Row-level security: every tenant table is visible only within app.tenant_id
-- ---------------------------------------------------------------------------

ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant USING (id = app_tenant_id());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['legal_entity', 'app_user', 'entra_group_role', 'user_role',
                           'audit_chain_head', 'audit_event', 'approval_request'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA public TO erp_app;
GRANT SELECT ON tenant, role TO erp_app;
GRANT SELECT, INSERT, UPDATE ON legal_entity, app_user, approval_request TO erp_app;
GRANT SELECT, INSERT, DELETE ON entra_group_role, user_role TO erp_app;
GRANT SELECT, INSERT ON audit_event TO erp_app;
GRANT EXECUTE ON FUNCTION audit_verify_chain(uuid) TO erp_app;
