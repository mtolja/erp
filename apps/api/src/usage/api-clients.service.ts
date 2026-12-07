import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import { AppError, ConflictError, NotFoundError } from '../common/errors.js';
import { APP_CONFIG, type AppConfig } from '../infra/config/config.js';
import { ctx, userId } from '../infra/db/context.js';
import { Database } from '../infra/db/database.js';

export interface ApiClientView {
  id: string;
  name: string;
  keyId: string;
  source: string;
  allowedMeters: string[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  revokeReason: string | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

/** What a request authenticated with an API key may do. */
export interface UsageCaller {
  tenantId: string;
  clientId: string;
  source: string;
  allowedMeters: string[];
}

const KEY_PATTERN = /^erp_([a-z0-9]{12})_([A-Za-z0-9_-]{43})$/;

/**
 * API keys for source applications (spec §4.3: tenant-scoped signed keys with rotation and
 * revocation, limited to a source and meters). A key looks like `erp_<keyId>_<secret>`; only the
 * SHA-256 of the secret is stored, so a database leak does not leak working keys. The secret is
 * 256 random bits, which is why a plain hash (not a slow password hash) is enough.
 */
@Injectable()
export class ApiClientsService {
  private readonly log = new Logger(ApiClientsService.name);

  constructor(
    private readonly database: Database,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async list(): Promise<ApiClientView[]> {
    const rows = await ctx().trx.selectFrom('api_client').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map((r) => ({ id: r.id, name: r.name, keyId: r.key_id, source: r.source, allowedMeters: r.allowed_meters, expiresAt: r.expires_at, revokedAt: r.revoked_at, revokeReason: r.revoke_reason, lastUsedAt: r.last_used_at, createdAt: r.created_at }));
  }

  /** Creates a client and returns its key. The key is shown this once and cannot be read again. */
  async create(input: { name: string; source: string; allowedMeters: string[]; expiresAt: string | null }): Promise<{ client: ApiClientView; apiKey: string }> {
    const c = ctx();
    const keyId = randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '0').slice(0, 12);
    const secret = randomBytes(32).toString('base64url');
    const row = await c.trx
      .insertInto('api_client')
      .values({ tenant_id: c.tenantId, name: input.name, key_id: keyId, secret_sha256: sha256(secret), source: input.source, allowed_meters: input.allowedMeters, expires_at: input.expiresAt ? new Date(input.expiresAt) : null, created_by: userId() })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'usage.api_client_created', entityType: 'api_client', entityId: row.id, after: { name: input.name, keyId, source: input.source, allowedMeters: input.allowedMeters, expiresAt: input.expiresAt } });
    const client = (await this.list()).find((x) => x.id === row.id)!;
    return { client, apiKey: `erp_${keyId}_${secret}` };
  }

  async revoke(id: string, reason: string): Promise<void> {
    const c = ctx();
    const row = await c.trx.selectFrom('api_client').select(['revoked_at']).where('id', '=', id).executeTakeFirst();
    if (!row) throw new NotFoundError('API client', id);
    if (row.revoked_at) throw new ConflictError('The key is already revoked', 'already_revoked');
    await c.trx.updateTable('api_client').set({ revoked_at: new Date(), revoked_by: userId(), revoke_reason: reason }).where('id', '=', id).execute();
    await this.audit.record({ action: 'usage.api_client_revoked', entityType: 'api_client', entityId: id, metadata: { reason } });
  }

  /**
   * Resolves an `Authorization: Bearer erp_...` key. Every failure gives the same answer, so a
   * caller cannot tell an unknown key from a revoked one; the log says which it was.
   */
  async authenticate(header: string | undefined): Promise<UsageCaller> {
    const denied = new AppError('invalid_api_key', 'Missing, unknown, expired or revoked API key', 401);
    const match = KEY_PATTERN.exec((header ?? '').replace(/^Bearer\s+/i, '').trim());
    if (!match) throw denied;
    const [, keyId, secret] = match as unknown as [string, string, string];
    const tenantId = this.config.TENANT_ID;
    if (!tenantId) throw new Error('TENANT_ID is not configured');
    return this.database.withTenant(tenantId, { type: 'system', id: null }, async ({ trx }) => {
      const row = await trx.selectFrom('api_client').selectAll().where('key_id', '=', keyId).executeTakeFirst();
      const ok = row && timingSafeEqual(row.secret_sha256, sha256(secret));
      if (!row || !ok) {
        this.log.warn({ msg: 'usage API key refused', keyId, reason: row ? 'wrong_secret' : 'unknown_key' });
        throw denied;
      }
      if (row.revoked_at || (row.expires_at && row.expires_at < new Date())) {
        this.log.warn({ msg: 'usage API key refused', keyId, reason: row.revoked_at ? 'revoked' : 'expired' });
        throw denied;
      }
      await trx.updateTable('api_client').set({ last_used_at: new Date() }).where('id', '=', row.id).execute();
      return { tenantId, clientId: row.id, source: row.source, allowedMeters: row.allowed_meters };
    });
  }
}

function sha256(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}
