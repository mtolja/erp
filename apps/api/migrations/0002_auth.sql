-- 0002 Authentication: sessions, pending OIDC logins, break-glass credentials (spec §6).

-- Server-side sessions. Only the SHA-256 of the cookie token is stored.
CREATE TABLE user_session (
  token_hash    bytea PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  user_id       uuid NOT NULL REFERENCES app_user(id),
  roles         text[] NOT NULL,             -- snapshot of mapped roles at sign-in
  mfa           boolean NOT NULL,
  method        text NOT NULL CHECK (method IN ('entra', 'break_glass', 'dev')),
  csrf_token    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  ip            inet,
  user_agent    text
);
CREATE INDEX user_session_by_user ON user_session (tenant_id, user_id) WHERE revoked_at IS NULL;

-- In-flight OIDC authorization requests (state -> PKCE verifier and nonce), valid for minutes.
CREATE TABLE oidc_login (
  state          text PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  code_verifier  text NOT NULL,
  nonce          text NOT NULL,
  return_to      text NOT NULL DEFAULT '/',
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Local break-glass administrators for Entra outages: password (scrypt) plus TOTP.
CREATE TABLE break_glass_credential (
  user_id          uuid PRIMARY KEY REFERENCES app_user(id),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  password_hash    text NOT NULL,
  totp_secret_enc  text NOT NULL,             -- AES-256-GCM, key from SECRETS_KEY
  failed_attempts  integer NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  last_totp_step   bigint,                    -- refuses replay of a code within its window
  created_at       timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_session', 'oidc_login', 'break_glass_credential'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON user_session TO erp_app;
GRANT SELECT, INSERT, DELETE ON oidc_login TO erp_app;
GRANT SELECT, INSERT, UPDATE ON break_glass_credential TO erp_app;
