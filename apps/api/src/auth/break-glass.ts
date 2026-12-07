import type { Transaction } from 'kysely';
import { SecretBox } from '../common/crypto/secret-box.js';
import type { DB } from '../infra/db/schema.js';
import { hashPassword } from './password.js';
import { generateTotpSecret, otpauthUri } from './totp.js';

export interface CreatedBreakGlass {
  userId: string;
  totpSecret: string;
  otpauthUri: string;
}

/**
 * Create a local break-glass administrator (spec §6: for Entra outages, strong MFA, every use alerted).
 * Run from the server shell through the CLI, never through the web API.
 */
export async function createBreakGlassAccount(
  trx: Transaction<DB>,
  box: SecretBox,
  input: { tenantId: string; email: string; displayName: string; password: string; roles: string[] },
): Promise<CreatedBreakGlass> {
  const totpSecret = generateTotpSecret();
  const user = await trx
    .insertInto('app_user')
    .values({ tenant_id: input.tenantId, email: input.email.toLowerCase(), display_name: input.displayName, is_break_glass: true })
    .returning('id')
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('break_glass_credential')
    .values({ user_id: user.id, tenant_id: input.tenantId, password_hash: await hashPassword(input.password), totp_secret_enc: box.seal(totpSecret) })
    .execute();
  for (const role of input.roles) {
    await trx.insertInto('user_role').values({ tenant_id: input.tenantId, user_id: user.id, role_code: role }).execute();
  }
  await trx
    .insertInto('audit_event')
    .values({
      tenant_id: input.tenantId,
      actor_type: 'system',
      actor_id: null,
      action: 'user.break_glass_created',
      entity_type: 'app_user',
      entity_id: user.id,
      after: JSON.stringify({ email: input.email.toLowerCase(), roles: input.roles }),
      metadata: JSON.stringify({ source: 'cli' }),
      correlation_id: null,
    })
    .execute();
  return { userId: user.id, totpSecret, otpauthUri: otpauthUri(totpSecret, input.email) };
}
