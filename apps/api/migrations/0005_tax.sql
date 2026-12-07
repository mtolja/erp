-- 0005 Tax rule sets for the in-house tax engine (spec §4.5.1; gap review C7).
--
-- A rule set is the complete list of rules in force from a date. Rules are data (JSON, the TaxRule
-- shape in packages/domain/src/tax/types.ts). A set is never edited: a change is a new version with
-- a later start date, approved by an organization owner (CEO/CFO) after the scenario table passes.

CREATE TABLE tax_rule_set (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  version      integer NOT NULL CHECK (version > 0),
  valid_from   date NOT NULL,
  rules        jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'array'),
  note         text NOT NULL,
  approval_id  uuid REFERENCES approval_request(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, version),
  UNIQUE (tenant_id, valid_from)
);

CREATE TRIGGER tax_rule_set_immutable BEFORE UPDATE OR DELETE ON tax_rule_set FOR EACH ROW EXECUTE FUNCTION forbid_change();

ALTER TABLE tax_rule_set ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tax_rule_set USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON tax_rule_set TO erp_app;
