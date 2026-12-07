# Authentication and roles

Code: `apps/api/src/auth/`, `apps/api/src/admin/`, `apps/web/src/auth/`. Spec §3 and §6.

## How sign-in works

1. The browser goes to `/api/auth/login`. The API stores a random `state`, `nonce` and PKCE verifier in `oidc_login` and redirects to Microsoft Entra ID.
2. Entra sends the user back to `/api/auth/callback`. The API exchanges the code (checking state, nonce and PKCE) and reads the ID token: `oid`, `tid`, email, name, `groups` and `amr`.
3. **Roles come only from Entra groups.** Each group ID in the token is looked up in `entra_group_role`. No mapped group means no access.
4. **MFA:** if any of the user's roles requires MFA (all except the read-only auditor) and the token's `amr` does not contain `mfa`, sign-in is refused. MFA itself is enforced in Entra (conditional access).
5. The user is created on first sign-in (`app_user`, matched by `oid`) and a server-side session is issued: an `HttpOnly`, `SameSite=Lax` cookie (`Secure` on https) holding a random token. Only the token's SHA-256 is stored in `user_session`. Sessions last `SESSION_TTL_HOURS` (default 8).
6. Every state-changing request must send the `x-csrf-token` header with the token returned by `GET /api/auth/me`.

Roles are a snapshot taken at sign-in. Removing someone from a group in Entra takes effect at their next sign-in; disabling a user in the ERP (`POST /api/admin/users/:id/disable`) ends their sessions immediately. A daily check against Microsoft Graph for deleted or disabled Entra users is planned with the background worker **[Assumption: Graph check rather than SCIM]**.

## Group-to-role mapping

Changes to `entra_group_role` are maker-checker: one organization owner proposes (`POST /api/admin/group-roles`), a second owner approves in the approvals inbox. Both steps are audited.

## Break-glass accounts

For Entra outages only. Created on the server with the CLI, never through the web:

```sh
sudo -u erp ERP_BG_PASSWORD='<16+ characters>' node /opt/erp/current/api/dist/cli/create-break-glass.js breakglass@company.hr
```

The CLI prints a TOTP secret once; store it with the password in the safe. Sign-in needs email, password and a 6-digit code. Five failures lock the account for 15 minutes; a code can't be reused. Every successful use writes an `auth.break_glass_sign_in` audit event and a `BREAK-GLASS SIGN-IN` warning in the log, which monitoring should alert on.

## Development sign-in

`AUTH_DEV_LOGIN=true` with `NODE_ENV=development` adds a sign-in form where you pick roles. The API refuses to start in production with it enabled.

## Configuration

| Variable | Meaning |
|---|---|
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | Entra app registration. Redirect URI: `<APP_BASE_URL>/api/auth/callback`. Token configuration must emit the `groups` claim (security groups, as group IDs). |
| `APP_BASE_URL` | Public URL of the app; https in production. |
| `SESSION_TTL_HOURS` | Session lifetime, default 8. |
| `SECRETS_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts TOTP secrets. Required in production. |

## Runbook

**User sees "You have no role in this application" (`no_role`).** None of their Entra groups is mapped. Check their groups in Entra and the map at `GET /api/admin/group-roles`. Propose the missing mapping; another owner approves it.

**User sees "Multi-factor sign-in is required" (`mfa_required`).** Entra issued a token without MFA. Check the conditional-access policy for the ERP app registration.

**`groups_overage`.** The user belongs to more than ~200 groups, so Entra left the groups out of the token. Fix in the app registration: emit only "Groups assigned to the application" and assign the ERP groups to the app.

**`wrong_directory`.** The token came from another Entra tenant; check `ENTRA_TENANT_ID`.

**`login_expired`.** The user took more than 10 minutes on the Microsoft page or reused an old link. Signing in again fixes it.

**Any other sign-in failure.** The browser shows only a code. Search the log for `Entra sign-in refused`; the entry has the full error and the correlation ID.

**Someone must lose access now.** Disable them in the ERP (`POST /api/admin/users/:id/disable`); this revokes all sessions at once. Then remove them from the groups in Entra.

**Break-glass account locked.** Wait 15 minutes. Each failure is in the audit log as `auth.break_glass_failed` with the source IP; review those before retrying.
