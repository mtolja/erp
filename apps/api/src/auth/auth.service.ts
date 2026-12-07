import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { AuditService } from '../audit/audit.service.js';
import { ForbiddenError, ValidationError } from '../common/errors.js';
import { SecretBox } from '../common/crypto/secret-box.js';
import { APP_CONFIG, secretsKey, type AppConfig } from '../infra/config/config.js';
import { Database } from '../infra/db/database.js';
import { ctx, type RequestContext } from '../infra/db/context.js';
import { verifyPassword } from './password.js';
import { verifyTotp } from './totp.js';
import { OIDC_CLIENT, type OidcClaims, type OidcClient } from './oidc.client.js';
import type { AuthContext } from './auth.types.js';

export interface IssuedSession {
  token: string;
  expiresAt: Date;
  auth: AuthContext;
}

export interface ClientInfo {
  ip?: string | undefined;
  userAgent?: string | undefined;
}

const LOGIN_TTL_MINUTES = 10;
const MAX_BREAK_GLASS_FAILURES = 5;
const BREAK_GLASS_LOCK_MINUTES = 15;

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/**
 * Sign-in and sessions. Roles come only from Entra group membership mapped in settings;
 * no mapped group means no access, and MFA is required for any role that needs it (spec §6).
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly box: SecretBox;

  constructor(
    private readonly database: Database,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(OIDC_CLIENT) private readonly oidc?: OidcClient,
  ) {
    this.box = new SecretBox(secretsKey(config));
  }

  tenantId(): string {
    if (!this.config.TENANT_ID) throw new Error('TENANT_ID is not configured');
    return this.config.TENANT_ID;
  }

  private system<T>(fn: (c: RequestContext) => Promise<T>): Promise<T> {
    return this.database.withTenant(this.tenantId(), { type: 'system', id: null }, fn);
  }

  // ---------------------------------------------------------------- Entra OIDC

  async startLogin(returnTo: string): Promise<string> {
    if (!this.oidc) throw new ForbiddenError('Microsoft Entra ID sign-in is not configured', 'entra_not_configured');
    const req = await this.oidc.start();
    await this.system(async (c) => {
      await c.trx.deleteFrom('oidc_login').where('created_at', '<', sql<Date>`now() - interval '1 hour'`).execute();
      await c.trx
        .insertInto('oidc_login')
        .values({ state: req.state, tenant_id: c.tenantId, code_verifier: req.codeVerifier, nonce: req.nonce, return_to: safeReturnTo(returnTo) })
        .execute();
    });
    return req.url;
  }

  async finishLogin(callbackUrl: URL, client: ClientInfo): Promise<IssuedSession & { returnTo: string }> {
    if (!this.oidc) throw new ForbiddenError('Microsoft Entra ID sign-in is not configured', 'entra_not_configured');
    const state = callbackUrl.searchParams.get('state') ?? '';
    const pending = await this.system(async (c) => {
      const row = await c.trx.selectFrom('oidc_login').selectAll().where('state', '=', state).executeTakeFirst();
      if (row) await c.trx.deleteFrom('oidc_login').where('state', '=', state).execute();
      return row;
    });
    if (!pending || Date.now() - pending.created_at.getTime() > LOGIN_TTL_MINUTES * 60_000) {
      throw new ForbiddenError('The sign-in request expired or is unknown; please sign in again', 'login_expired');
    }
    const claims = await this.oidc.finish(callbackUrl, { state, nonce: pending.nonce, codeVerifier: pending.code_verifier });
    const session = await this.signInWithClaims(claims, client);
    return { ...session, returnTo: pending.return_to };
  }

  /** Separate from the OIDC exchange so it can be tested with plain claims. */
  async signInWithClaims(claims: OidcClaims, client: ClientInfo): Promise<IssuedSession> {
    if (this.config.ENTRA_TENANT_ID && claims.tid !== this.config.ENTRA_TENANT_ID) {
      throw new ForbiddenError('Token from an unexpected Entra directory', 'wrong_directory');
    }
    if (!claims.oid) throw new ForbiddenError('Token has no object ID', 'invalid_token');
    if (claims.groupsOverage) {
      // Fail closed: an incomplete group list could hide a removed membership.
      throw new ForbiddenError('Too many group memberships for the token; ask an administrator to assign app roles by group filter', 'groups_overage');
    }
    return this.system(async (c) => {
      const mapped = claims.groups.length
        ? await c.trx
            .selectFrom('entra_group_role')
            .innerJoin('role', 'role.code', 'entra_group_role.role_code')
            .select(['role.code', 'role.requires_mfa'])
            .where('group_id', 'in', claims.groups)
            .execute()
        : [];
      const roles = [...new Set(mapped.map((m) => m.code))].sort();
      const mfa = claims.amr.includes('mfa');

      let user = await c.trx.selectFrom('app_user').selectAll().where('entra_oid', '=', claims.oid).executeTakeFirst();
      if (user?.status === 'disabled') {
        await this.audit.record({ action: 'auth.sign_in_refused', entityType: 'app_user', entityId: user.id, metadata: { reason: 'disabled' } });
        throw new ForbiddenError('Your account is disabled', 'user_disabled');
      }
      if (roles.length === 0) {
        await this.audit.record({ action: 'auth.sign_in_refused', entityType: 'app_user', entityId: user?.id ?? claims.oid, metadata: { reason: 'no_role', email: claims.email } });
        throw new ForbiddenError('You have no role in this application. Ask an administrator to add you to an ERP group in Entra.', 'no_role');
      }
      if (!mfa && mapped.some((m) => m.requires_mfa)) {
        await this.audit.record({ action: 'auth.sign_in_refused', entityType: 'app_user', entityId: user?.id ?? claims.oid, metadata: { reason: 'mfa_required' } });
        throw new ForbiddenError('Multi-factor authentication is required for your role', 'mfa_required');
      }

      if (!user) {
        user = await c.trx
          .insertInto('app_user')
          .values({ tenant_id: c.tenantId, entra_oid: claims.oid, email: claims.email.toLowerCase(), display_name: claims.name || claims.email })
          .returningAll()
          .executeTakeFirstOrThrow();
        await this.audit.record({ action: 'user.provisioned', entityType: 'app_user', entityId: user.id, after: { email: user.email, source: 'entra' } });
      } else if (user.email !== claims.email.toLowerCase() || user.display_name !== (claims.name || user.display_name)) {
        await c.trx.updateTable('app_user').set({ email: claims.email.toLowerCase(), display_name: claims.name || user.display_name }).where('id', '=', user.id).execute();
      }
      return this.issue(c, { id: user.id, email: claims.email.toLowerCase(), displayName: claims.name || user.display_name }, roles, mfa, 'entra', client);
    });
  }

  // ---------------------------------------------------------------- Break-glass

  async breakGlassLogin(email: string, password: string, totp: string, client: ClientInfo): Promise<IssuedSession> {
    // A failed attempt returns (not throws) its error, so the failure counter commits.
    const result = await this.system(async (c): Promise<IssuedSession | ForbiddenError> => {
      const row = await c.trx
        .selectFrom('app_user')
        .innerJoin('break_glass_credential as bg', 'bg.user_id', 'app_user.id')
        .select(['app_user.id', 'app_user.email', 'app_user.display_name', 'app_user.status', 'bg.password_hash', 'bg.totp_secret_enc', 'bg.failed_attempts', 'bg.locked_until', 'bg.last_totp_step'])
        .where('app_user.email', '=', email.toLowerCase())
        .where('app_user.is_break_glass', '=', true)
        .forUpdate()
        .executeTakeFirst();
      const refuse = new ForbiddenError('Sign-in failed', 'sign_in_failed');
      if (!row || row.status === 'disabled') {
        // Same work and the same answer whether or not the account exists.
        await verifyPassword(password, 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').catch(() => false);
        throw refuse;
      }
      if (row.locked_until && row.locked_until > new Date()) throw new ForbiddenError('Account temporarily locked', 'locked');
      const passwordOk = await verifyPassword(password, row.password_hash);
      const step = passwordOk ? verifyTotp(this.box.open(row.totp_secret_enc), totp) : null;
      const replay = step !== null && row.last_totp_step !== null && BigInt(step) <= BigInt(row.last_totp_step);
      if (!passwordOk || step === null || replay) {
        const failures = row.failed_attempts + 1;
        await c.trx
          .updateTable('break_glass_credential')
          .set({
            failed_attempts: failures >= MAX_BREAK_GLASS_FAILURES ? 0 : failures,
            locked_until: failures >= MAX_BREAK_GLASS_FAILURES ? new Date(Date.now() + BREAK_GLASS_LOCK_MINUTES * 60_000) : row.locked_until,
          })
          .where('user_id', '=', row.id)
          .execute();
        await this.audit.record({ action: 'auth.break_glass_failed', entityType: 'app_user', entityId: row.id, metadata: { failures, ip: client.ip ?? null } });
        return refuse;
      }
      await c.trx.updateTable('break_glass_credential').set({ failed_attempts: 0, locked_until: null, last_totp_step: String(step) }).where('user_id', '=', row.id).execute();
      const roles = (await c.trx.selectFrom('user_role').select('role_code').where('user_id', '=', row.id).execute()).map((r) => r.role_code).sort();
      if (roles.length === 0) throw new ForbiddenError('Break-glass account has no role', 'no_role');
      // Every use is alerted (spec §6). Alert delivery is wired to the outbox in a later PR; the warning log feeds monitoring now.
      this.logger.warn({ userId: row.id, ip: client.ip }, 'BREAK-GLASS SIGN-IN');
      return this.issue(c, { id: row.id, email: row.email, displayName: row.display_name }, roles, true, 'break_glass', client);
    });
    if (result instanceof ForbiddenError) throw result;
    return result;
  }

  // ---------------------------------------------------------------- Development

  async devLogin(email: string, roles: string[], client: ClientInfo): Promise<IssuedSession> {
    if (!(this.config.AUTH_DEV_LOGIN && this.config.NODE_ENV !== 'production')) {
      throw new ForbiddenError('Development sign-in is disabled', 'dev_login_disabled');
    }
    if (roles.length === 0) throw new ValidationError('Pick at least one role');
    return this.system(async (c) => {
      const known = (await c.trx.selectFrom('role').select('code').execute()).map((r) => r.code);
      const unknown = roles.filter((r) => !known.includes(r));
      if (unknown.length) throw new ValidationError(`Unknown roles: ${unknown.join(', ')}`);
      const oid = `dev:${email.toLowerCase()}`;
      let user = await c.trx.selectFrom('app_user').selectAll().where('entra_oid', '=', oid).executeTakeFirst();
      user ??= await c.trx
        .insertInto('app_user')
        .values({ tenant_id: c.tenantId, entra_oid: oid, email: email.toLowerCase(), display_name: email.split('@')[0] ?? email })
        .returningAll()
        .executeTakeFirstOrThrow();
      return this.issue(c, { id: user.id, email: user.email, displayName: user.display_name }, [...roles].sort(), true, 'dev', client);
    });
  }

  // ---------------------------------------------------------------- Sessions

  private async issue(
    c: RequestContext,
    user: { id: string; email: string; displayName: string },
    roles: string[],
    mfa: boolean,
    method: AuthContext['method'],
    client: ClientInfo,
  ): Promise<IssuedSession> {
    const token = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + this.config.SESSION_TTL_HOURS * 3_600_000);
    const tokenHash = hashToken(token);
    await c.trx
      .insertInto('user_session')
      .values({
        token_hash: tokenHash,
        tenant_id: c.tenantId,
        user_id: user.id,
        roles,
        mfa,
        method,
        csrf_token: csrfToken,
        expires_at: expiresAt,
        ip: client.ip ?? null,
        user_agent: client.userAgent?.slice(0, 500) ?? null,
      })
      .execute();
    await c.trx.updateTable('app_user').set({ last_login_at: new Date() }).where('id', '=', user.id).execute();
    await this.audit.record({
      action: method === 'break_glass' ? 'auth.break_glass_sign_in' : 'auth.sign_in',
      entityType: 'app_user',
      entityId: user.id,
      metadata: { method, roles, mfa, ip: client.ip ?? null, alert: method === 'break_glass' },
    });
    return {
      token,
      expiresAt,
      auth: { tenantId: c.tenantId, userId: user.id, email: user.email, displayName: user.displayName, roles, mfa, method, csrfToken, sessionHash: tokenHash },
    };
  }

  /** Resolve a session cookie. Expired, revoked or disabled-user sessions resolve to null. */
  async resolve(token: string): Promise<AuthContext | null> {
    if (!token || token.length > 200) return null;
    const tokenHash = hashToken(token);
    return this.system(async (c) => {
      const row = await c.trx
        .selectFrom('user_session')
        .innerJoin('app_user', 'app_user.id', 'user_session.user_id')
        .select(['user_session.user_id', 'user_session.roles', 'user_session.mfa', 'user_session.method', 'user_session.csrf_token', 'user_session.expires_at', 'user_session.revoked_at', 'user_session.last_seen_at', 'app_user.email', 'app_user.display_name', 'app_user.status'])
        .where('user_session.token_hash', '=', tokenHash)
        .executeTakeFirst();
      if (!row || row.revoked_at || row.expires_at <= new Date() || row.status !== 'active') return null;
      if (Date.now() - row.last_seen_at.getTime() > 60_000) {
        await c.trx.updateTable('user_session').set({ last_seen_at: new Date() }).where('token_hash', '=', tokenHash).execute();
      }
      return {
        tenantId: c.tenantId,
        userId: row.user_id,
        email: row.email,
        displayName: row.display_name,
        roles: row.roles,
        mfa: row.mfa,
        method: row.method,
        csrfToken: row.csrf_token,
        sessionHash: tokenHash,
      };
    });
  }

  /** Runs inside the request's tenant transaction. */
  async logout(auth: AuthContext): Promise<void> {
    await ctx().trx.updateTable('user_session').set({ revoked_at: new Date() }).where('token_hash', '=', auth.sessionHash).execute();
    await this.audit.record({ action: 'auth.sign_out', entityType: 'app_user', entityId: auth.userId });
  }

  /** Revoke every session of a user (deprovisioning, disable). */
  async revokeAll(userId: string): Promise<number> {
    return this.system(async (c) => {
      const res = await c.trx.updateTable('user_session').set({ revoked_at: new Date() }).where('user_id', '=', userId).where('revoked_at', 'is', null).executeTakeFirst();
      return Number(res.numUpdatedRows);
    });
  }
}

/** Only same-site relative paths, so the login flow can't be used as an open redirect. */
export function safeReturnTo(value: string | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  return value.slice(0, 500);
}
